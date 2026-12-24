// Repair tickets. Several alerts about one area in a short time open a ticket for the right people.
import express from 'express';
import { alarmById } from './alarms.js';
import { need } from './auth.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';
import { mailTicket } from './mail.js';
import { can, ROLES } from './permissions.js';
import { alertTitle } from './texts.js';

// Which alerts belong together, and which account types know about them
export const AREAS = {
  air: { name: 'Gas and air', keys: ['gas', 'air'], types: ['safety'] },
  climate: { name: 'Temperature and humidity', keys: ['temp', 'hum'], types: ['safety', 'technician'] },
  power: { name: 'Power and motors', keys: ['volt', 'curr', 'motor'], types: ['engineer', 'technician'] },
  devices: { name: 'Devices and network', keys: ['gateway', 'sensor', 'motors'], types: ['technician'] }
};
const areaOf = (key) => Object.keys(AREAS).find((area) => AREAS[area].keys.includes(key));
const TYPES = Object.keys(ROLES).filter((role) => role !== 'admin');      // the admin always gets them

let rules = {
  count: 3, minutes: 10,
  types: Object.fromEntries(Object.entries(AREAS).map(([area, { types }]) => [area, types]))
};
export async function loadRules() {
  const { rows: [row] } = await db.query("SELECT value FROM options WHERE key = 'tickets'");
  if (row) rules = { ...rules, ...row.value };
}

// Set by index.js
export const around = { readings: () => ({}), broadcast: () => {} };

async function create({ area, problem, alerts, by = null }) {
  const { rows: [ticket] } = await db.query(
    `INSERT INTO tickets (area, problem, alerts, reading, types, created_by) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT DO NOTHING RETURNING *`,
    [area, problem, JSON.stringify(alerts), around.readings(), rules.types[area], by]);
  if (!ticket) return null;                       // there is already an open one
  around.broadcast({ type: 'tickets', added: { id: ticket.id, problem, types: ticket.types } });
  mailTicket(ticket, AREAS[area].name).catch((err) => console.error('Could not mail a ticket:', err.message));
  return ticket;
}

const slim = ({ key, side, level, value, limit }, at) => ({ key, side, level, value, limit, at });

// ---------- Automatic ----------
const recent = Object.fromEntries(Object.keys(AREAS).map((area) => [area, []]));

export async function countAlerts(alerts) {
  const now = Date.now();
  for (const area of new Set(alerts.map((alert) => areaOf(alert.key)))) {
    const added = alerts.filter((alert) => areaOf(alert.key) === area).map((alert) => slim(alert, now));

    // An open automatic ticket collects the new alerts (the newest 50)
    const { rows: [open] } = await db.query(
      'SELECT id, alerts FROM tickets WHERE area = $1 AND created_by IS NULL AND fixed_at IS NULL', [area]);
    if (open) {
      await db.query('UPDATE tickets SET alerts = $1 WHERE id = $2', [JSON.stringify([...open.alerts, ...added].slice(-50)), open.id]);
      around.broadcast({ type: 'tickets' });
      continue;
    }
    recent[area] = [...recent[area], ...added].filter((alert) => now - alert.at < rules.minutes * 60_000);
    if (recent[area].length < rules.count) continue;
    const list = recent[area];
    recent[area] = [];
    const names = [...new Set(list.map(alertTitle))].join(', ');
    await create({ area, problem: `${list.length} alerts within ${rules.minutes} minutes: ${names}`, alerts: list });
  }
}

// ---------- Routes ----------
export const ticketRoutes = express.Router();

const mayFix = (user, ticket) => can(user, 'tickets.work') || ticket.types.includes(user.role);
const readText = (value, max, name) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new Refused(400, `${name}: use 1 to ${max} characters`);
  return text;
};

// Open ones first, then the newest fixed ones
ticketRoutes.get('/', async (req, res) => {
  const { rows } = await db.query('SELECT * FROM tickets ORDER BY fixed_at IS NOT NULL, created_at DESC LIMIT 200');
  res.json({
    areas: Object.fromEntries(Object.entries(AREAS).map(([area, { name }]) => [area, name])),
    types: Object.fromEntries(TYPES.map((type) => [type, ROLES[type].name])),
    rules,
    tickets: rows.map((ticket) => ({ ...ticket, mayFix: !ticket.fixed_at && mayFix(req.user, ticket) }))
  });
});

ticketRoutes.post('/', need('tickets.work'), async (req, res) => {
  const { alarm: alarmId } = req.body ?? {};
  const alarm = alarmId === undefined ? null : alarmById(alarmId);
  if (alarmId !== undefined && !alarm) throw new Refused(404, 'This alert does not exist');
  const area = alarm ? areaOf(alarm.key) : req.body?.area;
  if (typeof area !== 'string' || !Object.hasOwn(AREAS, area)) throw new Refused(400, 'Pick an area');
  const ticket = await create({
    area, problem: readText(req.body?.problem, 500, 'Problem'), by: req.user.username,
    alerts: alarm ? [slim(alarm, alarm.start)] : []
  });
  await log(req.user, 'made a ticket', { ticket: ticket.id });
  res.json({ id: ticket.id });
});

ticketRoutes.post('/:id/fix', async (req, res) => {
  const { rows: [ticket] } = /^\d{1,18}$/.test(req.params.id)
    ? await db.query('SELECT * FROM tickets WHERE id = $1', [req.params.id]) : { rows: [] };
  if (!ticket) throw new Refused(404, 'This ticket does not exist');
  if (!mayFix(req.user, ticket)) throw new Refused(403, 'Your account may not do this');
  const fixedBy = readText(req.body?.fixedBy, 60, 'Fixed by');
  const how = readText(req.body?.how, 1000, 'How it was fixed');
  const { rowCount } = await db.query(
    'UPDATE tickets SET fixed_by = $1, fixed_how = $2, closed_by = $3, fixed_at = now() WHERE id = $4 AND fixed_at IS NULL',
    [fixedBy, how, req.user.username, ticket.id]);
  if (!rowCount) throw new Refused(409, 'This ticket is already closed');
  recent[ticket.area] = [];                       // start counting again
  around.broadcast({ type: 'tickets' });
  await log(req.user, 'closed a ticket', { ticket: ticket.id, 'fixed by': fixedBy });
  res.json({ ok: true });
});

// When a ticket opens itself, and who gets it. Admin only.
ticketRoutes.put('/rules', need('users.manage'), async (req, res) => {
  const { count, minutes, types } = req.body ?? {};
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new Refused(400, 'Alerts: use 1 to 50');
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Refused(400, 'Minutes: use 1 to 1440');
  const next = {};
  for (const area in AREAS) {
    const list = types?.[area];
    if (!Array.isArray(list) || !list.every((type) => TYPES.includes(type))) throw new Refused(400, 'Unknown account type');
    next[area] = [...new Set(list)];
  }
  const value = { count, minutes, types: next };
  await db.query("INSERT INTO options (key, value) VALUES ('tickets', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [value]);
  rules = value;
  around.broadcast({ type: 'tickets' });
  await log(req.user, 'changed ticket rules', { alerts: count, minutes });
  res.json({ ok: true });
});
