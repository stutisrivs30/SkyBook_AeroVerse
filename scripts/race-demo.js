// Race-condition demo: N users try to hold the SAME seat at the same instant. Exactly one must win.
// Usage: (server running + seeded)  npm run race
const API = process.env.API || 'http://localhost:5000/api';
const call = async (path, opts = {}, token) => {
  const r = await fetch(API + path, { method: opts.body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: opts.body && JSON.stringify(opts.body) });
  return { status: r.status, data: await r.json() };
};
const N = +process.env.USERS || 8, tag = Date.now();
const users = await Promise.all(Array.from({ length: N }, (_, i) => call('/auth/register', { body: { name: `Racer ${i + 1}`, email: `racer${i}_${tag}@test.com`, password: 'secret123' } })));
const tomorrow = new Date(Date.now() + 864e5 + 5.5 * 36e5).toISOString().slice(0, 10);
const { data } = await call(`/flights/search?origin=DEL&destination=BOM&date=${tomorrow}&sort=cheapest`);
const flight = data.flights?.[0];
if (!flight) { console.error('No flight found. Run npm run seed first.'); process.exit(1); }
const { data: sm } = await call(`/flights/${flight._id}/seats`);
const seat = sm.seats.find((s) => s.status === 'available' && s.cls === 'economy').seatNo;
console.log(`Flight ${flight.flightNo} ${flight.origin}->${flight.destination}, ${N} users racing for seat ${seat}...\n`);
const results = await Promise.all(users.map((u, i) => call('/seats/hold', { body: { flightId: flight._id, seatNos: [seat] } }, u.data.token).then((r) => ({ user: i + 1, ...r }))));
results.forEach((r) => console.log(`Racer ${r.user}: ${r.status === 200 ? 'WON  - seat held' : `lost (${r.status}) ${r.data.error}`}`));
const winners = results.filter((r) => r.status === 200).length;
console.log(`\nWinners: ${winners} ${winners === 1 ? '=> PASS: seat can never be double-booked' : '=> FAIL'}`);
process.exit(winners === 1 ? 0 : 1);
