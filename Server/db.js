// Everything that talks to PostgreSQL
import pg from 'pg';

const NAMES = ['temp', 'hum', 'gas', 'air', 'volt', 'curr'];
const CACHE_MS = 10_000;

export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000
});
db.on('error', (err) => console.error('Database connection lost:', err.message));

export const closeDb = () => db.end();

// Write down who did what
export async function log(user, action, detail = null) {
  await db.query('INSERT INTO audit_log (user_id, username, action, detail) VALUES ($1, $2, $3, $4)',
    [user.id, user.username, action, detail]);
}

// The sensor node's id (created the first time)
let sensorId;
async function getSensorId() {
  if (!sensorId) {
    const { rows } = await db.query(
      `INSERT INTO devices (name, label, kind) VALUES ('sensor', 'Sensor node', 'sensor')
       ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`
    );
    sensorId = rows[0].id;
  }
  return sensorId;
}

export async function saveReading(values) {
  await db.query('INSERT INTO readings (device_id, payload) VALUES ($1, $2)',
    [await getSensorId(), values]);
}

// Average and number of readings per 15 minutes, for the last 24 hours.
// Row: { t: start time in ms, temp: [average, count], ... }
const columns = NAMES.map((n) =>
  `avg((payload->>'${n}')::float8) AS ${n}, count(payload->>'${n}')::int AS ${n}_n`).join(', ');

const HISTORY_SQL = `
  SELECT (extract(epoch FROM date_bin('15 minutes', ts, 'epoch')) * 1000)::float8 AS t, ${columns}
  FROM readings
  WHERE device_id = $1
    AND ts >= date_bin('15 minutes', now(), 'epoch') - interval '23 hours 45 minutes'
  GROUP BY 1 ORDER BY 1`;

const tidyRow = (row) => {
  const out = { t: row.t };
  for (const n of NAMES) if (row[`${n}_n`] > 0) out[n] = [row[n], row[`${n}_n`]];
  return out;
};

async function loadHistory() {
  const { rows } = await db.query(HISTORY_SQL, [await getSensorId()]);
  return rows.map(tidyRow);
}

// The same for any period: one row per "step" seconds, counted from the start
export async function getPeriod(from, to, step) {
  const { rows } = await db.query(
    `SELECT (extract(epoch FROM date_bin(make_interval(secs => $3), ts, $1)) * 1000)::float8 AS t, ${columns}
     FROM readings WHERE ts >= $1 AND ts < $2 GROUP BY 1 ORDER BY 1`, [new Date(from), new Date(to), step]);
  return rows.map(tidyRow);
}

// What every sensor said at one moment. Sensors report in separate messages,
// so each one gets its own closest value, at most 1 minute away.
// closest = time of the closest message at all, for when there is nothing in that minute
export async function getMoment(time) {
  const at = new Date(time);
  const { rows } = await db.query(
    `SELECT ts, payload FROM readings WHERE ts BETWEEN $1::timestamptz - interval '1 minute' AND $1::timestamptz + interval '1 minute'
     ORDER BY abs(extract(epoch FROM ts - $1::timestamptz)), ts`, [at]);
  const values = {};
  for (const { ts, payload } of rows) {
    for (const name of [...NAMES, 'motor']) {
      if (payload[name] !== undefined && payload[name] !== null) values[name] ??= { value: payload[name], t: ts.getTime() };
    }
  }
  if (rows.length) return { values, closest: rows[0].ts.getTime() };
  const { rows: [other] } = await db.query(
    `SELECT ts FROM ((SELECT ts FROM readings WHERE ts < $1 ORDER BY ts DESC LIMIT 1)
                     UNION ALL (SELECT ts FROM readings WHERE ts > $1 ORDER BY ts LIMIT 1)) AS near
     ORDER BY abs(extract(epoch FROM ts - $1::timestamptz)) LIMIT 1`, [at]);
  return { values, closest: other?.ts.getTime() ?? null };
}

// Reuse the answer for a few seconds, so many viewers don't slow the database
let cache = null;
let cachedAt = 0;
export async function getHistory() {
  if (!cache || Date.now() - cachedAt > CACHE_MS) {
    cachedAt = Date.now();
    cache = loadHistory();
    cache.catch(() => { cache = null; });
  }
  return cache;
}
