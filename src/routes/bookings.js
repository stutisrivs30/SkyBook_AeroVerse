import { Router } from 'express';
import crypto from 'crypto';
import Razorpay from 'razorpay';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { z } from 'zod';
import { Flight, Seat, Booking } from '../models/index.js';
import { auth } from '../middleware/auth.js';
import { wrap, httpErr, withTxn, emitSeats, emitAdmin, audit, genPnr } from '../lib/helpers.js';
import { fareFor, withTax, refundPct } from '../lib/pricing.js';
import { cfg, MOCK_SECRET } from '../config.js';

export const bookings = Router();
export const payments = Router();
const rzp = cfg.mock ? null : new Razorpay({ key_id: cfg.rzpKey, key_secret: cfg.rzpSecret });
const secret = cfg.rzpSecret || MOCK_SECRET;
const rel = { status: 'available', $unset: { heldBy: 1, holdExpiresAt: 1, bookingId: 1 } };

const initBody = z.object({
  flightId: z.string(), seatNos: z.array(z.string()).min(1).max(9),
  passengers: z.array(z.object({ name: z.string().min(2), age: z.coerce.number().int().min(0).max(110), gender: z.string().default('O') })).min(1),
  contact: z.object({ email: z.string().email(), phone: z.string().min(8) }),
});

// 1) Create a PENDING booking + payment order. Fare is computed ONLY on the server.
bookings.post('/initiate', auth, wrap(async (req, res) => {
  const b = initBody.parse(req.body);
  if (b.seatNos.length !== b.passengers.length) throw httpErr(400, 'One seat per passenger is required');
  const flight = await Flight.findById(b.flightId).lean();
  if (!flight || flight.status !== 'scheduled' || flight.departure < new Date()) throw httpErr(404, 'Flight is not open for booking');
  const seats = await Seat.find({ flightId: b.flightId, seatNo: { $in: b.seatNos }, status: 'held', heldBy: req.user.id, holdExpiresAt: { $gt: new Date() } }).lean();
  if (seats.length !== b.seatNos.length) throw httpErr(409, 'Your seat hold expired. Please pick your seats again.');
  const clsOf = Object.fromEntries(seats.map((s) => [s.seatNo, s.cls]));
  const base = b.seatNos.reduce((a, n) => a + fareFor(flight, clsOf[n]), 0);
  const amount = withTax(base);
  await Seat.updateMany({ flightId: b.flightId, seatNo: { $in: b.seatNos }, heldBy: req.user.id }, { holdExpiresAt: new Date(Date.now() + cfg.holdMin * 60e3) }); // time to pay
  const booking = await Booking.create({
    userId: req.user.id, flightId: b.flightId, route: `${flight.origin}-${flight.destination}`, contact: b.contact, amount, status: 'pending',
    passengers: b.passengers.map((p, i) => ({ ...p, seatNo: b.seatNos[i], cls: clsOf[b.seatNos[i]] })),
  });
  let order;
  if (cfg.mock) order = { id: `order_mock_${crypto.randomBytes(6).toString('hex')}`, amount: amount.total * 100, currency: 'INR' };
  else order = await rzp.orders.create({ amount: amount.total * 100, currency: 'INR', receipt: String(booking._id) });
  booking.orderId = order.id; await booking.save();
  res.json({ bookingId: booking._id, order, amount, keyId: cfg.rzpKey || 'mock', mock: cfg.mock });
}));

