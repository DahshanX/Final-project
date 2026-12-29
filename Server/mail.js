// Alert mails. Each person picks an address and a level; the admin can switch it off per account.
import { randomInt } from 'node:crypto';
import express from 'express';
import nodemailer from 'nodemailer';
import { alertsOf, everyone, getsAlert } from './areas.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';
import { alertHelp, alertTitle, alertValue, partName, timeText } from './texts.js';

const SITE = process.env.SITE_URL || 'https://servosphere.dev';
const GATHER_MS = 3000;                           // alerts that come together go in one mail
const PAUSE_MS = 15_000;                          // at most one alert mail every 15 seconds per person
const REPEAT_MS = 15 * 60_000;                    // the same alert again: not within 15 minutes
const DAY_LIMIT = 400;                            // Gmail stops at 500 a day
const CODE_MS = 15 * 60_000;
export const LEVELS = ['warning', 'alarm', 'off'];

const { MAIL_USER, MAIL_PASSWORD } = process.env;
const host = process.env.MAIL_HOST || 'smtp.gmail.com';
const sender = MAIL_USER && MAIL_PASSWORD ? nodemailer.createTransport({
  host,
  port: Number(process.env.MAIL_PORT) || 587,
  requireTLS: host !== '127.0.0.1',               // only a test on this server may skip encryption
  auth: { user: MAIL_USER, pass: MAIL_PASSWORD },
  connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000
}) : null;

// ---------- Sending ----------
let day = '', sentToday = 0;
async function send(to, subject, text) {
  if (!sender) throw new Refused(503, 'The admin has not set up the mail account yet');
  const today = new Date().toDateString();
  if (day !== today) { day = today; sentToday = 0; }
  if (sentToday >= DAY_LIMIT) throw new Refused(503, 'Too many mails today');
  sentToday += 1;
  await sender.sendMail({ from: { name: 'ServoSphere', address: MAIL_USER }, to, subject, text });
}

// One more try after half a minute
function sendSafely(to, subject, text, again = true) {
  send(to, subject, text).catch((err) => {
    console.error('Could not send a mail:', err.message);
    if (again && !(err instanceof Refused)) setTimeout(() => sendSafely(to, subject, text, false), 30_000).unref();
  });
}

const FOOTER = `\n\n${SITE}\nChange or stop these mails: menu > Alert emails.`;

// ---------- Alerts ----------
const waiting = new Map();                        // user id -> { alerts, timer, last }
const repeats = new Map();                        // "user key side level" -> time of the last mail

export async function mailAlerts(alerts) {
  if (!sender || !alerts.length) return;
  const { rows } = await db.query(
    "SELECT id, role, alerts, mail_level FROM users WHERE active AND mail AND email IS NOT NULL AND mail_level <> 'off'");
  const now = Date.now();
  for (const [key, at] of repeats) if (now - at > REPEAT_MS) repeats.delete(key);

  for (const user of rows) {
    const { id, mail_level: level } = user;
    const box = waiting.get(id) ?? { alerts: [], timer: null, last: 0 };
    waiting.set(id, box);
    for (const alert of alerts) {
      const repeat = [id, alert.key, alert.side, alert.level].join(' ');
      if ((level === 'alarm' && alert.level !== 'alarm') || !getsAlert(user, alert) || repeats.has(repeat)) continue;
      repeats.set(repeat, now);
      box.alerts.push({ ...alert, at: now });
    }
    if (box.alerts.length && !box.timer) {
      box.timer = setTimeout(() => deliver(id, box), Math.max(GATHER_MS, box.last + PAUSE_MS - now));
      box.timer.unref();
    }
  }
}

async function deliver(id, box) {
  const alerts = box.alerts;
  Object.assign(box, { alerts: [], timer: null, last: Date.now() });
  try {
    // Ask again: the admin may have switched it off meanwhile
    const { rows: [user] } = await db.query(
      "SELECT email FROM users WHERE id = $1 AND active AND mail AND email IS NOT NULL AND mail_level <> 'off'", [id]);
    if (!user) return;
    const worst = alerts.find((alert) => alert.level === 'alarm') ?? alerts[0];
    const more = alerts.length > 1 ? ` and ${alerts.length - 1} more` : '';
    sendSafely(user.email, `${worst.level === 'alarm' ? 'RED alarm' : 'Yellow warning'}: ${alertTitle(worst)}${more}`,
      alerts.map((alert) => [
        `${alert.level === 'alarm' ? 'RED ALARM' : 'YELLOW WARNING'}: ${alertTitle(alert)}`,
        alertValue(alert) && `Reading: ${alertValue(alert)}`,
        `Time: ${timeText(alert.at)}`,
        `What to do: ${alertHelp(alert)}`
      ].filter(Boolean).join('\n')).join('\n\n') + FOOTER);
  } catch (err) {
    console.error('Could not prepare a mail:', err.message);
  }
}

