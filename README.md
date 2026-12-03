# SkyBook: Flight Search, Booking & Check-in Platform

**PS Code:** WEB-M3 · **Track:** Full Stack Web Development · **Tier:** Medium (targeting Victory Tier) · **Team:** MindMesh

SkyBook is a MERN flight platform with two roles, Passenger and Admin, built around one rule: **a seat can never be sold twice.** A passenger searches, compares, picks a seat, pays, gets an e-ticket and checks in. An airline admin manages flights and watches load factor, revenue and popular routes update live.

---

## 1. Problem and solution

| Problem | How SkyBook solves it |
|---|---|
| Travellers compare flights across many tabs and can't tell if a fare is good | Every fare is labelled **Low / Typical / High** against 45 days of route history, with a "Why?" explanation and a sparkline. A **Best Value** sort blends price, duration, stops and departure time |
| Search, seat, payment and check-in are scattered | One journey: search → compare → seat → pay → e-ticket → check-in |
| Concurrent bookings can sell one seat twice or leave a seat blocked after a failed payment | Atomic seat hold (one database write wins), 10-minute lock, automatic release on failure or expiry, unique payment IDs |
| Airlines lack a simple operations view | Role-protected dashboard: load factor, revenue per route, popular routes, live activity feed, audit log |

---

## 2. Feature list

**Passenger**
- Airport autocomplete ("Delhi" → DEL), date, passengers, class
- Results with filters (airline, stops, departure time, max price) and sorting (best value, cheapest, fastest, earliest)
- Low/Typical/High price label, "Why?" tooltip, price-history sparkline
- **Fare calendar**: cheapest fare per day for the chosen route
- Interactive seat map (available, held, booked, yours; business class shown separately) with **live updates** and a **hold countdown**
- Passenger details, fare summary (base fare + 12% taxes), Razorpay test payment
- PNR, downloadable **PDF e-ticket**, My Trips, cancel with **tiered refund**
- **Web check-in** with QR boarding pass (seat, gate, terminal)
- Dark mode and responsive layout

**Admin**
- Role-based login (passengers cannot open admin pages or call admin APIs)
- Add/edit flights and fares, **cancel a flight** (cascades: every booking is cancelled with a 100% refund)
- All bookings, **analytics** (load factor, revenue per route, popular routes, bookings per day), **live activity feed**, **audit log**
- Gate-scan verification page that validates a boarding-pass QR and marks the passenger boarded

**Extras beyond the brief:** load-based dynamic pricing, race-condition demo script, mock payment gateway with failure and tampered-signature buttons.

---

## 3. Architecture

```
┌──────────────┐   HTTPS (REST)    ┌────────────────────────────────────────────┐
│  React UI    ├──────────────────►│ Express API                                │
│ (Passenger / │                   │ helmet · CORS · rate-limit · zod validation│
│  Admin)      │◄──────────────────┤ JWT auth → role check → route handlers     │
└──────┬───────┘   Socket.IO       └───┬───────────────┬────────────────┬───────┘
       │  live seats + admin feed      │               │                │
       │                               ▼               ▼                ▼
       │                      ┌────────────────┐ ┌───────────┐  ┌───────────────┐
       │                      │ MongoDB Atlas  │ │ node-cron │  │ Razorpay      │
       │                      │ users, flights │ │ hold      │  │ (test mode or │
       │                      │ seats, bookings│ │ expiry    │  │ built-in mock)│
       │                      │ priceHistory,  │ │ every 15s │  │ + HMAC check  │
       │                      │ auditLogs      │ └───────────┘  └───────────────┘
       ▼                      └────────────────┘
  PDF e-ticket · QR boarding pass · gate-scan page
```

**Request flow for the real-time parts.** The browser joins a Socket.IO room `flight:{id}` when it opens a seat map. Any hold, release, booking or expiry makes the server emit `seats:update` to that room, so every open seat map changes without a refresh. Admins join `admin:live` (token-checked) and receive booking, cancellation, payment-failure and audit events, which drive the dashboard's live feed and refresh its charts.

---

## 4. End-to-end workflow

