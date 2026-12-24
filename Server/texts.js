// Words for alerts, used in mails, tickets and exports
import { settings } from './settings.js';

const TIME_ZONE = process.env.TIME_ZONE || 'Africa/Cairo';

export const partName = (key) => settings.sensors[key]?.label ?? settings.nodes[key]?.label ?? 'Motors';

export function alertTitle({ key, side, level }) {
  if (settings.sensors[key]) return `${partName(key)} too ${side}`;
  if (key === 'motor') return 'Motor fault';
  return partName(key) + (level === 'alarm' ? ' is offline' : ' reports a problem');
}

// "82 % (limit 70)", empty for devices
export function alertValue({ key, value, limit }) {
  const sensor = settings.sensors[key];
  return sensor && limit !== null ? `${Number(value).toFixed(sensor.decimals)} ${sensor.unit} (limit ${limit})` : '';
}

export function alertHelp({ key, side }) {
  return settings.sensors[key]?.[side] ?? settings.nodes[key]?.help ?? settings.motor.help;
}

export const timeText = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: TIME_ZONE });
