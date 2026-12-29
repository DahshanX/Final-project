// Login, logout, passwords and "who is asking?"
import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import connectPgSimple from 'connect-pg-simple';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import session from 'express-session';
import { alertsOf, everyone } from './areas.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';
import { can, PERMISSIONS, permissionsOf, ROLES } from './permissions.js';

if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is missing in .env');

const WEEK_MS = 7 * 24 * 3600_000;
const MIN_PASSWORD = 10;

const PgStore = connectPgSimple(session);
export const readSession = session({
  store: new PgStore({ pool: db }),
  name: '__Host-session',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,                                  // each visit starts the week again
  cookie: { httpOnly: true, secure: true, sameSite: 'lax', maxAge: WEEK_MS }
});

// The account behind a session, or null. Read every time, so changes work right away.
export async function userOf(sess) {
  if (!sess?.userId) return null;
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1 AND version = $2 AND active',
    [sess.userId, sess.version]);
  return rows[0] ?? null;
}

// ---------- Checks used by the other files ----------

// Only this site may send changes (blocks tricks from other websites)
export function sameSite(req) {
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}
export function onlyThisSite(req, res, next) {
  if (req.method !== 'GET' && !sameSite(req)) throw new Refused(403, 'Wrong website');
  next();
}

export async function needLogin(req, res, next) {
  req.user = await userOf(req.session);
  if (!req.user) throw new Refused(401, 'Please log in');
  if (req.user.must_change) throw new Refused(401, 'Choose a new password first');
  next();
}

export function check(user, ...permissions) {
  if (!permissions.some((permission) => can(user, permission))) {
    throw new Refused(403, 'Your account may not do this');
  }
}
export const need = (...permissions) => (req, res, next) => { check(req.user, ...permissions); next(); };

// ---------- Passwords ----------
export const makePassword = () => randomBytes(9).toString('base64url');
export const hash = (password) => argon2.hash(password);

// Checked when the name doesn't exist, so both cases take the same time
const nobody = await hash(randomBytes(16));

// ---------- Routes ----------
export const authRoutes = express.Router();

const describe = (user) => ({
  username: user.username,
  role: user.role,
  type: ROLES[user.role].name,
  mustChange: user.must_change,
  popup: user.popup,
  alerts: alertsOf(user),                         // which ones show a pop-up
  everyone,                                       // red ones that everybody gets
  permissions: permissionsOf(user),
  allowed: permissionsOf(user).map((key) => PERMISSIONS[key] ?? 'Manage accounts')
});

const startSession = (req, user) => new Promise((resolve, reject) => {
  req.session.regenerate((err) => {               // new session id after every login
    if (err) return reject(err);
    req.session.userId = user.id;
    req.session.version = user.version;
    resolve();
  });
});

// 10 wrong passwords per 15 minutes
const slowDown = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many tries. Wait 15 minutes.' }
});

authRoutes.post('/login', slowDown, async (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== 'string' || typeof password !== 'string' || password.length > 200) {
    throw new Refused(400, 'Type your name and password');
  }
  const { rows: [user] } = await db.query('SELECT * FROM users WHERE username = $1', [username.trim().toLowerCase()]);
  const right = await argon2.verify(user?.password_hash ?? nobody, password);
  if (!user || !right || !user.active) throw new Refused(401, 'Wrong name or password');

  await startSession(req, user);
  await db.query('UPDATE users SET last_login = now() WHERE id = $1', [user.id]);
  await log(user, 'login');
  res.json(describe(user));
});

authRoutes.get('/me', async (req, res) => {
  const user = await userOf(req.session);
  if (!user) throw new Refused(401, 'Please log in');
  res.json(describe(user));
});

// Set by index.js: closes the live connections of an account or session
export const live = { close: () => {} };

authRoutes.post('/password', slowDown, async (req, res) => {
  const user = await userOf(req.session);
  if (!user) throw new Refused(401, 'Please log in');
  const { current, next } = req.body ?? {};
  if (typeof current !== 'string' || typeof next !== 'string' || current.length > 200 || next.length > 200) {
    throw new Refused(400, 'Fill in both passwords');
  }
  // 403, because 401 means "not logged in" to the pages
  if (!await argon2.verify(user.password_hash, current)) throw new Refused(403, 'The current password is wrong');
  if (next.length < MIN_PASSWORD) throw new Refused(400, `Use at least ${MIN_PASSWORD} characters`);
  if (next === current) throw new Refused(400, 'Choose a different password');
  if (next.toLowerCase().includes(user.username)) throw new Refused(400, 'Don\'t use your name in the password');

  // A new version logs out every other device
  const { rows: [changed] } = await db.query(
    'UPDATE users SET password_hash = $1, must_change = false, version = version + 1 WHERE id = $2 RETURNING *',
    [await hash(next), user.id]);
  await startSession(req, changed);
  live.close({ userId: user.id });
  await log(user, 'changed own password');
  res.json(describe(changed));
});

authRoutes.post('/logout', async (req, res) => {
  const { sessionID } = req;
  await new Promise((resolve, reject) => req.session.destroy((err) => (err ? reject(err) : resolve())));
  live.close({ sessionID });
  res.clearCookie('__Host-session', { path: '/', secure: true, httpOnly: true, sameSite: 'lax' });
  res.json({ ok: true });
});
