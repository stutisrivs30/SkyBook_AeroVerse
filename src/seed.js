// Generates all demo data: airports, flights (30 days), seats, bookings, 45-day price history, users.
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import { cfg } from './config.js';
import { User, Airport, Flight, Seat, Booking, PriceHistory, AuditLog } from './models/index.js';
import { buildSeatDocs, genPnr } from './lib/helpers.js';
import { withTax, fareFor } from './lib/pricing.js';

const load = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}`, import.meta.url)));
const airports = load('airports.json'), airlines = load('airlines.json'), layouts = load('aircraft-layouts.json'), pairs = load('routes.json');
const DAYS = 30, PER_DAY = 3, SEED_SEAT_DAYS = +process.env.SEED_SEAT_DAYS || 2;

let seed = 42; // deterministic RNG so every teammate gets identical data
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const A = Object.fromEntries(airports.map((a) => [a.iata, a]));
const km = (a, b) => { const R = 6371, d = (x) => (x * Math.PI) / 180; const h = Math.sin(d(b.lat - a.lat) / 2) ** 2 + Math.cos(d(a.lat)) * Math.cos(d(b.lat)) * Math.sin(d(b.lon - a.lon) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const routeBase = (o, d) => 1400 + 3.2 * km(A[o], A[d]);
const dowF = (day) => [1.1, 0.95, 0.92, 0.92, 1.0, 1.12, 1.05][day];
const todF = (h) => (h >= 6 && h < 9 ? 1.1 : h >= 17 && h < 21 ? 1.12 : h >= 22 || h < 5 ? 0.88 : 1);
const aheadF = (d) => (d < 3 ? 1.5 : d < 7 ? 1.25 : d < 14 ? 1.1 : d < 30 ? 1 : 0.92);

await mongoose.connect(cfg.mongo);
await Promise.all([User, Airport, Flight, Seat, Booking, PriceHistory, AuditLog].map((m) => m.deleteMany({})));
await Promise.all([Seat.syncIndexes(), Booking.syncIndexes(), Flight.syncIndexes()]);

await Airport.insertMany(airports);
const [adminU, demoU, walkin] = await User.insertMany([
  { name: 'SkyBook Admin', email: 'admin@skybook.com', password: await bcrypt.hash('Admin@123', 10), role: 'admin' },
  { name: 'Demo Passenger', email: 'demo@skybook.com', password: await bcrypt.hash('Demo@123', 10), role: 'passenger' },
  { name: 'Seed Traffic', email: 'seed@skybook.internal', password: await bcrypt.hash('x'.repeat(16), 10), role: 'passenger' },
]);

// ---- flights: both directions of every pair, 3 per day for 30 days
const routes = pairs.flatMap(([a, b]) => [[a, b], [b, a]]);
const today = new Date(Date.now() + 5.5 * 36e5); today.setUTCHours(0, 0, 0, 0);
const flights = [];
for (const [o, d] of routes) {
  const dist = km(A[o], A[d]), base = routeBase(o, d);
  for (let day = 0; day < DAYS; day++) {
    const date = new Date(+today + day * 864e5), ymd = date.toISOString().slice(0, 10);
    const hours = [6, 9, 12, 15, 18, 21].sort(() => rnd() - 0.5).slice(0, PER_DAY).sort((x, y) => x - y);
    for (const h of hours) {
      const mm = String(Math.floor(rnd() * 12) * 5).padStart(2, '0');
      const dep = new Date(`${ymd}T${String(h).padStart(2, '0')}:${mm}:00+05:30`);
      if (dep < new Date()) continue;
      const stops = rnd() < 0.2 ? 1 : 0, dur = Math.round((dist / 760) * 60 + 40 + stops * 70);
      const al = pick(airlines), ac = pick(Object.keys(layouts)), L = layouts[ac];
      const baseFare = Math.round((base * dowF(date.getUTCDay()) * todF(h) * aheadF(day) * al.factor * (stops ? 0.85 : 1) * (0.95 + rnd() * 0.1)) / 10) * 10;
      const capacity = L.rows * 6;
      flights.push({ flightNo: `${al.code}${100 + Math.floor(rnd() * 900)}`, airline: al.name, airlineCode: al.code, origin: o, destination: d, departure: dep, arrival: new Date(+dep + dur * 60e3),
        durationMin: dur, stops, aircraft: ac, terminal: `T${1 + Math.floor(rnd() * 3)}`, gate: `${pick(['A', 'B', 'C'])}${1 + Math.floor(rnd() * 24)}`,
        baseFare, businessFare: Math.round((baseFare * 2.6) / 10) * 10, capacity, rows: L.rows, businessRows: L.businessRows,
        bookedCount: Math.round(capacity * (0.1 + rnd() * 0.65) * (day < 3 ? 1.1 : day < 10 ? 0.85 : 0.5)), seatsReady: false });
    }
  }
}
const saved = [];
for (let i = 0; i < flights.length; i += 1000) saved.push(...(await Flight.insertMany(flights.slice(i, i + 1000))));
console.log(`flights: ${saved.length}`);

// ---- seats (insertMany) + matching bookings for flights in the first SEED_SEAT_DAYS days; the rest are created lazily
const horizon = new Date(+today + SEED_SEAT_DAYS * 864e5);
let seats = [], bks = [], n = 0;
const usedPnr = new Set();
const uniquePnr = () => { let p; do { p = genPnr(); } while (usedPnr.has(p)); usedPnr.add(p); return p; };
const flush = async () => { if (seats.length) await Seat.insertMany(seats, { ordered: false }); if (bks.length) await Booking.insertMany(bks, { ordered: false }); seats = []; bks = []; };
for (const f of saved.filter((x) => x.departure < horizon)) {
  const docs = buildSeatDocs(f).sort(() => rnd() - 0.5), taken = docs.slice(0, Math.min(f.bookedCount, docs.length));
  docs.sort((a, b) => a.row - b.row || a.seatNo.localeCompare(b.seatNo));
  for (let i = 0; i < taken.length; ) {
    const grp = taken.slice(i, i + 1 + Math.floor(rnd() * 3)); i += grp.length;
    const _id = new mongoose.Types.ObjectId(), base = grp.reduce((a, s) => a + fareFor(f, s.cls), 0), amount = withTax(base);
    grp.forEach((s) => { s.status = 'booked'; s.bookingId = _id; });
    bks.push({ _id, pnr: uniquePnr(), userId: walkin._id, flightId: f._id, route: `${f.origin}-${f.destination}`, status: 'confirmed', orderId: 'order_seed', paymentId: `pay_seed_${++n}`,
      amount, contact: { email: 'seed@skybook.internal', phone: '0000000000' }, createdAt: new Date(Date.now() - rnd() * 14 * 864e5),
      passengers: grp.map((s) => ({ name: 'Seed Passenger', age: 20 + Math.floor(rnd() * 40), gender: 'O', seatNo: s.seatNo, cls: s.cls })) });
  }
  seats.push(...docs); f.seatsReady = true;
  if (seats.length > 8000) await flush();
}
await flush();
await Flight.updateMany({ departure: { $lt: horizon } }, { seatsReady: true });
console.log(`seats + bookings generated for flights before ${horizon.toISOString().slice(0, 10)}; later flights create seats on first view`);

// ---- price history: 45 daily fares per route = base x weekday x random lead-time factor x noise
const ph = [];
for (const [o, d] of routes) {
  const base = routeBase(o, d);
  for (let i = 45; i >= 1; i--) {
    const date = new Date(+today - i * 864e5);
    ph.push({ origin: o, destination: d, date, fare: Math.round((base * dowF(date.getUTCDay()) * (0.9 + rnd() * 0.6) * (1 + 0.06 * Math.sin(i / 7))) / 10) * 10 });
  }
}
await PriceHistory.insertMany(ph);
await AuditLog.create({ action: 'SEED_COMPLETE', actor: 'system', actorRole: 'system', entity: 'db', meta: { flights: saved.length } });
console.log(`price history points: ${ph.length}\nAdmin: admin@skybook.com / Admin@123\nPassenger: demo@skybook.com / Demo@123`);
await mongoose.disconnect();
