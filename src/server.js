import express from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import cron from 'node-cron';
import { Server } from 'socket.io';
import { ZodError } from 'zod';
import { cfg } from './config.js';
import { Seat, Booking } from './models/index.js';
import { setIO, emitSeats } from './lib/helpers.js';
import authRoutes from './routes/auth.js';
import publicRoutes from './routes/public.js';
import seatRoutes from './routes/seats.js';
import { bookings, payments } from './routes/bookings.js';
import { checkin, gate } from './routes/checkin.js';
import adminRoutes from './routes/admin.js';

const app = express();
const server = http.createServer(app);
const origins = cfg.client.split(',');
const io = new Server(server, { cors: { origin: origins } });
setIO(io);

app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: origins }));
app.use(express.json({ limit: '100kb' }));
app.use(rateLimit({ windowMs: 60e3, limit: 600 }));
app.get('/api/health', (_q, res) => res.json({ ok: true, mockPayments: cfg.mock }));
app.use('/api/auth', rateLimit({ windowMs: 60e3, limit: 30 }), authRoutes);
app.use('/api/seats', seatRoutes);
app.use('/api/bookings', bookings);
app.use('/api/payments', payments);
app.use('/api/checkin', checkin);
app.use('/api/verify-gate', gate);
app.use('/api/admin', adminRoutes);
app.use('/api', publicRoutes);

app.use((err, _req, res, _next) => {
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (err.code === 11000) return res.status(409).json({ error: 'Duplicate record' });
  if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid id' });
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
});

io.on('connection', (s) => {
  s.on('join:flight', (id) => s.join(`flight:${id}`));
  s.on('leave:flight', (id) => s.leave(`flight:${id}`));
  s.on('join:admin', (token) => { try { if (jwt.verify(token, cfg.jwt).role === 'admin') { s.join('admin:live'); s.emit('admin:joined'); } } catch { /* ignore */ } });
});

// Hold-expiry job: free expired holds and tell every open seat map
cron.schedule('*/15 * * * * *', async () => {
  try {
    const now = new Date();
    const expired = await Seat.find({ status: 'held', holdExpiresAt: { $lt: now } }).select('flightId seatNo').lean();
    if (expired.length) {
      await Seat.updateMany({ _id: { $in: expired.map((x) => x._id) }, status: 'held', holdExpiresAt: { $lt: now } }, { status: 'available', $unset: { heldBy: 1, holdExpiresAt: 1 } });
      const by = {}; expired.forEach((x) => (by[x.flightId] ||= []).push(x.seatNo));
      Object.entries(by).forEach(([f, s]) => emitSeats(f, s, 'available'));
    }
    await Booking.deleteMany({ status: 'pending', createdAt: { $lt: new Date(Date.now() - 20 * 60e3) } });
  } catch (e) { console.error('cron', e.message); }
});

await mongoose.connect(cfg.mongo);
await Promise.all([Seat.syncIndexes(), Booking.syncIndexes()]);
server.listen(cfg.port, () => console.log(`SkyBook API on :${cfg.port} | payments: ${cfg.mock ? 'MOCK gateway' : 'Razorpay test'}`));
