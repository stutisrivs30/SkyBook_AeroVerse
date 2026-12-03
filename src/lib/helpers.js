import mongoose from 'mongoose';
import { Seat, Flight, AuditLog } from '../models/index.js';

let io;
export const setIO = (x) => { io = x; };
export const emitSeats = (flightId, seatNos, status) =>
  io?.to(`flight:${flightId}`).emit('seats:update', { flightId: String(flightId), seatNos, status });
export const emitAdmin = (event, data) => io?.to('admin:live').emit(event, { ...data, at: new Date() });

export const httpErr = (status, error) => Object.assign(new Error(error), { status });
export const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

export async function audit(action, user, entity, entityId, meta = {}) {
  const a = await AuditLog.create({ action, actor: user?.name || user?.id || 'system', actorRole: user?.role || 'system', entity, entityId: String(entityId || ''), meta });
  emitAdmin('audit', a.toObject());
  return a;
}

// Run fn inside a Mongo transaction. On a standalone mongod (no replica set) fall back to plain ops.
export async function withTxn(fn) {
  const s = await mongoose.startSession();
  try {
    let out;
    await s.withTransaction(async () => { out = await fn(s); });
    return out;
  } catch (e) {
    if (/replica set|Transaction numbers|transactions are not supported/i.test(e.message)) return fn(null);
    throw e;
  } finally { s.endSession(); }
}

export function buildSeatDocs(flight) {
  const cols = 'ABCDEF'.split(''), docs = [];
  for (let r = 1; r <= flight.rows; r++)
    for (const c of cols)
      docs.push({ flightId: flight._id, seatNo: `${r}${c}`, row: r, cls: r <= flight.businessRows ? 'business' : 'economy', status: 'available' });
  return docs;
}

// Seats are created once per flight (insertMany); unique index makes concurrent calls safe.
export async function ensureSeats(flight) {
  if (flight.seatsReady) return;
  const docs = buildSeatDocs(flight);
  const k = Math.min(flight.bookedCount || 0, docs.length);
  const idx = [...docs.keys()].sort(() => Math.random() - 0.5).slice(0, k);
  idx.forEach((i) => { docs[i].status = 'booked'; });
  try { await Seat.insertMany(docs, { ordered: false }); } catch (e) { if (!(e.code === 11000 || e.writeErrors?.every?.((w) => w.code === 11000))) throw e; }
  await Flight.updateOne({ _id: flight._id }, { seatsReady: true });
  flight.seatsReady = true;
}

export const genPnr = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from({ length: 6 }, () => a[Math.floor(Math.random() * a.length)]).join(''); };
export const istDay = (d) => new Date(new Date(d).getTime() + 5.5 * 36e5).toISOString().slice(0, 10);
