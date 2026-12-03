import { Router } from 'express';
import { z } from 'zod';
import { Airport, Flight, Seat, PriceHistory } from '../models/index.js';
import { softAuth } from '../middleware/auth.js';
import { wrap, httpErr, ensureSeats, istDay } from '../lib/helpers.js';
import { fareFor, priceInsight, addBestValue, loadFactor, REFUND_TIERS, TAX_RATE } from '../lib/pricing.js';
import { cfg } from '../config.js';

const r = Router();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

r.get('/airports', wrap(async (req, res) => {
  const q = (req.query.q || '').toString().trim();
  const f = q ? { $or: ['iata', 'city', 'name'].map((k) => ({ [k]: new RegExp(esc(q), 'i') })) } : {};
  res.json(await Airport.find(f).sort({ city: 1 }).limit(10).lean());
}));
r.get('/refund-policy', (_q, res) => res.json({ tiers: REFUND_TIERS, taxRate: TAX_RATE, mock: cfg.mock, holdMinutes: cfg.holdMin }));

const histFor = async (o, d) => (await PriceHistory.find({ origin: o, destination: d }).sort({ date: 1 }).lean());
const slots = { morning: [5, 12], afternoon: [12, 17], evening: [17, 21], night: [21, 29] };
const hourIST = (d) => +new Date(d).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }) % 24;

r.get('/flights/search', wrap(async (req, res) => {
  const q = z.object({
    origin: z.string().length(3), destination: z.string().length(3), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    passengers: z.coerce.number().int().min(1).max(9).default(1), cls: z.enum(['economy', 'business']).default('economy'),
    airline: z.string().optional(), stops: z.coerce.number().optional(), slot: z.string().optional(),
    maxPrice: z.coerce.number().optional(), sort: z.enum(['best', 'cheapest', 'fastest', 'earliest']).default('best'),
  }).parse(req.query);
  const origin = q.origin.toUpperCase(), destination = q.destination.toUpperCase();
  if (origin === destination) throw httpErr(400, 'Origin and destination must differ');
  const start = new Date(`${q.date}T00:00:00+05:30`), end = new Date(+start + 864e5);
  const raw = await Flight.find({ origin, destination, departure: { $gte: start, $lt: end, $gt: new Date() }, status: 'scheduled' }).lean();
  const hist = await histFor(origin, destination);
  const sorted = hist.map((h) => h.fare).sort((a, b) => a - b);
  let list = raw.map((f) => {
    const price = fareFor(f, q.cls);
    const ins = priceInsight(fareFor(f, 'economy'), sorted, loadFactor(f), `${origin}→${destination}`);
    return { ...f, price, ecoPrice: fareFor(f, 'economy'), seatsLeft: f.capacity - f.bookedCount, insight: ins, loadFactor: +loadFactor(f).toFixed(2) };
  }).filter((f) => f.seatsLeft >= q.passengers);
  const airlines = [...new Set(list.map((f) => f.airline))];
  addBestValue(list);
  if (q.airline) list = list.filter((f) => q.airline.split(',').includes(f.airline));
  if (q.stops !== undefined && !Number.isNaN(q.stops)) list = list.filter((f) => (q.stops >= 1 ? f.stops >= 1 : f.stops === 0));
  if (q.maxPrice) list = list.filter((f) => f.price <= q.maxPrice);
  if (q.slot) list = list.filter((f) => q.slot.split(',').some((s) => { const [a, b] = slots[s] || [0, 0]; const h = hourIST(f.departure); return h >= a && h < b || h + 24 >= a && h + 24 < b; }));
  const sorters = { best: (a, b) => b.bestValue - a.bestValue, cheapest: (a, b) => a.price - b.price, fastest: (a, b) => a.durationMin - b.durationMin, earliest: (a, b) => new Date(a.departure) - new Date(b.departure) };
  list.sort(sorters[q.sort]);
  res.json({ flights: list, airlines, history: hist.map((h) => ({ date: h.date, fare: h.fare })), count: list.length });
}));

// Fare calendar: cheapest fare per day with its Low/Typical/High label
r.get('/flights/calendar', wrap(async (req, res) => {
  const { origin, destination } = z.object({ origin: z.string().length(3), destination: z.string().length(3) }).parse(req.query);
  const o = origin.toUpperCase(), d = destination.toUpperCase();
  const flights = await Flight.find({ origin: o, destination: d, status: 'scheduled', departure: { $gt: new Date() } }).lean();
  const sorted = (await histFor(o, d)).map((h) => h.fare).sort((a, b) => a - b);
  const days = {};
  for (const f of flights) { const k = istDay(f.departure), p = fareFor(f, 'economy'); if (!days[k] || p < days[k].price) days[k] = { date: k, price: p, f }; }
  res.json(Object.values(days).sort((a, b) => a.date.localeCompare(b.date)).map(({ date, price, f }) => ({ date, price, label: priceInsight(price, sorted, loadFactor(f)).label })));
}));

r.get('/flights/:id', wrap(async (req, res) => {
  const f = await Flight.findById(req.params.id).lean();
  if (!f) throw httpErr(404, 'Flight not found');
  res.json({ ...f, prices: { economy: fareFor(f, 'economy'), business: fareFor(f, 'business') } });
}));

r.get('/flights/:id/seats', softAuth, wrap(async (req, res) => {
  const f = await Flight.findById(req.params.id);
  if (!f) throw httpErr(404, 'Flight not found');
  await ensureSeats(f);
  const now = Date.now(), me = req.user?.id;
  const seats = (await Seat.find({ flightId: f._id }).lean()).map((s) => {
    const live = s.status === 'held' && s.holdExpiresAt > now;
    const mine = live && String(s.heldBy) === me;
    return { seatNo: s.seatNo, row: s.row, cls: s.cls, status: s.status === 'held' && !live ? 'available' : s.status, mine, holdExpiresAt: mine ? s.holdExpiresAt : undefined };
  });
  const fl = f.toObject();
  res.json({ flight: { ...fl, prices: { economy: fareFor(fl, 'economy'), business: fareFor(fl, 'business') } }, seats, serverTime: new Date(), holdMinutes: cfg.holdMin });
}));
export default r;
