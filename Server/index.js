// ServoSphere server app: saves sensor readings from MQTT to PostgreSQL
import mqtt from 'mqtt';
import pg from 'pg';
import { parseReading } from './readings.js';

const TOPIC = 'servosphere/sensors/#';

// ---------- Database ----------
const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000
});
db.on('error', (err) => console.error('Database connection lost:', err.message));

// Get the sensor node's id (create it the first time)
const { rows } = await db.query(
  `INSERT INTO devices (name, label, kind) VALUES ('sensor', 'Sensor node', 'sensor')
   ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
   RETURNING id`
);
const sensorId = rows[0].id;
console.log('Database connected');

// ---------- MQTT ----------
const client = mqtt.connect(process.env.MQTT_URL, {
  username: process.env.MQTT_USER,
  password: process.env.MQTT_PASSWORD
});

client.on('connect', () => console.log('MQTT connected'));
client.on('error', (err) => console.error('MQTT error:', err.message));

client.subscribe(TOPIC, (err, granted) => {
  if (err || granted.some((g) => g.qos >= 128)) console.error('Could not subscribe to', TOPIC);
  else console.log('Listening to', TOPIC);
});

// Check each message, then save it
client.on('message', async (topic, message) => {
  const reading = parseReading(topic, message);
  if (!reading) {
    console.warn('Ignored a bad message on', topic);
    return;
  }
  try {
    await db.query('INSERT INTO readings (device_id, payload) VALUES ($1, $2)', [sensorId, reading]);
  } catch (err) {
    console.error('Could not save reading:', err.message);
  }
});

// ---------- Clean stop ----------
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await client.endAsync();
  await db.end();
  console.log('Stopped');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
