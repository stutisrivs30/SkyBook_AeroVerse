# SkyBook: Flight Search, Booking & Check-in (WEB-M3, Team MindMesh)

MERN app: React (Vite) + Tailwind, Express + Mongoose, Socket.IO, Razorpay (test), PDFKit + qrcode, Recharts.
Needs Node 20.10+ and a MongoDB (Atlas free cluster recommended: it is a replica set, so multi-seat transactions work).

## Run it (5 minutes)
```bash
npm run install:all
cp backend/.env.example backend/.env      # put your Atlas URI in MONGO_URI
npm run seed                              # airports, ~3,200 flights, seats, bookings, price history
npm run dev:api                           # terminal 1 -> http://localhost:5000
npm run dev:web                           # terminal 2 -> http://localhost:5173
```
Logins: `demo@skybook.com / Demo@123` (passenger), `admin@skybook.com / Admin@123` (admin).

**Payments:** with empty Razorpay keys the app uses a built-in mock gateway that signs payments like Razorpay and runs the *same* HMAC verification. For real test mode, put `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` (test keys) in `backend/.env`; checkout.js loads automatically.

**Race-condition demo:** with the API running, `npm run race` fires 8 users at the same seat at once. Exactly one gets HTTP 200, the rest get 409. (`USERS=20 npm run race` for more.)

## Abstract feature -> where it lives
| Feature | Code |
|---|---|
| Airport autocomplete, search, filters, sort | `routes/public.js` (`/airports`, `/flights/search`), `pages/Home.jsx`, `Results.jsx` |
| Low / Typical / High, "Why?" tooltip, sparkline | `lib/pricing.js` `priceInsight`, `components/ui.jsx` `Sparkline` |
| Best Value sort | `lib/pricing.js` `addBestValue` (price 50%, duration 20%, stops 15%, time 15%) |
| Fare calendar | `/flights/calendar`, `Home.jsx` |
| Load-based dynamic pricing | `lib/pricing.js` `dynamicMultiplier` (load factor + days to departure) |
| Atomic 10-min seat hold | `routes/seats.js` (`findOneAndUpdate`), unique index `(flightId, seatNo)` in `models/index.js` |
| Live seat map + countdown | Socket.IO rooms `flight:{id}`, `pages/Book.jsx` |
| Hold expiry | `node-cron` job in `server.js` (every 15 s) plus expiry check inside the hold query itself |
| Booking, server-side fare, Razorpay, signature check, PNR | `routes/bookings.js` (`/bookings/initiate`, `/payments/verify`), transaction in `confirm()` |
| Failed payment handling | `/payments/:id/fail`: seats released, pending booking deleted, no booking created. Unique `paymentId` blocks duplicates |
| E-ticket PDF, My Trips, cancel + tiered refund | `/bookings/:pnr/ticket`, `/bookings/:pnr/cancel`, `Trips.jsx` (90% at 72h+, 50% at 24h+, 25% at 2h+, else 0) |
| Web check-in, QR boarding pass, gate scan | `routes/checkin.js`, `CheckIn.jsx`, `Gate.jsx` (`/verify-gate/:token`, signed JWT in the QR) |
| Admin: RBAC, flight CRUD, cancel flight (cascade refund), bookings | `routes/admin.js`, `Admin.jsx` |
| Analytics (load factor, revenue/route, popular routes) | MongoDB aggregation pipelines in `routes/admin.js`, live via Socket.IO room `admin:live` |
| Audit log | `AuditLog` model, written by `audit()` on every hold, booking, payment, cancel |
| Dark mode, responsive UI | Tailwind `dark:` classes, toggle in the nav |

## Data: where it comes from
SkyBook owns its inventory, so flights, fares and seats are **generated** by `backend/src/seed.js` (deterministic, so every teammate gets the same data). Reference files live in `backend/data/`: `airports.json` (10 real Indian airports with IATA and coordinates), `airlines.json` (4 fictional airlines), `aircraft-layouts.json` (A320, B737, A321), `routes.json` (18 pairs, both directions = 36 routes). Fare = distance x weekday x time-of-day x lead-time x airline x noise. Seats for the first `SEED_SEAT_DAYS` days are created by the seed (with matching bookings so analytics are populated); later flights create seats on first view.
Optional real-world sources (never a dependency): OurAirports / OpenFlights CSVs for more airports; Duffel test mode or a Google Flights wrapper only to sanity-check fares. Amadeus Self-Service is decommissioned, so do not build on it.

## Division of work (3 people)
- **A, backend core and concurrency:** `auth`, `seats.js`, `bookings.js`, cron, Socket.IO, Razorpay, race demo.
- **B, passenger frontend:** `Home`, `Results`, `Book` (seat map, countdown, payment), `Trips`, `CheckIn`, dark mode.
- **C, data, admin, documents:** `seed.js`, `pricing.js`, `admin.js`, `Admin.jsx`, ticket PDF, QR and gate page.

## Deploy
Frontend on Vercel/Netlify (`VITE_API_URL=https://<api>/api`, `VITE_SOCKET_URL=https://<api>`); backend on Render/Railway (not serverless, Socket.IO needs a long-running server) with `CLIENT_URL` set to the frontend URL. Atlas: allow the host's IP.

## Notes
- Without a replica set (plain local mongod) transactions fall back to ordinary writes; the seat-hold atomicity does not depend on transactions.
- To scale to several API instances add the Socket.IO Redis adapter.
- Check-in window is `CHECKIN_OPEN_HOURS` (default 1000 so demos work for any seeded flight).
