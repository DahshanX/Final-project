// One alarm list for everyone. Checked every second, also when no page is open.
import { randomUUID } from 'node:crypto';
import express from 'express';
import { need } from './auth.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';
import { settings } from './settings.js';

const CLEAR_MS = 10_000;                          // must be fine for 10 s before an alarm clears
const MAX_ALARMS = 200;                           // newest ones sent to the pages

let list = [];                                    // newest first
let active = new Set();                           // keys that are wrong right now
const okSince = {};                               // key -> since when it is fine again
const unsaved = new Set();
let changed = false;

// Set by index.js. run(alerts, started): alerts are new or got worse, started are only the new ones
export const onAlert = { run: () => {} };
export const alarmById = (id) => list.find((alarm) => alarm.id === id);

export async function loadAlarms() {
  const { rows } = await db.query('SELECT * FROM alarms ORDER BY started_at DESC LIMIT $1', [MAX_ALARMS]);
  list = rows.map((row) => ({
    id: row.id, key: row.key, side: row.side, level: row.level, value: row.value, limit: row.limit_value,
    start: row.started_at.getTime(), end: row.ended_at?.getTime() ?? null,
    ackedBy: row.acked_by, ackedAt: row.acked_at?.getTime() ?? null
  }));
}

// Is a reading outside its limits?
export function limitHit(name, value) {
  const { warn, alarm } = settings.sensors[name];
  for (const [level, [low, high]] of [['alarm', alarm], ['warning', warn]]) {
    if (value > high) return { level, side: 'high', limit: high, value };
    if (low !== null && value < low) return { level, side: 'low', limit: low, value };
  }
  return {};
}

function touch(alarm) {
  unsaved.add(alarm);
  changed = true;
}

// found: key -> { level, side, limit, value }, or {} when it is fine.
// Things we know nothing about are left out.
export function checkAlarms(found) {
  const now = Date.now();
  const before = [...active].sort().join();
  active = new Set();
  const started = [], worse = [];

  for (const [key, { level, side = null, limit = null, value = null }] of Object.entries(found)) {
    let open = list.find((alarm) => alarm.key === key && !alarm.end);

    // Too high became too low: that is a new alarm
    if (open && level && open.side !== side) { open.end = now; touch(open); open = null; }

    if (level) {
      delete okSince[key];
      active.add(key);
      if (!open) {
        open = { id: randomUUID(), key, side, level, value, limit, start: now, end: null, ackedBy: null, ackedAt: null };
        list.unshift(open);
        started.push(open);
        touch(open);
        continue;
      }
      if (side === 'high' ? value > open.value : side === 'low' && value < open.value) { open.value = value; touch(open); }
      if (level === 'alarm' && open.level === 'warning') {       // it got worse, so it needs a new look
        Object.assign(open, { level, limit, ackedBy: null, ackedAt: null });
        worse.push(open);
        touch(open);
      }
    } else if (open) {
      okSince[key] ??= now;
      if (now - okSince[key] >= CLEAR_MS) { open.end = okSince[key]; delete okSince[key]; touch(open); }
      else active.add(key);
    }
  }
  if (started.length || worse.length) onAlert.run([...started, ...worse].map((alarm) => ({ ...alarm })), started.map((alarm) => ({ ...alarm })));
  if (before !== [...active].sort().join()) changed = true;
}

export const alarmMessage = () => ({
  type: 'alarms',
  alarms: list.slice(0, MAX_ALARMS).map((alarm) => ({
    ...alarm, condition: alarm.end ? 'cleared' : active.has(alarm.key) ? 'active' : 'not confirmed'
  }))
});

// Save and send what changed. Not saved = tried again next second.
let saving = false;
export async function flushAlarms(send) {
  if (changed) { changed = false; send(alarmMessage()); }
  if (saving || !unsaved.size) return;
  saving = true;
  try {
    for (const alarm of [...unsaved]) {
      unsaved.delete(alarm);
      try {
        await db.query(
          `INSERT INTO alarms (id, key, side, level, value, limit_value, started_at, ended_at, acked_by, acked_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (id) DO UPDATE SET level = $4, value = $5, limit_value = $6, ended_at = $8, acked_by = $9, acked_at = $10`,
          [alarm.id, alarm.key, alarm.side, alarm.level, alarm.value, alarm.limit, new Date(alarm.start),
            alarm.end && new Date(alarm.end), alarm.ackedBy, alarm.ackedAt && new Date(alarm.ackedAt)]);
      } catch (err) {
        unsaved.add(alarm);
        throw err;
      }
    }
    // Keep all open alarms, but not endless old ones, in memory
    list = list.filter((alarm, i) => i < MAX_ALARMS || !alarm.end);
  } catch (err) {
    console.error('Could not save alarms:', err.message);
  } finally {
    saving = false;
  }
}

export const alarmRoutes = express.Router();

// Acknowledge = "I have seen it". It does not fix the cause.
alarmRoutes.post('/ack', need('alarms.ack'), async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length > MAX_ALARMS) throw new Refused(400, 'Pick at least one alarm');
  const seen = list.filter((alarm) => ids.includes(alarm.id) && !alarm.ackedBy);
  for (const alarm of seen) {
    Object.assign(alarm, { ackedBy: req.user.username, ackedAt: Date.now() });
    touch(alarm);
  }
  if (seen.length) await log(req.user, 'acknowledged alarms', { keys: seen.map((alarm) => alarm.key) });
  res.json({ count: seen.length });
});
