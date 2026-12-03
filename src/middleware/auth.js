import jwt from 'jsonwebtoken';
import { cfg } from '../config.js';
export const sign = (u) => jwt.sign({ id: String(u._id), role: u.role, name: u.name }, cfg.jwt, { expiresIn: '7d' });
const read = (req) => jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), cfg.jwt);
export const auth = (req, res, next) => { try { req.user = read(req); next(); } catch { res.status(401).json({ error: 'Please log in to continue' }); } };
export const softAuth = (req, res, next) => { try { req.user = read(req); } catch { /* anonymous */ } next(); };
export const admin = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Admin access only' }));