### Passenger journey
1. **Search.** `GET /api/airports?q=del` feeds the autocomplete. The Home page also loads `GET /api/flights/calendar` once both airports are chosen.
2. **Results.** `GET /api/flights/search` returns flights for that day with the current dynamic price, Low/Typical/High insight, Best Value score and seats left. Filters and sort are applied on the server.
3. **Seat selection.** `GET /api/flights/:id/seats` returns the seat map. Clicking a seat calls `POST /api/seats/hold`, which locks it for 10 minutes with one atomic `findOneAndUpdate`. Everyone else sees it as held instantly.
4. **Booking.** `POST /api/bookings/initiate` checks the user still holds every seat, **computes the fare on the server**, creates a *pending* booking and a payment order.
5. **Payment.** Razorpay Checkout opens in the browser (or the mock gateway dialog if no keys are set).
6. **Confirmation.** `POST /api/payments/verify` checks the HMAC-SHA256 signature of `order_id|payment_id`. Only then, inside a transaction, the seats become *booked*, the booking becomes *confirmed*, a PNR is generated and the flight's booked count increases. The result is broadcast to all viewers.
7. **After booking.** `GET /api/bookings/:pnr/ticket` streams a PDF. My Trips lists bookings. `POST /api/bookings/:pnr/cancel` frees the seats and calculates the refund. `POST /api/checkin/:pnr` issues a signed boarding token per passenger, rendered as a QR code.
8. **Gate.** Scanning the QR opens `/verify-gate/:token`, which validates the signature, booking status and flight status. An admin can mark the passenger as boarded; a second scan reports "already boarded".

### Failure paths
- **Payment fails or the modal is closed:** `POST /api/payments/:id/fail` releases the seats, deletes the pending booking (no booking is created) and broadcasts the change.
- **Hold expires:** the cron job (every 15 s) frees expired holds and broadcasts. The hold query also treats an expired hold as available, so correctness never depends on the cron's timing.
- **Retried payment:** `paymentId` has a unique index, so the same payment cannot create two bookings.
- **Forged or tampered signature:** rejected with 400 and written to the audit log.

### Admin journey
Log in → dashboard (live charts and feed) → Flights (add, edit fare, cancel flight) → Bookings → Audit log.

---

## 5. Double-booking prevention

1. **One document per seat:** `{flightId, seatNo, status, heldBy, holdExpiresAt, bookingId}` with a **unique index on `(flightId, seatNo)`**.
2. **Atomic hold:** `findOneAndUpdate` with the filter *status is available* **or** *hold has expired* **or** *held by me*. MongoDB serialises writes to a single document, so of two simultaneous requests only one matches the filter; the other gets `null` and the API returns **409**.
3. **Multi-seat bookings:** if one seat of several fails, the ones already acquired are released. Confirmation runs in a **MongoDB transaction**.
4. **Duplicate payments:** unique partial index on `paymentId`, and unique `pnr`.
5. **Proof:** `npm run race` registers N users and fires N simultaneous hold requests for the same seat. Expected output: one winner, N-1 conflicts.

---

## 6. Technologies

| Layer | Technology | Why |
|---|---|---|
| Frontend | React 18 (Vite), React Router, Tailwind CSS | Fast build, reusable seat-map component, responsive, class-based dark mode |
| Charts | Recharts | Admin dashboard visuals |
| Real-time client | socket.io-client | Live seat map and admin feed |
| Backend | Node.js, Express 4 | Simple REST APIs with auth and role middleware |
| Database | MongoDB Atlas + Mongoose | Atomic single-document updates, aggregation pipelines, transactions |
| Auth | JWT (jsonwebtoken) + bcryptjs | Stateless auth; roles checked on both pages and APIs; role is never accepted from the client |
| Validation and security | zod, helmet, cors, express-rate-limit | Input validation, secure headers, abuse limits |
| Payments | Razorpay (test mode) + HMAC-SHA256 verification | No booking is confirmed on the browser's word. Mock gateway when keys are absent |
| Real-time server | Socket.IO | Rooms per flight, admin room |
| Background jobs | node-cron | Hold expiry and stale pending-booking cleanup |
| Documents | PDFKit, qrcode | PDF e-ticket, QR boarding pass |
| Data generation | Node seed script (`insertMany`) | Deterministic demo data |

---

## 7. Data model

