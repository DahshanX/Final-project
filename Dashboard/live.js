// Account, live data and arm control for every page.
// Pages listen to two events:
//   "settings" - names and limits are loaded, or were changed
//   "live"     - something new arrived (also once a second)
const live = {
  connected: false,
  tried: false,                                  // the first connection attempt has ended
  nodes: { gateway: 'unknown', sensor: 'unknown', motors: 'unknown' },
  pulses: {},                                    // node -> time of its last pulse
  values: {},                                    // sensor -> { value, at }
  motor: null,                                   // { value, at }
  lastReading: null,
  camera: null,                                  // time of the last picture
  history: null,                                 // 15-minute averages of the last 24 h
  alarms: [],                                    // newest first
  arm: { control: null, stopped: false, last: null }
};
let me = null;                                   // the logged-in account

const OLD_MS = 10_000;                           // no reading for 10 s = no data
const LATE_MS = 5_000;                           // no pulse for 5 s = late
const BUCKET_MS = 15 * 60_000;                   // one history point = 15 minutes

const can = (permission) => me?.permissions.includes(permission) ?? false;
const fresh = (item) => (item && Date.now() - item.at < OLD_MS ? item.value : null);
const current = (name) => fresh(live.values[name]);
const motorState = () => fresh(live.motor);
const cameraOnline = () => live.connected && live.camera !== null && Date.now() - live.camera < OLD_MS;
const armOnline = () => live.connected && live.nodes.motors === 'online';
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

// ---------- Talk to the server ----------
async function api(method, path, body) {
  let response;
  try {
    response = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body)
    });
  } catch {
    throw new Error('Can\'t reach the server. Try again.');
  }
  if (response.status === 401) {
    location.href = 'login.html?next=' + encodeURIComponent(document.body.dataset.page);
    return new Promise(() => {});                // the page is leaving
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'The server said no (' + response.status + ')');
  return data;
}

// Download a file. Unlike a link, a mistake shows a message and not an empty page.
async function saveFile(path, name) {
  let response;
  try {
    response = await fetch('/api' + path);
  } catch {
    throw new Error('Can\'t reach the server. Try again.');
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error ?? 'The server said no (' + response.status + ')');
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await response.blob());
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// Run something and show the error at the bottom if it fails
async function attempt(action) {
  try {
    return await action();
  } catch (err) {
    notify('warning', esc(err.message));
  }
}

// ---------- Alarms ----------
const activeAlarms = () => live.alarms.filter((alarm) => alarm.condition === 'active');

function alarmTitle({ key, side, level }) {
  if (SENSORS[key]) return `${sensorName(key)} too ${side}`;
  if (key === 'motor') return 'Motor fault';
  return nodeName(key) + (level === 'alarm' ? ' is offline' : ' reports a problem');
}
const alarmPart = (key) => SENSORS[key]?.part ?? (key === 'motor' ? '6 × MG996R' : 'ESP32');
const alarmHelp = ({ key, side }) => esc(SENSORS[key]?.[side] ?? (key === 'motor' ? MOTOR.help : NODES[key].help));

const acknowledge = (alarms) => attempt(() => api('POST', '/alarms/ack', { ids: alarms.map((alarm) => alarm.id) }));

function showAlarm(alarm) {
  const value = alarm.limit === null ? '' : `<b>${withUnit(alarm.key, alarm.value)}</b>, limit ${alarm.limit}. `;
  popup({
    id: alarm.id, level: alarm.level, title: (alarm.level === 'alarm' ? 'Red alarm: ' : 'Yellow warning: ') + alarmTitle(alarm),
    text: value + alarmHelp(alarm),
    buttons: (can('alarms.ack') ? `<button class="pick" data-seen="${alarm.id}">I've seen it</button>` : '') + '<a class="pick" href="alarms.html">Open alarms</a>'
  });
}
document.addEventListener('click', (event) => {
  const { seen } = event.target.dataset;
  if (seen) acknowledge(live.alarms.filter((alarm) => alarm.id === seen));
});

