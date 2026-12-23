// Live data for every page: connection, newest values, pulses and alarms.
// Pages listen to the "live" event and redraw themselves.
const live = {
  connected: false,
  tried: false,                                  // the first connection attempt has ended
  nodes: { gateway: 'unknown', sensor: 'unknown', motors: 'unknown' },
  pulses: {},                                    // node -> time of its last pulse
  values: {},                                    // sensor -> { value, at }
  motor: null,                                   // { value, at }
  lastReading: null,
  history: null                                  // 15-minute averages of the last 24 h
};

const OLD_MS = 10_000;                           // no reading for 10 s = no data
const LATE_MS = 5_000;                           // no pulse for 5 s = late
const BUCKET_MS = 15 * 60_000;                   // one history point = 15 minutes

const fresh = (item) => (item && Date.now() - item.at < OLD_MS ? item.value : null);
const current = (name) => fresh(live.values[name]);
const motorState = () => fresh(live.motor);
const isLate = (node) => !live.pulses[node] || Date.now() - live.pulses[node] >= LATE_MS;

const capital = (text) => text[0].toUpperCase() + text.slice(1);

// 4000 -> "4 s ago"
function ageText(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 1) return 'just now';
  if (seconds < 60) return seconds + ' s ago';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' h ago';
  const days = Math.floor(seconds / 86400);
  return days + (days === 1 ? ' day ago' : ' days ago');
}
const pulseText = (node) => (live.pulses[node] ? ageText(Date.now() - live.pulses[node]) : 'None yet');

// ---------- Alarms ----------
// The list is kept in this browser. One entry: { key, side, level, value, limit, start, end }
const CLEAR_MS = 10_000;                         // must be fine for 10 s before an alarm clears
const MAX_ALARMS = 200;
const okSince = {};                              // key -> since when it is fine again
let activeKeys = new Set();                      // alarms that are true right now

// What is wrong right now? Things we know nothing about are left out.
function checkNow() {
  const found = {};
  for (const name in SENSORS) {
    const value = current(name);
    if (value !== null) found[name] = { ...limitHit(name, value), value };
  }
  for (const node in live.nodes) {
    const state = live.nodes[node];
    if (state === 'unknown') continue;
    found[node] = { online: {}, warning: { level: 'warning' }, offline: { level: 'alarm' } }[state];
  }
  if (motorState()) found.motor = motorState() === 'fault' ? { level: 'alarm' } : {};
  return found;
}

function updateAlarms() {
  const log = store.get('alarms', []);
  const now = Date.now();
  let changed = false;
  activeKeys = new Set();

  for (const [key, { level, side = null, limit = null, value = null }] of Object.entries(checkNow())) {
    let open = log.find((entry) => entry.key === key && !entry.end);

    // Too high became too low: that is a new alarm
    if (open && level && open.side !== side) { open.end = now; open = null; changed = true; }

    if (level) {
      delete okSince[key];
      activeKeys.add(key);
      if (!open) {
        const entry = { key, side, level, value, limit, start: now, end: null };
        log.unshift(entry);
        notify(level, `<b>${capital(level)}:</b> ${alarmTitle(entry)}`);
        changed = true;
      } else {
        const worse = side === 'high' ? value > open.value : side === 'low' && value < open.value;
        if (worse) { open.value = value; changed = true; }
        if (level === 'alarm' && open.level === 'warning') {
          Object.assign(open, { level, limit });
          forgetAck(open);                       // it got worse, so it needs a new look
          notify(level, `<b>Alarm:</b> ${alarmTitle(open)}`);
          changed = true;
        }
      }
    } else if (open) {
      okSince[key] ??= now;
      if (now - okSince[key] >= CLEAR_MS) { open.end = okSince[key]; delete okSince[key]; changed = true; }
      else activeKeys.add(key);
    }
  }
  if (changed) store.set('alarms', log.slice(0, MAX_ALARMS));
}

// Times in the last 24 h when the 15-minute average was outside a limit
function historyAlarms() {
  const list = [];
  for (const name in SENSORS) {
    let open = null;
    for (const row of live.history ?? []) {
      const value = row[name]?.[0];
      const hit = value === undefined ? null : limitHit(name, value);
      if (!hit) { open = null; continue; }
      if (open && (open.end !== row.t || open.side !== hit.side)) open = null;   // gap or other side
      if (!open) {
        open = { key: name, ...hit, value, start: row.t, average: true };
        list.push(open);
      }
      open.end = row.t + BUCKET_MS;
      if (hit.level === 'alarm') Object.assign(open, { level: 'alarm', limit: hit.limit });
      open.value = hit.side === 'high' ? Math.max(open.value, value) : Math.min(open.value, value);
    }
  }
  return list;
}