| Collection | Key fields | Indexes |
|---|---|---|
| `users` | name, email, password hash, role | unique email |
| `airports` | iata, city, name, lat, lon, tz | unique iata |
| `flights` | flightNo, airline, origin, destination, departure, arrival, durationMin, stops, aircraft, gate, terminal, baseFare, businessFare, capacity, bookedCount, status | `(origin, destination, departure)` |
| `seats` | flightId, seatNo, row, cls, status, heldBy, holdExpiresAt, bookingId | **unique `(flightId, seatNo)`**, `(status, holdExpiresAt)` |
| `bookings` | pnr, userId, flightId, route, passengers[], amount{base,taxes,total}, status, orderId, paymentId, refund | unique `pnr`, unique `paymentId` (partial), `(userId, createdAt)`, `(route, status)` |
| `pricehistories` | origin, destination, date, fare | `(origin, destination, date)` |
| `auditlogs` | action, actor, actorRole, entity, entityId, meta | none beyond `_id` |

---

## 8. Pricing logic

- **Dynamic price** = base fare × multiplier, where multiplier = `1 + 0.6 × loadFactor²`, plus +0.15 inside 72 hours and another +0.15 inside 24 hours. Business class base fare is 2.6× economy.
- **Low / Typical / High:** the percentile of today's economy fare inside the route's 45-day history. Up to the 33rd percentile is Low, from the 67th is High, otherwise Typical.
- **Best Value score (0-100):** 50% price, 20% duration, 15% stops, 15% departure-time comfort (07:00-21:59 scores best).
- **Taxes:** 12% of base fare.
- **Refund tiers:** 72 h or more before departure 90%, 24-72 h 50%, 2-24 h 25%, under 2 h 0%. If the airline cancels a flight: 100%.

---

## 9. Where the data comes from

SkyBook is the airline's own system, so it owns flights, seats, fares and bookings. No public API can hand you inventory you can lock and sell, so `backend/src/seed.js` **generates** it (seeded RNG, so every teammate gets identical data).

| File | Content |
|---|---|
| `backend/data/airports.json` | 10 real Indian airports: DEL, BOM, BLR, HYD, CCU, MAA, LKO, GOI, PNQ, AMD |
| `backend/data/airlines.json` | 4 fictional airlines with price factors |
| `backend/data/aircraft-layouts.json` | A320, B737, A321 (6 seats per row, front rows business) |
| `backend/data/routes.json` | 18 airport pairs, used in both directions = 36 routes |

The seed creates about 3,200 flights (3 per route per day for 30 days), 45 days of price history per route, seat documents and matching bookings for the first `SEED_SEAT_DAYS` days, and three users. Later flights create their seats the first time someone opens them.

Optional real sources, never a dependency: OurAirports or OpenFlights CSVs for more airports; Duffel test mode or a Google Flights wrapper to sanity-check fares. Amadeus Self-Service was decommissioned in July 2026 and should not be used.

---

## 10. API reference (all under `/api`)

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `POST /auth/login`, `GET /auth/me` |
| Search | `GET /airports?q=`, `GET /flights/search`, `GET /flights/calendar`, `GET /flights/:id`, `GET /flights/:id/seats`, `GET /refund-policy` |
| Seats | `POST /seats/hold`, `POST /seats/release` |
| Booking | `POST /bookings/initiate`, `GET /bookings/mine`, `GET /bookings/:pnr`, `GET /bookings/:pnr/ticket`, `POST /bookings/:pnr/cancel` |
| Payments | `POST /payments/verify`, `POST /payments/:id/fail`, `POST /payments/:id/mock-pay` (mock mode only) |
| Check-in | `GET /checkin/:pnr`, `POST /checkin/:pnr`, `GET /verify-gate/:token`, `POST /verify-gate/:token/board` (admin) |
| Admin (admin role) | `GET/POST /admin/flights`, `PUT /admin/flights/:id`, `POST /admin/flights/:id/cancel`, `GET /admin/bookings`, `GET /admin/analytics`, `GET /admin/audit` |

**Socket.IO events:** client sends `join:flight`, `leave:flight`, `join:admin`. Server emits `seats:update`, and to admins `seat:hold`, `booking:confirmed`, `booking:cancelled`, `payment:failed`, `flight:cancelled`, `boarded`, `audit`.

---

## 11. Project structure

