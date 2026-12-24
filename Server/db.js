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

async function loadHistory() {
  const { rows } = await db.query(HISTORY_SQL, [await getSensorId()]);
  return rows.map((row) => {
    const out = { t: row.t };
    for (const n of NAMES) if (row[`${n}_n`] > 0) out[n] = [row[n], row[`${n}_n`]];
    return out;
  });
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
