// ServoSphere server app: links MQTT, PostgreSQL and the dashboard
import http from 'node:http';
import express from 'express';
import helmet from 'helmet';
import mqtt from 'mqtt';
import { WebSocketServer } from 'ws';
import { alarmMessage, alarmRoutes, checkAlarms, flushAlarms, limitHit, loadAlarms, onAlert } from './alarms.js';
import { armMessage, armRoutes, checkControl, link, onAnswer } from './arm.js';
import { authRoutes, live as sessionsOf, needLogin, onlyThisSite, readSession, sameSite, userOf } from './auth.js';
import { cameraMessage, cameraRoutes, cameraUpload, closeWatchers, pictures } from './camera.js';
import { getHistory, saveReading, closeDb } from './db.js';
import { Refused } from './errors.js';
import { details, notesRoutes } from './notes.js';
import { alertLogRoutes, exportRoutes } from './export.js';
import { mailAlerts, mailRoutes } from './mail.js';
import { can } from './permissions.js';
import { parsePulse, parseReading, parseStatus } from './readings.js';
import { loadSettings, onChange, settingsRoutes } from './settings.js';
import { loadOptions } from './areas.js';
import { around, countAlerts, ticketRoutes } from './tickets.js';
import { countUptime, loadUptime, saveUptime, uptimeRoutes } from './uptime.js';
import { loadRoles, userRoutes } from './users.js';

const PORT = Number(process.env.PORT) || 3000;
const TOPICS = ['servosphere/sensors/#', 'servosphere/status/#', 'servosphere/arm/ack'];
const FRESH_MS = 10_000;        // older readings are not "live"
const MAX_VIEWERS = 200;

await loadSettings();
await loadRoles();
await loadOptions();
await loadUptime();
await loadAlarms();

// ---------- Web API ----------
const app = express();
app.set('trust proxy', 'loopback');              // nginx runs on the same server
app.use('/api/camera', cameraUpload);            // the ESP32-CAM has its own key, no login
app.use('/api', helmet(), onlyThisSite, express.json({ limit: '20kb' }), readSession);
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// Login works without an account; everything below it needs one
app.use('/api', authRoutes);
app.use('/api', needLogin);
app.use('/api/users', userRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/alarms/log', alertLogRoutes);
app.use('/api/alarms', alarmRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/mail', mailRoutes);
app.use('/api/uptime', uptimeRoutes);
app.use('/api/export', exportRoutes);
app.use('/api/arm', armRoutes);
app.use('/api/camera', cameraRoutes);
app.use('/api', notesRoutes);

// Last 24 hours, one row per 15 minutes
app.get('/api/history', async (req, res) => {
  try {
    res.json(await getHistory());
  } catch (err) {
    console.error('Could not load history:', err.message);
    res.status(503).json({ error: 'History is not available' });
  }
});

// Unknown address, or something went wrong
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/api', (err, req, res, next) => {
  const status = err.status ?? 500;
  if (status >= 500) console.error(req.method, req.path, err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message });
});

// Testing only: also serve the dashboard files (nginx does this on the live site)
if (process.env.DASHBOARD_DIR) app.use(express.static(process.env.DASHBOARD_DIR));

// ---------- Live updates (WebSocket) ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

// Only people who are logged in get live data
server.on('upgrade', (req, socket, head) => {
  const refuse = (text) => socket.end(`HTTP/1.1 ${text}\r\nConnection: close\r\n\r\n`);
  socket.on('error', () => socket.destroy());
  if (req.url !== '/ws' || !sameSite(req)) return refuse('403 Forbidden');
  readSession(req, {}, async () => {
    try {
      const user = await userOf(req.session);
      if (!user || user.must_change) return refuse('401 Unauthorized');
      wss.handleUpgrade(req, socket, head, (viewer) => {
        Object.assign(viewer, { userId: user.id, sessionID: req.sessionID, mayMove: can(user, 'arm.move') });
        wss.emit('connection', viewer);
      });
    } catch (err) {
      console.error('Could not check a login:', err.message);
      refuse('503 Service Unavailable');
    }
  });
});

// Account changed or logged out: the page must ask again who it is
sessionsOf.close = ({ userId, sessionID }) => {
  for (const viewer of wss.clients) {
    if (viewer.userId === userId || viewer.sessionID === sessionID) viewer.close(4001, 'Log in again');
  }
};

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
  viewer.send(JSON.stringify(alarmMessage()));
  viewer.send(JSON.stringify(armMessage()));
  if (cameraMessage()) viewer.send(JSON.stringify(cameraMessage()));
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
  password: process.env.MQTT_PASSWORD,
  protocolVersion: 5                              // lets old commands expire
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
  // Answer to an arm command
  if (topic === 'servosphere/arm/ack') {
    if (!packet.retain) onAnswer(message);
    return;
  }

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

// ---------- Arm commands ----------
// A command that can't be delivered in 5 s is thrown away, so the arm never moves late
link.publish = async (topic, data) => {
  if (!client.connected) throw new Refused(503, 'The server has no connection to the broker');
  await client.publishAsync(topic, JSON.stringify({ ...data, ts: Date.now() }),
    { qos: 1, properties: { messageExpiryInterval: 5 } });
};
link.armOnline = () => statusMessage().nodes.motors === 'online';
link.broadcast = broadcast;
pictures.broadcast = broadcast;
onChange.run = () => broadcast({ type: 'settings' });

// ---------- New alerts: mails and tickets ----------
const failed = (what) => (err) => console.error(`Could not ${what}:`, err.message);
onAlert.run = (alerts, started) => {
  mailAlerts(alerts).catch(failed('mail alerts'));
  if (started.length) countAlerts(started).catch(failed('count alerts'));
};
around.broadcast = broadcast;
around.readings = () => Object.assign({}, ...[...lastReadings.values()].filter(({ ts }) => Date.now() - ts < FRESH_MS).map(({ values }) => values));

// ---------- Every second: alarms and arm control ----------
// What is wrong right now? Things we know nothing about are left out.
function findProblems() {
  const found = {};
  for (const { ts, values } of lastReadings.values()) {
    if (Date.now() - ts > FRESH_MS) continue;
    for (const [name, value] of Object.entries(values)) {
      if (name === 'motor') found.motor = value === 'fault' ? { level: 'alarm' } : {};
      else found[name] = limitHit(name, value);
    }
  }
  const LEVELS = { online: {}, warning: { level: 'warning' }, offline: { level: 'alarm' } };
  for (const [node, state] of Object.entries(statusMessage().nodes)) {
    if (LEVELS[state]) found[node] = LEVELS[state];
  }
  return found;
}

const everySecond = setInterval(() => {
  checkAlarms(findProblems());
  flushAlarms(broadcast);
  checkControl((id) => [...wss.clients].some((viewer) => viewer.userId === id && viewer.mayMove));
  countUptime(statusMessage().nodes);
}, 1000);
const everyMinute = setInterval(saveUptime, 60_000);

details.get = () => ({
  broker: client.connected,
  viewers: wss.clients.size,
  uptime: Math.round(process.uptime()),
  memory: Math.round(process.memoryUsage().rss / 1e6)
});

// ---------- Start and stop ----------
server.listen(PORT, '127.0.0.1', () => console.log('Web server on port', PORT));

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  clearInterval(everySecond);
  clearInterval(everyMinute);
  for (const viewer of wss.clients) viewer.terminate();
  closeWatchers();
  server.close();
  await client.endAsync();
  await saveUptime();
  await closeDb();
  console.log('Stopped');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