// 2) Verify signature, then atomically confirm booking + seats (transaction) and issue the PNR.
async function confirm(bookingId, user, { order_id, payment_id, signature }) {
  const expected = crypto.createHmac('sha256', secret).update(`${order_id}|${payment_id}`).digest('hex');
  const ok = signature?.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!ok) { await audit('PAYMENT_SIGNATURE_INVALID', user, 'booking', bookingId); throw httpErr(400, 'Payment signature invalid. Booking not confirmed.'); }
  const dup = await Booking.findOne({ paymentId: payment_id });
  if (dup) { if (String(dup._id) === String(bookingId)) return dup; throw httpErr(409, 'This payment was already used for another booking'); }
  const b = await Booking.findOne({ _id: bookingId, userId: user.id });
  if (!b || b.orderId !== order_id) throw httpErr(404, 'Booking not found');
  if (b.status !== 'pending') throw httpErr(409, `Booking is already ${b.status}`);
  const seatNos = b.passengers.map((p) => p.seatNo);
  const done = await withTxn(async (s) => {
    const u = await Seat.updateMany({ flightId: b.flightId, seatNo: { $in: seatNos }, heldBy: user.id, status: 'held' },
      { status: 'booked', bookingId: b._id, $unset: { heldBy: 1, holdExpiresAt: 1 } }, { session: s });
    if (u.modifiedCount !== seatNos.length) throw httpErr(409, 'Seat hold was lost before payment completed');
    b.pnr = genPnr(); b.paymentId = payment_id; b.status = 'confirmed';
    await b.save({ session: s });
    await Flight.updateOne({ _id: b.flightId }, { $inc: { bookedCount: seatNos.length } }, { session: s });
    return b;
  });
  emitSeats(b.flightId, seatNos, 'booked');
  emitAdmin('booking:confirmed', { pnr: done.pnr, route: done.route, total: done.amount.total, seats: seatNos.length });
  await audit('BOOKING_CONFIRMED', user, 'booking', done._id, { pnr: done.pnr, paymentId: payment_id, total: done.amount.total });
  return done;
}

payments.post('/verify', auth, wrap(async (req, res) => {
  const b = z.object({ bookingId: z.string(), razorpay_order_id: z.string(), razorpay_payment_id: z.string(), razorpay_signature: z.string() }).parse(req.body);
  res.json(await confirm(b.bookingId, req.user, { order_id: b.razorpay_order_id, payment_id: b.razorpay_payment_id, signature: b.razorpay_signature }));
}));

// Failed / abandoned payment: release the seats and create NO booking.
payments.post('/:id/fail', auth, wrap(async (req, res) => {
  const b = await Booking.findOne({ _id: req.params.id, userId: req.user.id, status: 'pending' });
  if (!b) return res.json({ released: [] });
  const seatNos = b.passengers.map((p) => p.seatNo);
  await Seat.updateMany({ flightId: b.flightId, seatNo: { $in: seatNos }, heldBy: req.user.id, status: 'held' }, rel);
  await Booking.deleteOne({ _id: b._id });
  emitSeats(b.flightId, seatNos, 'available');
  emitAdmin('payment:failed', { route: b.route, seats: seatNos.length });
  await audit('PAYMENT_FAILED', req.user, 'booking', b._id, { seats: seatNos });
  res.json({ released: seatNos });
}));

// Mock gateway (only when Razorpay keys are absent): signs exactly like Razorpay would, then runs the SAME verification.
payments.post('/:id/mock-pay', auth, wrap(async (req, res) => {
  if (!cfg.mock) throw httpErr(404, 'Not available');
  const b = await Booking.findOne({ _id: req.params.id, userId: req.user.id });
  if (!b) throw httpErr(404, 'Booking not found');
  const payment_id = req.body.paymentId || `pay_mock_${crypto.randomBytes(7).toString('hex')}`;
  const signature = crypto.createHmac('sha256', MOCK_SECRET).update(`${b.orderId}|${payment_id}`).digest('hex');
  res.json(await confirm(b._id, req.user, { order_id: b.orderId, payment_id, signature: req.body.tamper ? 'bad' : signature }));
}));

bookings.get('/mine', auth, wrap(async (req, res) => {
  res.json(await Booking.find({ userId: req.user.id, status: { $in: ['confirmed', 'cancelled'] } }).sort({ createdAt: -1 }).populate('flightId').lean());
}));

const owned = async (pnr, user) => {
  const b = await Booking.findOne({ pnr: pnr.toUpperCase() }).populate('flightId');
  if (!b || (String(b.userId) !== user.id && user.role !== 'admin')) throw httpErr(404, 'Booking not found');
  return b;
};
bookings.get('/:pnr', auth, wrap(async (req, res) => res.json(await owned(req.params.pnr, req.user))));

