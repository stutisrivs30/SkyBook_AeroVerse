import { Router } from 'express';
import { z } from 'zod';
import { Flight, Booking, Seat, AuditLog } from '../models/index.js';
import { auth, admin } from '../middleware/auth.js';
import { wrap, httpErr, ensureSeats, withTxn, emitAdmin, audit } from '../lib/helpers.js';
import { fareFor } from '../lib/pricing.js';
import layouts from '../../data/aircraft-layouts.json' with { type: 'json' };

const r = Router();
r.use(auth, admin);

r.get('/flights', wrap(async (req, res) => {
  const f = {};
  if (req.query.date) { const s = new Date(`${req.query.date}T00:00:00+05:30`); f.departure = { $gte: s, $lt: new Date(+s + 864e5) }; }
  if (req.query.q) f.$or = [{ flightNo: new RegExp(req.query.q, 'i') }, { origin: req.query.q.toUpperCase() }, { destination: req.query.q.toUpperCase() }];
  const list = await Flight.find(f).sort({ departure: 1 }).limit(100).lean();
  res.json(list.map((x) => ({ ...x, currentFare: fareFor(x, 'economy') })));
}));

const flightBody = z.object({
  flightNo: z.string().min(3), airline: z.string(), airlineCode: z.string().default('XX'), origin: z.string().length(3), destination: z.string().length(3),
  departure: z.string(), durationMin: z.coerce.number().int().min(30), stops: z.coerce.number().int().min(0).max(2).default(0),
  aircraft: z.enum(['A320', 'B737', 'A321']).default('A320'), baseFare: z.coerce.number().min(500),
});
r.post('/flights', wrap(async (req, res) => {
  const b = flightBody.parse(req.body), L = layouts[b.aircraft], dep = new Date(b.departure);
  if (Number.isNaN(+dep)) throw httpErr(400, 'Invalid departure');
  const f = await Flight.create({ ...b, origin: b.origin.toUpperCase(), destination: b.destination.toUpperCase(), departure: dep, arrival: new Date(+dep + b.durationMin * 60e3),
    businessFare: Math.round(b.baseFare * 2.6), rows: L.rows, businessRows: L.businessRows, capacity: L.rows * 6, terminal: 'T1', gate: `A${1 + Math.floor(Math.random() * 20)}` });
  await ensureSeats(f);
  await audit('FLIGHT_CREATED', req.user, 'flight', f._id, { flightNo: f.flightNo });
  res.status(201).json(f);
}));
r.put('/flights/:id', wrap(async (req, res) => {
  const u = z.object({ departure: z.string().optional(), durationMin: z.coerce.number().optional(), baseFare: z.coerce.number().min(500).optional(), businessFare: z.coerce.number().optional(), gate: z.string().optional() }).parse(req.body);
  const f = await Flight.findById(req.params.id);
  if (!f) throw httpErr(404, 'Flight not found');
  if (u.departure) f.departure = new Date(u.departure);
  if (u.durationMin) f.durationMin = u.durationMin;
  f.arrival = new Date(+f.departure + f.durationMin * 60e3);
  if (u.baseFare) { f.baseFare = u.baseFare; f.businessFare = u.businessFare || Math.round(u.baseFare * 2.6); }
  if (u.gate) f.gate = u.gate;
  await f.save();
  await audit('FLIGHT_UPDATED', req.user, 'flight', f._id, u);
  res.json(f);
}));

// Cancel flight: cascade-cancel every booking with a 100% refund and free the seats
r.post('/flights/:id/cancel', wrap(async (req, res) => {
  const f = await Flight.findById(req.params.id);
  if (!f) throw httpErr(404, 'Flight not found');
  if (f.status === 'cancelled') throw httpErr(409, 'Already cancelled');
  const list = await Booking.find({ flightId: f._id, status: { $in: ['confirmed', 'pending'] } });
  await withTxn(async (s) => {
    f.status = 'cancelled'; await f.save({ session: s });
    for (const b of list) {
      if (b.status === 'confirmed') { b.refund = { pct: 100, amount: b.amount.total, status: 'processed' }; b.status = 'cancelled'; } else b.status = 'failed';
      b.cancelledBy = 'airline'; await b.save({ session: s });
    }
    await Seat.updateMany({ flightId: f._id }, { status: 'available', $unset: { heldBy: 1, holdExpiresAt: 1, bookingId: 1 } }, { session: s });
  });
  await audit('FLIGHT_CANCELLED', req.user, 'flight', f._id, { flightNo: f.flightNo, bookingsCancelled: list.length });
  emitAdmin('flight:cancelled', { flightNo: f.flightNo, bookings: list.length });
  res.json({ flight: f, bookingsCancelled: list.length });
}));

r.get('/bookings', wrap(async (req, res) => {
  const f = req.query.status ? { status: req.query.status } : { status: { $ne: 'pending' } };
  res.json(await Booking.find(f).sort({ createdAt: -1 }).limit(100).populate('userId', 'name email').populate('flightId', 'flightNo origin destination departure').lean());
}));

r.get('/analytics', wrap(async (_q, res) => {
  const since = new Date(Date.now() - 14 * 864e5);
  const [loadByRoute, revenueByRoute, popular, perDay, totals] = await Promise.all([
    Flight.aggregate([{ $match: { status: 'scheduled', departure: { $gt: new Date() } } },
      { $group: { _id: { $concat: ['$origin', '-', '$destination'] }, booked: { $sum: '$bookedCount' }, capacity: { $sum: '$capacity' } } },
      { $project: { route: '$_id', _id: 0, loadFactor: { $round: [{ $multiply: [{ $divide: ['$booked', '$capacity'] }, 100] }, 1] } } }, { $sort: { loadFactor: -1 } }, { $limit: 12 }]),
    Booking.aggregate([{ $match: { status: 'confirmed' } }, { $group: { _id: '$route', revenue: { $sum: '$amount.total' }, bookings: { $sum: 1 } } }, { $project: { route: '$_id', _id: 0, revenue: 1, bookings: 1 } }, { $sort: { revenue: -1 } }, { $limit: 10 }]),
    Booking.aggregate([{ $match: { status: 'confirmed' } }, { $group: { _id: '$route', passengers: { $sum: { $size: '$passengers' } } } }, { $project: { route: '$_id', _id: 0, passengers: 1 } }, { $sort: { passengers: -1 } }, { $limit: 5 }]),
    Booking.aggregate([{ $match: { status: 'confirmed', createdAt: { $gte: since } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } }, bookings: { $sum: 1 }, revenue: { $sum: '$amount.total' } } }, { $project: { date: '$_id', _id: 0, bookings: 1, revenue: 1 } }, { $sort: { date: 1 } }]),
    Booking.aggregate([{ $group: { _id: '$status', n: { $sum: 1 }, revenue: { $sum: '$amount.total' } } }]),
  ]);
  const t = Object.fromEntries(totals.map((x) => [x._id, x]));
  const avgLoad = loadByRoute.length ? +(loadByRoute.reduce((a, x) => a + x.loadFactor, 0) / loadByRoute.length).toFixed(1) : 0;
  res.json({ loadByRoute, revenueByRoute, popular, perDay, totals: { confirmed: t.confirmed?.n || 0, cancelled: t.cancelled?.n || 0, revenue: t.confirmed?.revenue || 0, avgLoad, flights: await Flight.countDocuments({ status: 'scheduled' }) } });
}));

r.get('/audit', wrap(async (req, res) => res.json(await AuditLog.find().sort({ createdAt: -1 }).limit(+req.query.limit || 60).lean())));
export default r;
