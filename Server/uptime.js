// How long the server and each node were online. Seconds are added up per hour.
import express from 'express';
import { db } from './db.js';

const NAMES = ['server', 'gateway', 'sensor', 'motors'];
let counted = Object.fromEntries(NAMES.map((name) => [name, 0]));      // seconds not saved yet
const since = {};                                 // name -> { state, at }
let last = null;
let first = null;                                 // when counting began

export async function loadUptime() {
  await db.query("INSERT INTO options (key, value) VALUES ('uptime', to_jsonb(now())) ON CONFLICT DO NOTHING");
  const { rows: [row] } = await db.query("SELECT (value #>> '{}')::timestamptz AS at FROM options WHERE key = 'uptime'");
  first = row.at;
}

// Called every second with the state of every node
export function countUptime(states) {
  const now = Date.now();
  const seconds = last === null ? 0 : Math.min((now - last) / 1000, 5);
  last = now;
  for (const name of NAMES) {
    const state = name === 'server' ? 'online' : states[name];
    const up = state === 'online' || state === 'warning';
    if (up) counted[name] += seconds;
    if (since[name]?.up !== up) since[name] = { up, at: now };
  }
}

export async function saveUptime() {
  const batch = counted;
  counted = Object.fromEntries(NAMES.map((name) => [name, 0]));
  try {
    await db.query(
      `INSERT INTO uptime (name, hour, up) SELECT name, date_trunc('hour', now()), up FROM unnest($1::text[], $2::real[]) AS t (name, up)
       ON CONFLICT (name, hour) DO UPDATE SET up = LEAST(uptime.up + excluded.up, 3600)`, [NAMES, NAMES.map((name) => batch[name])]);
  } catch (err) {
    for (const name of NAMES) counted[name] += batch[name];                                      // keep them for the next try
    console.error('Could not save uptime:', err.message);
  }
}

// Percent online in the last day, week and month.
// Server: compared with the clock. Nodes: compared with the time the server was watching.
const PERIODS = { day: 24, week: 168, month: 720 };
export const uptimeRoutes = express.Router();
uptimeRoutes.get('/', async (req, res) => {
  const out = { first, parts: Object.fromEntries(NAMES.map((name) => [name, { since: since[name] ?? null }])) };
  for (const [period, hours] of Object.entries(PERIODS)) {
    const { rows } = await db.query(
      `SELECT name, sum(up)::float8 AS up FROM uptime
       WHERE hour >= date_trunc('hour', now()) - make_interval(hours => $1) GROUP BY name`, [hours - 1]);
    // Saved seconds + the ones of the last minute
    const up = (name) => (rows.find((row) => row.name === name)?.up ?? 0) + counted[name];
    const start = Math.max(first, Math.floor(Date.now() / 3600_000 - hours + 1) * 3600_000);
    for (const name of NAMES) {
      const total = name === 'server' ? (Date.now() - start) / 1000 : up('server');
      out.parts[name][period] = total > 0 ? Math.min(100, (up(name) / total) * 100) : null;
    }
  }
  res.json(out);
});
