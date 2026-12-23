// Checks MQTT messages before they are used

// Allowed numbers per topic: [min, max]
const LIMITS = {
  'servosphere/sensors/env': { temp: [-40, 80], hum: [0, 100], gas: [0, 100], air: [0, 100] },
  'servosphere/sensors/power': { volt: [0, 26], curr: [0, 20] }
};
const MOTOR_STATES = ['running', 'stopped', 'fault'];
const NODES = ['gateway', 'sensor', 'motors'];
const NODE_STATES = ['online', 'warning', 'offline'];

function parseObject(message) {
  try {
    const data = JSON.parse(message.toString());
    return data !== null && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

// Returns the good values, or null if there are none.
// One broken sensor doesn't lose the others.
export function parseReading(topic, message) {
  const limits = LIMITS[topic];
  const data = limits && parseObject(message);
  if (!data) return null;

  const reading = {};
  for (const [name, [min, max]] of Object.entries(limits)) {
    const value = data[name];
    if (typeof value === 'number' && value >= min && value <= max) reading[name] = value;
  }
  if (topic.endsWith('/power') && MOTOR_STATES.includes(data.motor)) reading.motor = data.motor;
  return Object.keys(reading).length > 0 ? reading : null;
}

// Returns { node, state } for servosphere/status/<node>, or null
export function parseStatus(topic, message) {
  const [, kind, node, extra] = topic.split('/');
  if (kind !== 'status' || extra !== undefined || !NODES.includes(node)) return null;
  const state = parseObject(message)?.state;
  return NODE_STATES.includes(state) ? { node, state } : null;
}

// Returns the node name for servosphere/status/<node>/pulse, or null
export function parsePulse(topic) {
  const [, kind, node, extra, more] = topic.split('/');
  const isPulse = kind === 'status' && extra === 'pulse' && more === undefined;
  return isPulse && NODES.includes(node) ? node : null;
}
