export const TAX_RATE = 0.12;
// Tiered refund policy: hours before departure -> % of total fare refunded
export const REFUND_TIERS = [
  { minHours: 72, pct: 90 }, { minHours: 24, pct: 50 }, { minHours: 2, pct: 25 }, { minHours: 0, pct: 0 },
];
export const refundPct = (hrs) => REFUND_TIERS.find((t) => hrs >= t.minHours)?.pct ?? 0;

export const loadFactor = (f) => (f.capacity ? f.bookedCount / f.capacity : 0);

// Load-based dynamic pricing: fuller flights and last-minute departures cost more
export function dynamicMultiplier(f) {
  const hrs = (new Date(f.departure) - Date.now()) / 36e5;
  let m = 1 + 0.6 * loadFactor(f) ** 2;
  if (hrs < 72) m += 0.15;
  if (hrs < 24) m += 0.15;
  return +m.toFixed(3);
}
export const fareFor = (f, cls = 'economy') =>
  Math.round((cls === 'business' ? f.businessFare : f.baseFare) * dynamicMultiplier(f));

export const withTax = (base) => { const taxes = Math.round(base * TAX_RATE); return { base, taxes, total: base + taxes }; };

// Low / Typical / High from the percentile of today's fare within the route's price history
export function priceInsight(price, sortedHistory, loadF = 0, route = '') {
  if (sortedHistory.length < 5) return { label: 'Typical', percentile: 50, avg: price, min: price, max: price, why: 'Not enough history yet.' };
  const pct = Math.round((sortedHistory.filter((x) => x <= price).length / sortedHistory.length) * 100);
  const label = pct <= 33 ? 'Low' : pct >= 67 ? 'High' : 'Typical';
  const avg = Math.round(sortedHistory.reduce((a, b) => a + b, 0) / sortedHistory.length);
  const diff = Math.round(((price - avg) / avg) * 100);
  const why = `₹${price.toLocaleString('en-IN')} is cheaper than ${100 - pct}% of the last ${sortedHistory.length} days of fares on ${route} (avg ₹${avg.toLocaleString('en-IN')}, ${diff >= 0 ? '+' : ''}${diff}%).` +
    (loadF > 0.6 ? ' This flight is filling up, which pushes the price up.' : '');
  return { label, percentile: pct, avg, min: sortedHistory[0], max: sortedHistory.at(-1), why };
}

// Best Value: weighted blend of price, duration, stops and departure-time comfort (0-100)
export function addBestValue(list) {
  if (!list.length) return list;
  const norm = (k) => { const v = list.map((x) => x[k]); const lo = Math.min(...v), hi = Math.max(...v); return (x) => (hi === lo ? 0 : (x[k] - lo) / (hi - lo)); };
  const p = norm('price'), d = norm('durationMin');
  for (const f of list) {
    const hr = +new Date(f.departure).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
    const comfort = hr >= 7 && hr <= 21 ? 1 : 0.3;
    f.bestValue = Math.round(100 * (0.5 * (1 - p(f)) + 0.2 * (1 - d(f)) + 0.15 * (1 - Math.min(f.stops, 2) / 2) + 0.15 * comfort));
  }
  return list;
}