// Live alarms + alarms from the history (not twice), newest first
function allAlarms() {
  const seen = store.get('alarms', []);
  const acks = store.get('acks', []);
  const overlaps = (a, b) => a.key === b.key && a.start < (b.end ?? Infinity) && b.start < (a.end ?? Infinity);
  const older = historyAlarms().filter((entry) => !seen.some((other) => overlaps(entry, other)));

  return [...seen, ...older].sort((a, b) => b.start - a.start).map((entry) => ({
    ...entry,
    id: entry.key + '-' + entry.start,
    condition: entry.end && entry.end <= Date.now() ? 'cleared' : activeKeys.has(entry.key) ? 'active' : 'not confirmed',
    acked: acks.some((ack) => isAckOf(ack, entry))
  }));
}

// Acknowledge = "I have seen it". It does not fix the cause.
const isAckOf = (ack, entry) => ack.key === entry.key && ack.t >= entry.start && ack.t <= (entry.end ?? Infinity);
function acknowledge(entries) {
  const added = entries.map((entry) => ({ key: entry.key, t: entry.end ?? Date.now() }));
  store.set('acks', [...added, ...store.get('acks', [])].slice(0, 500));
  document.dispatchEvent(new Event('live'));
}
function forgetAck(entry) {
  store.set('acks', store.get('acks', []).filter((ack) => !isAckOf(ack, entry)));
}

// ---------- Alarm texts ----------
function alarmTitle({ key, side, level }) {
  if (SENSORS[key]) return `${SENSORS[key].label} too ${side}`;
  if (key === 'motor') return 'Motor fault';
  return NODES[key] + (level === 'alarm' ? ' is offline' : ' reports a problem');
}
const alarmPart = (key) => SENSORS[key]?.part ?? (key === 'motor' ? '6 × MG996R' : 'ESP32');
function alarmHelp({ key, side }) {
  if (SENSORS[key]) return SENSORS[key][side];
  if (key === 'motor') return 'Switch the arm off, look for a blocked joint or a loose wire, then start it again.';
  if (key === 'gateway') return 'Check its power and the Wi-Fi. Without the gateway no device can send data.';
  return 'Check its power and the CAN wires to the gateway.';
}

// ---------- State of the whole system ----------
function systemState() {
  const active = allAlarms().filter((entry) => entry.condition === 'active');
  const alarms = active.filter((entry) => entry.level === 'alarm').length;
  const warnings = active.length - alarms;
  const hasData = Object.keys(SENSORS).some((name) => current(name) !== null);

  if (!live.connected) {
    return { text: live.tried ? 'No connection' : 'Connecting', style: 'none', alarms: 0, warnings: 0 };
  }
  if (alarms) return { text: 'Alarm', style: 'alarm', alarms, warnings };
  if (warnings) return { text: 'Warning', style: 'warning', alarms, warnings };
  return { text: hasData ? 'Normal' : 'No data', style: hasData ? 'ok' : 'none', alarms, warnings };
}

function showStatusBar() {
  const state = systemState();
  const count = state.alarms + state.warnings;
  byId('state-text').textContent = state.text;
  byId('state-icon').className = 'state-icon ' + state.style;
  byId('alarm-text').textContent = !live.connected ? 'Unknown' : count ? count + ' active' : 'None';
  byId('alarm-icon').className = 'state-icon ' + (count ? state.style : '');
  byId('status-bar').classList.toggle('alarm', state.style === 'alarm');
  const motor = motorState();
  byId('arm-text').textContent = motor ? capital(motor) : 'No data';
  byId('arm-icon').className = 'state-icon ' + ({ running: 'ok', fault: 'alarm' }[motor] ?? '');
}

function refresh() {
  if (live.connected) updateAlarms();
  else activeKeys = new Set();
  showStatusBar();
  document.dispatchEvent(new Event('live'));
}

// ---------- Connection ----------
function connectLive() {
  const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const socket = new WebSocket(scheme + location.host + '/ws');

  socket.onopen = () => {
    live.connected = true;
    live.tried = true;
    loadHistory();
    refresh();
  };

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'status') Object.assign(live.nodes, message.nodes);
    if (message.type === 'pulse') live.pulses[message.node] = Date.now() - message.age;
    if (message.type === 'reading') {
      const at = live.lastReading = Date.now();
      const { motor, ...values } = message.values;
      for (const name in values) live.values[name] = { value: values[name], at };
      if (motor) live.motor = { value: motor, at };
    }
    refresh();
  };

  // Connection lost: show it, then try again
  socket.onclose = () => {
    live.connected = false;
    live.tried = true;
    for (const node in live.nodes) live.nodes[node] = 'unknown';
    refresh();
    setTimeout(connectLive, 3000);
  };
}

// Pages with <body data-history> also get the last 24 hours
async function loadHistory() {
  if (!('history' in document.body.dataset)) return;
  try {
    const response = await fetch('/api/history');
    if (!response.ok) throw new Error('HTTP ' + response.status);
    live.history = await response.json();
    refresh();
  } catch (err) {
    console.error('Could not load history:', err);
  }
}

// Keep the "x s ago" texts counting, and load new history every minute
setInterval(refresh, 1000);
setInterval(() => { if (live.connected) loadHistory(); }, 60_000);

// Start when the page is ready (not when opened as a plain file)
document.addEventListener('DOMContentLoaded', () => {
  if (location.host) connectLive();
  else live.tried = true;
  refresh();
});
