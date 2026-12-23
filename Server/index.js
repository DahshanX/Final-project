// ServoSphere server app: links MQTT, PostgreSQL and the dashboard
import http from 'node:http';
import express from 'express';
import helmet from 'helmet';
import mqtt from 'mqtt';
import { WebSocketServer } from 'ws';
import { getHistory, saveReading, closeDb } from './db.js';
import { parsePulse, parseReading, parseStatus } from './readings.js';

const PORT = Number(process.env.PORT) || 3000;
const TOPICS = ['servosphere/sensors/#', 'servosphere/status/#'];
const FRESH_MS = 10_000;        // older readings are not "live"
const MAX_VIEWERS = 200;

// ---------- Web API ----------
const app = express();
app.use('/api', helmet());

// Last 24 hours, one row per 15 minutes
app.get('/api/history', async (req, res) => {
  try {
    res.json(await getHistory());
  } catch (err) {
    console.error('Could not load history:', err.message);
    res.status(503).json({ error: 'History is not available' });
  }
});

// Testing only: also serve the dashboard files (nginx does this on the live site)
if (process.env.DASHBOARD_DIR) app.use(express.static(process.env.DASHBOARD_DIR));

// ---------- Live updates (WebSocket) ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

function broadcast(message) {
  const text = JSON.stringify(message);
  for (const viewer of wss.clients) {
    if (viewer.readyState === viewer.OPEN) viewer.send(text);
  }
}

const lastReadings = new Map();   // newest message per topic
const nodes = {};                 // node name -> state
const pulses = {};                // node name -> time of its last pulse

// Without the gateway we can't know how the other nodes are doing
function statusMessage() {
  const gateway = nodes.gateway ?? 'unknown';
  const other = (name) => (gateway === 'online' ? nodes[name] ?? 'unknown' : 'unknown');
  return { type: 'status', nodes: { gateway, sensor: other('sensor'), motors: other('motors') } };
}

// Send the age, not the time, because the viewer's clock can be wrong
const pulseMessage = (node) => ({ type: 'pulse', node, age: Date.now() - pulses[node] });

function savePulse(node) {
  pulses[node] = Date.now();
  broadcast(pulseMessage(node));
}

wss.on('connection', (viewer) => {
  if (wss.clients.size > MAX_VIEWERS) return viewer.close(1013, 'Too many viewers');
  viewer.alive = true;
  viewer.on('pong', () => { viewer.alive = true; });
  viewer.on('error', () => viewer.terminate());

  // Send the current state right away
  viewer.send(JSON.stringify(statusMessage()));
  for (const node in pulses) viewer.send(JSON.stringify(pulseMessage(node)));
  for (const message of lastReadings.values()) {
    if (Date.now() - message.ts < FRESH_MS) viewer.send(JSON.stringify(message));
  }
});

// Drop viewers that stopped answering
const heartbeat = setInterval(() => {
  for (const viewer of wss.clients) {
    if (!viewer.alive) { viewer.terminate(); continue; }
    viewer.alive = false;
    viewer.ping();
  }
}, 30_000);

// ---------- MQTT ----------
const client = mqtt.connect(process.env.MQTT_URL, {
  username: process.env.MQTT_USER,
  password: process.env.MQTT_PASSWORD
});

client.on('connect', () => console.log('MQTT connected'));
client.on('error', (err) => console.error('MQTT error:', err.message));

// Broker lost: node states are unknown until it returns
client.on('close', () => {
  for (const name in nodes) delete nodes[name];
  broadcast(statusMessage());
});

client.subscribe(TOPICS, (err, granted) => {
  if (err || granted.some((g) => g.qos >= 128)) console.error('Could not subscribe');
  else console.log('Listening to', TOPICS.join(', '));
});

client.on('message', async (topic, message, packet) => {
  // Pulse from an ESP (a stored one is old, so skip it)
  const pulse = parsePulse(topic);
  if (pulse) {
    if (!packet.retain) savePulse(pulse);
    return;
  }

  // Node online / offline
  const status = parseStatus(topic, message);
  if (status) {
    nodes[status.node] = status.state;
    broadcast(statusMessage());
    return;
  }

  // Sensor reading
  const values = parseReading(topic, message);
  if (!values) {
    console.warn('Ignored a bad message on', topic);
    return;
  }

  // Live first, so the dashboard works even if the database is down
  const live = { type: 'reading', ts: Date.now(), values };
  lastReadings.set(topic, live);
  broadcast(live);

  try {
    await saveReading(values);
  } catch (err) {
    console.error('Could not save reading:', err.message);
  }
});

// ---------- Start and stop ----------
server.listen(PORT, '127.0.0.1', () => console.log('Web server on port', PORT));

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  for (const viewer of wss.clients) viewer.terminate();
  server.close();
  await client.endAsync();
  await closeDb();
  console.log('Stopped');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
