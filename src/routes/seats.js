import { Router } from 'express';
import { z } from 'zod';
import { Flight, Seat } from '../models/index.js';
import { auth } from '../middleware/auth.js';
import { wrap, httpErr, ensureSeats, emitSeats, emitAdmin, audit } from '../lib/helpers.js';
import { cfg } from '../config.js';

const r = Router();
const body = z.object({ flightId: z.string(), seatNos: z.array(z.string()).min(1).max(9) });

// Atomic seat hold: findOneAndUpdate succeeds only if the seat is available, its hold expired, or already mine.
// MongoDB serialises writes to one document, so of two racing requests exactly one matches the filter.
r.post('/hold', auth, wrap(async (req, res) => {
  const { flightId, seatNos } = body.parse(req.body);
  const flight = await Flight.findById(flightId);
  if (!flight || flight.status !== 'scheduled' || flight.departure < new Date()) throw httpErr(404, 'Flight is not open for booking');
  await ensureSeats(flight);
  const now = new Date(), expires = new Date(+now + cfg.holdMin * 60e3), got = [];
  for (const seatNo of seatNos) {
    const s = await Seat.findOneAndUpdate(
      { flightId, seatNo, $or: [{ status: 'available' }, { status: 'held', holdExpiresAt: { $lt: now } }, { status: 'held', heldBy: req.user.id }] },
      { status: 'held', heldBy: req.user.id, holdExpiresAt: expires }, { new: true });
    if (!s) {
      if (got.length) await Seat.updateMany({ flightId, seatNo: { $in: got }, heldBy: req.user.id, status: 'held' }, { status: 'available', $unset: { heldBy: 1, holdExpiresAt: 1 } });
      throw httpErr(409, `Seat ${seatNo} was just taken by someone else`);
    }
    got.push(seatNo);
  }
  emitSeats(flightId, got, 'held');
  emitAdmin('seat:hold', { flightId, seats: got, flightNo: flight.flightNo });
  await audit('SEAT_HOLD', req.user, 'flight', flightId, { seats: got });
  res.json({ held: got, expiresAt: expires });
}));

r.post('/release', auth, wrap(async (req, res) => {
  const { flightId, seatNos } = body.partial({ seatNos: true }).parse(req.body);
  const f = { flightId, heldBy: req.user.id, status: 'held' };
  if (seatNos?.length) f.seatNo = { $in: seatNos };
  const mine = await Seat.find(f).select('seatNo').lean();
  await Seat.updateMany(f, { status: 'available', $unset: { heldBy: 1, holdExpiresAt: 1 } });
  if (mine.length) emitSeats(flightId, mine.map((s) => s.seatNo), 'available');
  res.json({ released: mine.map((s) => s.seatNo) });
}));
export default r;
