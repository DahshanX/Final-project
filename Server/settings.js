// Limits, names and texts that can be changed on the site
import express from 'express';
import { check, need } from './auth.js';
import { db, log } from './db.js';
import { Refused } from './errors.js';

// min/max: gauge range | span: smallest chart height, so noise doesn't look like a spike
// warn/alarm: [low, high] limits (null = no limit) | possible: what the sensor can measure
const DEFAULTS = {
  sensors: {
    temp: { label: 'Air temperature', part: 'DHT22', node: 'sensor', unit: '°C',
            min: 0, max: 50, decimals: 1, span: 10, warn: [0, 35], alarm: [0, 42], possible: [-40, 80],
            high: 'Check the airflow and look for a hot part on the board.',
            low: 'The room is freezing. Warm it up before moving the arm.' },
    hum:  { label: 'Humidity', part: 'DHT22', node: 'sensor', unit: '%',
            min: 0, max: 100, decimals: 0, span: 20, warn: [30, 60], alarm: [20, 80], possible: [0, 100],
            high: 'Moist air can cause rust and short circuits. Air out or dry the room.',
            low: 'Dry air builds up static, which can damage electronics. Ground yourself before touching the boards.' },
    volt: { label: 'Servo voltage', part: 'INA219', node: 'motors', unit: 'V',
            min: 4, max: 8, decimals: 2, span: 1, warn: [5.5, 6.6], alarm: [4.8, 7.2], possible: [0, 26],
            high: 'The servos can burn. Turn the 6 V supply down.',
            low: 'The 6 V supply may be overloaded. Check it and its wires.' },
    curr: { label: 'Motor current', part: '6 × INA219', node: 'motors', unit: 'A',
            min: 0, max: 15, decimals: 2, span: 2, warn: [null, 6], alarm: [null, 10], possible: [0, 20],
            high: 'A joint may be blocked or carrying too much. Free the arm and check the load.',
            low: 'The motors use less than expected. Check their wires.' },
    gas:  { label: 'Gas', part: 'MQ5', node: 'sensor', unit: '%',
            min: 0, max: 100, decimals: 0, span: 20, warn: [null, 40], alarm: [null, 70], possible: [0, 100],
            high: 'There may be flammable gas. Open the windows, avoid sparks and find the source.',
            low: 'The reading is lower than expected. Check the sensor.' },
    air:  { label: 'Air quality', part: 'MQ135', node: 'sensor', unit: '%',
            min: 0, max: 100, decimals: 0, span: 20, warn: [null, 40], alarm: [null, 70], possible: [0, 100],
            high: 'The air is bad (smoke, solder fumes or solvents). Air out the room.',
            low: 'The reading is lower than expected. Check the sensor.' }
  },
  nodes: {
    gateway: { label: 'Gateway', help: 'Check its power and the Wi-Fi. Without the gateway no device can send data.' },
    sensor: { label: 'Sensor node', help: 'Check its power and the CAN wires to the gateway.' },
    motors: { label: 'Motors node', help: 'Check its power and the CAN wires to the gateway.' }
  },
  joints: { 1: 'Base', 2: 'Shoulder', 3: 'Elbow', 4: 'Wrist pitch', 5: 'Wrist roll', 6: 'Gripper' },
  motor: { warn: 1.5, alarm: 2.2,
           help: 'Switch the arm off, look for a blocked joint or a loose wire, then start it again.' }
};
const LIMIT_FIELDS = ['warn', 'alarm', 'min', 'max'];

// ---------- Defaults + changes ----------
let changes = {};                                 // "sensors.temp" -> { label: ... }
export let settings = DEFAULTS;

function build() {
  const next = structuredClone(DEFAULTS);
  for (const [key, value] of Object.entries(changes)) {
    const [group, name] = key.split('.');
    const target = name ? next[group]?.[name] : next[group];
    if (target) Object.assign(target, value);
  }
  settings = next;
}

export async function loadSettings() {
  const { rows } = await db.query('SELECT key, value FROM settings');
  changes = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  build();
}

export const onChange = { run: () => {} };        // set by index.js: tell the open pages

async function save(user, key, value, action, detail) {
  const merged = { ...changes[key], ...value };
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [key, merged]);
  changes[key] = merged;
  build();
  onChange.run();
  await log(user, action, detail);
}

// ---------- Checks ----------
function readNumber(value, [low, high], name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Refused(400, `${name} must be a number`);
  if (value < low || value > high) throw new Refused(400, `${name} must be from ${low} to ${high}`);
  return value;
}