// Tell about alarms that are new since the last list. The first list tells the 3 worst ones.
let known = null;
function useAlarms(alarms) {
  live.alarms = alarms;
  const open = activeAlarms();
  const isNew = open.filter((alarm) => !alarm.ackedBy && known?.get(alarm.id) !== alarm.level);
  const mine = isNew.filter((alarm) => me.alerts.includes(alarm.key) || (alarm.level === 'alarm' && me.everyone.includes(alarm.key)));
  if (me.popup) for (const alarm of mine.sort((a, b) => (a.level === 'alarm') - (b.level === 'alarm')).slice(-3)) showAlarm(alarm);
  for (const alarm of alarms) if (alarm.ackedBy) document.querySelector(`[data-popup="${alarm.id}"]`)?.remove();
  known = new Map(alarms.map((alarm) => [alarm.id, alarm.level]));
}

// A new repair ticket: a pop-up for the people it was sent to
function useTicket(added) {
  if (added && me.popup && (me.role === 'admin' || added.types.includes(me.role))) {
    popup({ id: 'ticket' + added.id, level: 'info', title: 'New repair ticket', text: esc(added.problem), buttons: '<a class="pick" href="tickets.html">Open tickets</a>' });
  }
  document.dispatchEvent(new Event('tickets'));
}

// ---------- State of the whole system ----------
function systemState() {
  if (!live.connected) {
    return { text: live.tried ? 'No connection' : 'Connecting', style: 'none', alarms: 0, warnings: 0 };
  }
  const active = activeAlarms();
  const alarms = active.filter((alarm) => alarm.level === 'alarm').length;
  const warnings = active.length - alarms;
  const hasData = Object.keys(SENSORS).some((name) => current(name) !== null);
  if (live.arm.stopped) return { text: 'Stopped', style: 'alarm', alarms, warnings };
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
  byId('alarm-icon').className = 'state-icon ' + (state.alarms ? 'alarm' : state.warnings ? 'warning' : '');
  byId('status-bar').classList.toggle('alarm', state.style === 'alarm');
  const motor = motorState();
  byId('arm-text').textContent = motor ? capital(motor) : 'No data';
  byId('arm-icon').className = 'state-icon ' + ({ running: 'ok', fault: 'alarm' }[motor] ?? '');
  showStop();
}

// ---------- Arm control ----------
const RESULTS = {
  done: ['ok', 'The arm did it.'],
  refused: ['warning', 'The arm refused.'],
  'no answer': ['alarm', '<b>The arm did not answer.</b> Use the power switch if you need to stop it.']
};
async function armCommand(path, body) {
  const answer = await attempt(() => api('POST', '/arm/' + path, body));
  if (answer?.result) notify(...RESULTS[answer.result]);
}

// The button is STOP, or "Release" after a STOP
function showStop() {
  const { stopped } = live.arm;
  const button = byId('stop');
  button.textContent = stopped ? 'Release' : 'STOP';
  button.classList.toggle('release', stopped);
  button.disabled = !armOnline() || !(stopped ? can('arm.release') : can('arm.stop') || can('arm.move'));
  byId('stop-info').textContent = stopped ? 'STOP is on' : armOnline() ? '' : 'Arm offline';
}
byId('stop').onclick = () => {
  if (!live.arm.stopped) return armCommand('stop');
  openForm({ title: 'Release STOP?', text: 'The arm can move again. Make sure nobody is near it.', button: 'Release STOP',
    save: async () => { await armCommand('release'); } });
};

