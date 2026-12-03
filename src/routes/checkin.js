import { Router } from 'express';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { Booking } from '../models/index.js';
import { auth, admin } from '../middleware/auth.js';
import { wrap, httpErr, audit, emitAdmin } from '../lib/helpers.js';
import { cfg } from '../config.js';

export const checkin = Router();
export const gate = Router();

async function passes(b) {
  const f = b.flightId;
  return Promise.all(b.passengers.map(async (p) => ({
    name: p.name, seatNo: p.seatNo, cls: p.cls, checkedIn: p.checkedIn, boarded: p.boarded,
    pnr: b.pnr, flightNo: f.flightNo, airline: f.airline, origin: f.origin, destination: f.destination,
    departure: f.departure, gate: f.gate, terminal: f.terminal,
    qr: p.token ? await QRCode.toDataURL(`${cfg.client}/verify-gate/${p.token}`, { margin: 1, width: 220 }) : null,
  })));
}
const mine = async (pnr, user) => {
  const b = await Booking.findOne({ pnr: pnr.toUpperCase(), userId: user.id }).populate('flightId');
  if (!b) throw httpErr(404, 'Booking not found');
  return b;
};

checkin.get('/:pnr', auth, wrap(async (req, res) => { const b = await mine(req.params.pnr, req.user); res.json({ booking: b, passes: await passes(b) }); }));

checkin.post('/:pnr', auth, wrap(async (req, res) => {
  const b = await mine(req.params.pnr, req.user), f = b.flightId;
  if (b.status !== 'confirmed') throw httpErr(409, 'Only confirmed bookings can check in');
  if (f.status === 'cancelled') throw httpErr(409, 'This flight was cancelled');
  const hrs = (new Date(f.departure) - Date.now()) / 36e5;
  if (hrs < 1) throw httpErr(400, 'Check-in closes 1 hour before departure');
  if (hrs > cfg.checkinOpenHours) throw httpErr(400, `Check-in opens ${cfg.checkinOpenHours} hours before departure`);
  b.passengers.forEach((p, i) => {
    if (!p.checkedIn) { p.checkedIn = true; p.token = jwt.sign({ pnr: b.pnr, i, seat: p.seatNo, n: p.name }, cfg.jwt, { expiresIn: '90d' }); }
  });
  await b.save();
  await audit('WEB_CHECKIN', req.user, 'booking', b._id, { pnr: b.pnr });
  res.json({ booking: b, passes: await passes(b) });
}));

// Gate scan: validates the signed QR token against the booking
gate.get('/:token', wrap(async (req, res) => {
  let t;
  try { t = jwt.verify(req.params.token, cfg.jwt); } catch { return res.status(400).json({ valid: false, reason: 'Invalid or tampered boarding pass' }); }
  const b = await Booking.findOne({ pnr: t.pnr }).populate('flightId');
  const p = b?.passengers?.[t.i];
  if (!b || !p || p.token !== req.params.token) return res.json({ valid: false, reason: 'Boarding pass not found' });
  if (b.status !== 'confirmed') return res.json({ valid: false, reason: `Booking is ${b.status}` });
  if (b.flightId.status === 'cancelled') return res.json({ valid: false, reason: 'Flight cancelled' });
  res.json({ valid: true, boarded: p.boarded, passenger: p.name, seatNo: p.seatNo, cls: p.cls, pnr: b.pnr, gate: b.flightId.gate, terminal: b.flightId.terminal,
    flightNo: b.flightId.flightNo, origin: b.flightId.origin, destination: b.flightId.destination, departure: b.flightId.departure });
}));
gate.post('/:token/board', auth, admin, wrap(async (req, res) => {
  const t = jwt.verify(req.params.token, cfg.jwt);
  const b = await Booking.findOne({ pnr: t.pnr });
  if (!b?.passengers[t.i]?.checkedIn) throw httpErr(400, 'Passenger not checked in');
  if (b.passengers[t.i].boarded) throw httpErr(409, 'Already boarded. Possible duplicate pass.');
  b.passengers[t.i].boarded = true; await b.save();
  await audit('GATE_BOARDED', req.user, 'booking', b._id, { pnr: b.pnr, seat: t.seat });
  emitAdmin('boarded', { pnr: b.pnr, seat: t.seat });
  res.json({ ok: true });
}));