function readLimits(body, possible) {
  const number = (value, name) => readNumber(value, possible, name);
  const [warnLow, warnHigh] = Array.isArray(body.warn) ? body.warn : [];
  const [alarmLow, alarmHigh] = Array.isArray(body.alarm) ? body.alarm : [];
  const optional = (value, name) => (value === null ? null : number(value, name));
  const out = {
    warn: [optional(warnLow, 'Low warning'), number(warnHigh, 'High warning')],
    alarm: [optional(alarmLow, 'Low alarm'), number(alarmHigh, 'High alarm')],
    min: number(body.min, 'Gauge start'),
    max: number(body.max, 'Gauge end')
  };
  if (out.warn[1] > out.alarm[1]) throw new Refused(400, 'The high warning must come before the high alarm');
  if (out.alarm[0] !== null && (out.warn[0] === null || out.warn[0] < out.alarm[0])) {
    throw new Refused(400, 'The low warning must come before the low alarm');
  }
  if (out.warn[0] !== null && out.warn[0] >= out.warn[1]) throw new Refused(400, 'The low warning must be under the high warning');
  if (out.min >= out.max) throw new Refused(400, 'The gauge must start lower than it ends');
  return out;
}

function readText(value, max, name) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text || text.length > max) throw new Refused(400, `${name}: use 1 to ${max} characters`);
  return text;
}

const own = (group, name) => {
  if (!Object.hasOwn(DEFAULTS[group], name)) throw new Refused(404, 'Unknown name');
  return settings[group][name];
};

// ---------- Routes ----------
export const settingsRoutes = express.Router();

settingsRoutes.get('/', (req, res) => res.json(settings));

settingsRoutes.put('/limits/:sensor', async (req, res) => {
  const name = req.params.sensor;
  check(req.user, 'limits.edit', ...(name === 'gas' || name === 'air' ? ['limits.air'] : []));
  const { possible, label, warn, alarm } = own('sensors', name);
  const next = readLimits(req.body ?? {}, possible);
  await save(req.user, 'sensors.' + name, next, 'changed limits', { sensor: label, from: { warn, alarm }, to: { warn: next.warn, alarm: next.alarm } });
  res.json(settings);
});

settingsRoutes.put('/motor', need('limits.edit'), async (req, res) => {
  const warn = readNumber(req.body?.warn, [0.1, 3], 'Warning');
  const alarm = readNumber(req.body?.alarm, [0.1, 3], 'Alarm');
  if (warn > alarm) throw new Refused(400, 'The warning must come before the alarm');
  await save(req.user, 'motor', { warn, alarm }, 'changed limits', { sensor: 'Each motor', to: { warn, alarm } });
  res.json(settings);
});

settingsRoutes.put('/texts/:group{/:name}', need('names.edit'), async (req, res) => {
  const { group, name } = req.params;
  const body = req.body ?? {};
  let key = group, value;
  if (group === 'sensors') {
    own(group, name);
    key = 'sensors.' + name;
    value = { label: readText(body.label, 30, 'Name'), high: readText(body.high, 300, 'Help when too high'), low: readText(body.low, 300, 'Help when too low') };
  } else if (group === 'nodes') {
    own(group, name);
    key = 'nodes.' + name;
    value = { label: readText(body.label, 30, 'Name'), help: readText(body.help, 300, 'Help') };
  } else if (group === 'joints') {
    value = Object.fromEntries(Object.keys(DEFAULTS.joints).map((n) => [n, readText(body[n], 30, 'Joint ' + n)]));
  } else if (group === 'motor') {
    value = { help: readText(body.help, 300, 'Help') };
  } else {
    throw new Refused(404, 'Unknown name');
  }
  await save(req.user, key, value, 'changed names or texts', { what: key });
  res.json(settings);
});

// Back to the defaults: either the limits or the texts, not both
settingsRoutes.post('/reset/:what', async (req, res) => {
  const { what } = req.params;
  if (what !== 'limits' && what !== 'texts') throw new Refused(404, 'Unknown name');
  check(req.user, what === 'limits' ? 'limits.edit' : 'names.edit');
  const kept = {};
  for (const [key, value] of Object.entries(changes)) {
    const fields = Object.entries(value).filter(([field]) => LIMIT_FIELDS.includes(field) !== (what === 'limits'));
    if (fields.length) kept[key] = Object.fromEntries(fields);
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM settings');
    for (const [key, value] of Object.entries(kept)) {
      await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [key, value]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  changes = kept;
  build();
  onChange.run();
  await log(req.user, 'reset to defaults', { what });
  res.json(settings);
});
