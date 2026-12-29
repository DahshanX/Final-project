// Which alerts belong together, and who gets them
import { db } from './db.js';
import { ROLES } from './permissions.js';

export const AREAS = {
  air: { name: 'Gas and air', keys: ['gas', 'air'], types: ['safety'] },
  climate: { name: 'Temperature and humidity', keys: ['temp', 'hum'], types: ['safety', 'technician'] },
  power: { name: 'Power and motors', keys: ['volt', 'curr', 'motor'], types: ['engineer', 'technician'] },
  devices: { name: 'Devices and network', keys: ['gateway', 'sensor', 'motors'], types: ['technician'] }
};
export const KEYS = Object.values(AREAS).flatMap(({ keys }) => keys);
export const TYPES = Object.keys(ROLES).filter((role) => role !== 'admin');      // the admin always gets everything
export const areaOf = (key) => Object.keys(AREAS).find((area) => AREAS[area].keys.includes(key));

// ---------- Changed by the admin, saved in the "options" table ----------
export let rules = {                              // when a ticket opens itself, and for which types
  count: 3, minutes: 10,
  types: Object.fromEntries(Object.entries(AREAS).map(([area, { types }]) => [area, types]))
};
export let everyone = ['gas'];                    // red alarms that go to every account

export async function loadOptions() {
  const { rows } = await db.query("SELECT key, value FROM options WHERE key IN ('tickets', 'everyone')");
  for (const { key, value } of rows) {
    if (key === 'tickets') rules = { ...rules, ...value };
    else everyone = value;
  }
}
const save = (key, value) =>
  db.query('INSERT INTO options (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [key, JSON.stringify(value)]);
export async function saveRules(value) { await save('tickets', value); rules = value; }
export async function saveEveryone(value) { await save('everyone', value); everyone = value; }

// ---------- Who gets what ----------
// Known keys, always in the same order
export const tidyKeys = (list) => KEYS.filter((key) => list.includes(key));
export const isKeyList = (list) => Array.isArray(list) && list.every((key) => KEYS.includes(key));

// The same connections as for the tickets. Operators move the arm, so they get power and motors.
export const alertsOfType = (type) => KEYS.filter((key) =>
  rules.types[areaOf(key)].includes(type) || (type === 'operator' && areaOf(key) === 'power'));

export const alertsOf = (user) => (user.role === 'admin' ? KEYS : user.alerts ?? alertsOfType(user.role));
export const getsAlert = (user, { key, level }) =>
  alertsOf(user).includes(key) || (level === 'alarm' && everyone.includes(key));
