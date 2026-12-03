import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User } from '../models/index.js';
import { sign, auth } from '../middleware/auth.js';
import { wrap, httpErr, audit } from '../lib/helpers.js';

const r = Router();
const reg = z.object({ name: z.string().min(2), email: z.string().email(), password: z.string().min(6) });
const out = (u) => ({ token: sign(u), user: { id: u._id, name: u.name, email: u.email, role: u.role } });

r.post('/register', wrap(async (req, res) => {
  const b = reg.parse(req.body);
  if (await User.findOne({ email: b.email.toLowerCase() })) throw httpErr(409, 'Email already registered');
  const u = await User.create({ ...b, password: await bcrypt.hash(b.password, 10), role: 'passenger' }); // role is never client-controlled
  await audit('USER_REGISTER', { id: u._id, name: u.name, role: u.role }, 'user', u._id);
  res.status(201).json(out(u));
}));
r.post('/login', wrap(async (req, res) => {
  const { email, password } = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
  const u = await User.findOne({ email: email.toLowerCase() });
  if (!u || !(await bcrypt.compare(password, u.password))) throw httpErr(401, 'Wrong email or password');
  res.json(out(u));
}));
r.get('/me', auth, wrap(async (req, res) => res.json({ user: req.user })));
export default r;