```
skybook/
├── backend/
│   ├── data/                 airports, airlines, aircraft layouts, routes
│   ├── scripts/race-demo.js  concurrent-hold demo
│   └── src/
│       ├── server.js         Express, Socket.IO, cron
│       ├── seed.js           data generator
│       ├── config.js
│       ├── models/index.js   all Mongoose models and indexes
│       ├── lib/              pricing.js, helpers.js (audit, transactions, seat generation)
│       ├── middleware/auth.js
│       └── routes/           auth, public, seats, bookings, checkin, admin
└── frontend/
    └── src/
        ├── api.js, context.jsx, App.jsx
        ├── components/ui.jsx  nav, route guard, autocomplete, sparkline, countdown
        └── pages/             Home, Results, Book, Trips, CheckIn, Gate, Auth, Admin
```

---

## 12. Setup

**Requirements:** Node 20.10+ and a MongoDB. An Atlas free cluster is recommended because it is a replica set, which transactions need.

```bash
npm run install:all
cp backend/.env.example backend/.env     # set MONGO_URI (and JWT_SECRET)
npm run seed
npm run dev:api                          # http://localhost:5000
npm run dev:web                          # http://localhost:5173
```

| Login | Credentials |
|---|---|
| Passenger | demo@skybook.com / Demo@123 |
| Admin | admin@skybook.com / Admin@123 |

**Environment variables** (`backend/.env`): `MONGO_URI`, `JWT_SECRET`, `CLIENT_URL`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `CHECKIN_OPEN_HOURS`, `SEED_SEAT_DAYS`. Frontend (production only): `VITE_API_URL`, `VITE_SOCKET_URL`.

**Payments:** with the Razorpay keys empty the app uses a built-in mock gateway that signs payments like Razorpay and goes through the same server-side verification. Add Razorpay **test** keys to switch to real test-mode checkout.

---

## 13. Demo script (about 4 minutes)

1. **Search** DEL → BOM tomorrow; show the fare calendar, filters, Low/Typical/High chips, "Why?" tooltip and Best Value sort.
2. **Live seat map:** open the same flight in two browsers (two accounts). Select a seat in one; it turns "held" in the other with no refresh. Show the countdown.
3. **Race demo:** run `npm run race`; show one winner and the rest rejected.
4. **Pay:** complete a booking, get the PNR, download the PDF e-ticket.
5. **Failure path:** start another booking and click "Simulate failed payment" (or "Send a tampered signature"); the seat is released and no booking appears.
6. **Cancel** a booking from My Trips and show the tiered refund.
7. **Check in**, show the QR boarding pass, then open the gate link and mark the passenger boarded as admin.
8. **Admin dashboard:** show charts, the live activity feed reacting to the actions above, flight cancel with cascade refund, and the audit log.

---

## 14. Work division (3 members)

| Member | Owns |
|---|---|
| A: backend core and concurrency | auth and RBAC, `seats.js`, `bookings.js`, cron, Socket.IO, Razorpay, race demo |
| B: passenger frontend | `Home`, `Results`, `Book` (seat map, countdown, payment), `Trips`, `CheckIn`, dark mode |
| C: data, admin, documents | `seed.js`, `pricing.js`, `admin.js`, `Admin.jsx`, PDF ticket, QR and gate page |

---

## 15. Deployment and scaling

- **Frontend:** Vercel or Netlify, with `VITE_API_URL` and `VITE_SOCKET_URL` pointing at the API.
- **Backend:** Render or Railway. Use a long-running server, not serverless, because Socket.IO keeps connections open. Set `CLIENT_URL` to the frontend URL.
- **Database:** MongoDB Atlas (allow the backend host's IP).
- **Scaling:** the API is stateless. To run several instances, add the Socket.IO Redis adapter. Search is covered by an index on `(origin, destination, departure)`; the unique seat index protects correctness; analytics use aggregation pipelines.
- **Never trust the client:** price is computed, roles are checked and the payment signature is verified on the server.

---

## 16. Known limitations

- The backend was written and checked for syntax and logic, but run the seed and the race demo on your own Atlas cluster first; report any error you see.
- On a standalone local MongoDB (no replica set), transactions fall back to ordinary writes. Seat-hold atomicity does not depend on them.
- Check-in opens `CHECKIN_OPEN_HOURS` before departure (default 1000 so every seeded flight can be demoed; real airlines use about 48).
- Flights beyond the first `SEED_SEAT_DAYS` days create seats lazily, so their pre-booked seats count toward load factor but not toward revenue.
- Refunds in mock mode are simulated; in Razorpay test mode the refund API is called and the status is recorded.