bookings.get('/:pnr/ticket', auth, wrap(async (req, res) => {
  const b = await owned(req.params.pnr, req.user), f = b.flightId;
  const fmt = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const doc = new PDFDocument({ size: 'A4', margin: 48 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="SkyBook-${b.pnr}.pdf"`);
  doc.pipe(res);
  doc.rect(0, 0, 595, 90).fill('#0E1B2C');
  doc.fillColor('#fff').fontSize(24).text('SkyBook E-Ticket', 48, 30);
  doc.fontSize(11).fillColor('#9FD8D4').text(`Status: ${b.status.toUpperCase()}`, 48, 62);
  doc.fillColor('#0E1B2C').fontSize(12).text('PNR', 48, 115); doc.fontSize(30).text(b.pnr, 48, 130);
  doc.image(await QRCode.toBuffer(b.pnr, { margin: 1, width: 120 }), 430, 105, { width: 110 });
  doc.fontSize(20).text(`${f.origin}  →  ${f.destination}`, 48, 190);
  doc.fontSize(11).fillColor('#444').text(`${f.airline} ${f.flightNo}  |  ${f.aircraft}  |  ${f.stops ? f.stops + ' stop' : 'Non-stop'}`, 48, 220)
    .text(`Departs: ${fmt(f.departure)}   Arrives: ${fmt(f.arrival)}   Terminal ${f.terminal}`, 48, 238);
  doc.fillColor('#0E1B2C').fontSize(13).text('Passengers', 48, 280);
  let y = 302;
  b.passengers.forEach((p, i) => { doc.fontSize(11).fillColor('#222').text(`${i + 1}. ${p.name} (${p.age}, ${p.gender})`, 48, y).text(`Seat ${p.seatNo} • ${p.cls}`, 360, y); y += 20; });
  y += 14;
  doc.fillColor('#0E1B2C').fontSize(13).text('Fare', 48, y); y += 22;
  doc.fontSize(11).fillColor('#222').text(`Base fare: Rs ${b.amount.base}`, 48, y).text(`Taxes (12%): Rs ${b.amount.taxes}`, 48, y + 18).fontSize(13).text(`Total paid: Rs ${b.amount.total}`, 48, y + 40);
  doc.fontSize(9).fillColor('#777').text(`Payment ref: ${b.paymentId}. Web check-in opens from My Trips. Carry a valid photo ID.`, 48, 760, { width: 500 });
  doc.end();
}));

bookings.post('/:pnr/cancel', auth, wrap(async (req, res) => {
  const b = await owned(req.params.pnr, req.user), f = b.flightId;
  if (b.status !== 'confirmed') throw httpErr(409, `Booking is already ${b.status}`);
  const hrs = (new Date(f.departure) - Date.now()) / 36e5;
  if (hrs <= 0) throw httpErr(400, 'Flight has already departed');
  const pct = refundPct(hrs), amount = Math.round((b.amount.total * pct) / 100);
  const seatNos = b.passengers.map((p) => p.seatNo);
  await withTxn(async (s) => {
    await Seat.updateMany({ flightId: f._id, seatNo: { $in: seatNos }, bookingId: b._id }, rel, { session: s });
    await Flight.updateOne({ _id: f._id }, { $inc: { bookedCount: -seatNos.length } }, { session: s });
    b.status = 'cancelled'; b.cancelledBy = 'passenger'; b.refund = { pct, amount, status: amount ? 'initiated' : 'none' };
    await b.save({ session: s });
  });
  if (amount && !cfg.mock) { try { await rzp.payments.refund(b.paymentId, { amount: amount * 100 }); b.refund.status = 'processed'; } catch { b.refund.status = 'pending'; } await b.save(); }
  else if (amount) { b.refund.status = 'processed'; await b.save(); }
  emitSeats(f._id, seatNos, 'available');
  emitAdmin('booking:cancelled', { pnr: b.pnr, route: b.route, refund: amount });
  await audit('BOOKING_CANCELLED', req.user, 'booking', b._id, { pnr: b.pnr, pct, amount });
  res.json(b);
}));