// ---------- Tickets: to everyone of the connected types, and the admin ----------
export async function mailTicket(ticket, areaName) {
  if (!sender) return;
  const { rows } = await db.query(
    `SELECT email FROM users WHERE active AND mail AND email IS NOT NULL AND mail_level <> 'off'
     AND (role = 'admin' OR role = ANY($1))`, [ticket.types]);
  const lines = ticket.alerts.map((alert) => `- ${timeText(alert.at)}  ${alertTitle(alert)}  ${alertValue(alert)}`);
  const text = [`Repair ticket ${ticket.id} (${areaName})`, `Problem: ${ticket.problem}`,
    lines.length ? 'Alerts:\n' + lines.join('\n') : '',
    `Open the ticket: ${SITE}/tickets.html`].filter(Boolean).join('\n\n');
  for (const { email } of rows) sendSafely(email, `Repair ticket ${ticket.id}: ${ticket.problem.slice(0, 80)}`, text + FOOTER);
}

// ---------- Addresses ----------
export function readEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email && (email.length > 200 || !/^[^\s@<>,;:"()[\]\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email))) throw new Refused(400, 'This is not an email address');
  return email || null;
}

// The admin may set an address without a code, so tell its owner
export function mailWelcome({ username, email }) {
  if (sender) sendSafely(email, 'You get ServoSphere alerts now', `Hello,\n\nthe admin added this address to the account "${username}". Alerts about the robotic arm will come here.` + FOOTER);
}

// ---------- Your own mail settings ----------
export const mailRoutes = express.Router();
const codes = new Map();                          // user id -> { email, level, code, until, tries }
const asked = new Map();                          // user id -> times a code was sent

export const alertName = (key) => (key === 'motor' ? 'Motor fault' : partName(key));
const mine = (user) => ({ ready: Boolean(sender), allowed: user.mail, email: user.email, level: user.mail_level,
  about: alertsOf(user).map(alertName), everyone: everyone.map(alertName) });
mailRoutes.get('/', (req, res) => res.json(mine(req.user)));

mailRoutes.put('/', async (req, res) => {
  const { user } = req;
  const { level } = req.body ?? {};
  const email = readEmail(req.body?.email);
  if (!LEVELS.includes(level)) throw new Refused(400, 'Pick a level');
  if (!user.mail && level !== 'off') throw new Refused(403, 'The admin switched mails off for your account');

  if (!email || email === user.email) {
    if (!email && level !== 'off') throw new Refused(400, 'Type your email address');
    await db.query('UPDATE users SET email = $1, mail_level = $2 WHERE id = $3', [email, level, user.id]);
    codes.delete(user.id);
    return res.json({ saved: true });
  }

  // A new address must be confirmed, so nobody can send mails to a stranger
  const recent = (asked.get(user.id) ?? []).filter((at) => Date.now() - at < 3600_000);
  if (recent.length >= 5) throw new Refused(429, 'Too many codes. Wait an hour.');
  asked.set(user.id, [...recent, Date.now()]);
  const code = String(randomInt(1e6)).padStart(6, '0');
  try {
    await send(email, `Your ServoSphere code: ${code}`,
      `Hello ${user.username},\n\nyour code is ${code}. It works for 15 minutes.\n\nYou didn't ask for this? Then ignore this mail.`);
  } catch (err) {
    if (err instanceof Refused) throw err;
    console.error('Could not send a code:', err.message);
    throw new Refused(502, 'The mail could not be sent. Check the address or try again later.');
  }
  codes.set(user.id, { email, level, code, until: Date.now() + CODE_MS, tries: 0 });
  res.json({ saved: false });
});

mailRoutes.post('/confirm', async (req, res) => {
  const open = codes.get(req.user.id);
  if (!open || Date.now() > open.until || ++open.tries > 5) {
    codes.delete(req.user.id);
    throw new Refused(400, 'This code no longer works. Ask for a new one.');
  }
  if (String(req.body?.code ?? '').trim() !== open.code) throw new Refused(400, 'Wrong code');
  if (!req.user.mail) throw new Refused(403, 'The admin switched mails off for your account');
  codes.delete(req.user.id);
  await db.query('UPDATE users SET email = $1, mail_level = $2 WHERE id = $3', [open.email, open.level, req.user.id]);
  await log(req.user, 'set an alert email');
  res.json({ saved: true });
});