// ---------- Your account ----------
function showAccount() {
  byId('user-name').textContent = me.username;
  byId('user-type').firstChild.textContent = me.type;
  byId('menu-user').textContent = `${me.username} (${me.type})`;
  for (const item of document.querySelectorAll('[data-only]')) item.hidden = !can(item.dataset.only);
}
byId('change-password').onclick = () => {
  byId('menu').close();
  openForm({
    title: 'Change password', text: 'Your other devices are logged out.',
    fields: [
      { name: 'current', label: 'Current password', type: 'password' },
      { name: 'next', label: 'New password', type: 'password', hint: 'At least 10 characters' }
    ],
    save: async (values) => { await api('POST', '/password', values); location.reload(); }
  });
};
byId('alert-mails').onclick = () => attempt(async () => {
  byId('menu').close();
  const now = await api('GET', '/mail');
  if (!now.allowed || !now.ready) {
    openForm({ title: 'Alert emails', text: now.allowed ? 'The mail account of the site is not set up yet.' : 'The admin switched emails off for your account.' });
    return;
  }
  openForm({
    title: 'Alert emails', text: `You get alerts about: <b>${now.about.map(esc).join(', ') || 'nothing yet'}</b>.${
      now.everyone.length ? ` Red alarms for everyone: <b>${now.everyone.map(esc).join(', ')}</b>.` : ''} ${
      me.role === 'admin' ? '' : 'The admin chooses these.'}`,
    fields: [
      { name: 'email', label: 'Send to', type: 'email', value: now.email ?? '', hint: 'A new address gets a code first. Leave empty to remove it.' },
      { name: 'level', label: 'Send me', type: 'select', value: now.level, options: { warning: 'Yellow warnings and red alarms', alarm: 'Only red alarms', off: 'Nothing' } }
    ],
    save: async (values) => {
      const { saved } = await api('PUT', '/mail', values);
      if (saved) { notify('ok', 'Saved.'); return; }
      openForm({
        title: 'Type the code', text: `We sent a 6-digit code to <b>${esc(values.email)}</b>. Look in the spam folder too.`, button: 'Confirm',
        fields: [{ name: 'code', label: 'Code' }],
        save: async (code) => { await api('POST', '/mail/confirm', code); notify('ok', 'Done. Alerts will be sent to you.'); }
      });
      return 'keep open';
    }
  });
});
byId('log-out').onclick = () => attempt(async () => {
  await api('POST', '/logout');
  location.href = 'login.html';
});

// ---------- Connection ----------
function refresh() {
  showStatusBar();
  if (me) document.dispatchEvent(new Event('live'));
}

async function loadSettings() {
  useSettings(await api('GET', '/settings'));
  document.dispatchEvent(new Event('settings'));
}

// Who am I, then names and limits, then live data. Tries again when the server is away.
async function start() {
  try {
    me = await api('GET', '/me');
    if (me.mustChange) { location.href = 'login.html'; return; }
    showAccount();
    await loadSettings();
    connectLive();
  } catch (err) {
    console.error(err);
    live.tried = true;
    setTimeout(start, 3000);
  }
  document.body.classList.remove('waiting');
  refresh();
}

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
    if (message.type === 'alarms') useAlarms(message.alarms);
    if (message.type === 'arm') live.arm = message;
    if (message.type === 'camera') live.camera = Date.now() - message.age;
    if (message.type === 'tickets') useTicket(message.added);
    if (message.type === 'settings') attempt(async () => { me = await api('GET', '/me'); await loadSettings(); });
    if (message.type === 'reading') {
      const at = live.lastReading = Date.now();
      const { motor, ...values } = message.values;
      for (const name in values) live.values[name] = { value: values[name], at };
      if (motor) live.motor = { value: motor, at };
    }
    refresh();
  };

  // Connection lost, or the account was changed: start again
  socket.onclose = (event) => {
    if (event.code === 4001) { setTimeout(() => location.reload(), 500); return; }
    live.connected = false;
    live.tried = true;
    for (const node in live.nodes) live.nodes[node] = 'unknown';
    refresh();
    setTimeout(start, 3000);
  };
}

// Pages with <body data-history> also get the last 24 hours
async function loadHistory() {
  if (!('history' in document.body.dataset)) return;
  try {
    live.history = await api('GET', '/history');
    refresh();
  } catch (err) {
    console.error('Could not load history:', err);
  }
}

// Keep the "x s ago" texts counting, and load new history every minute
setInterval(refresh, 1000);
setInterval(() => { if (live.connected) loadHistory(); }, 60_000);

// Start when the page is ready. The page stays hidden until we know who you are.
document.body.classList.add('waiting');
document.addEventListener('DOMContentLoaded', start);
