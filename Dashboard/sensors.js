// Limits, names and texts. The server sends them, so everyone sees the same.
let SENSORS = {};                                // temp, hum, volt, curr, gas, air
let NODES = {};                                  // gateway, sensor, motors
let JOINTS = {};                                 // 1 to 6
let MOTOR = {};                                  // limits of one motor

function useSettings(settings) {
  SENSORS = settings.sensors;
  NODES = settings.nodes;
  JOINTS = settings.joints;
  MOTOR = settings.motor;
}

// Names and notes are typed by people, so make them safe to put in the page
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const nodeName = (key) => esc(NODES[key].label);
const sensorName = (key) => esc(SENSORS[key].label);

// 27.04 -> "27.0"
const fixed = (name, value) => Number(value).toFixed(SENSORS[name].decimals);
const withUnit = (name, value) => fixed(name, value) + ' ' + SENSORS[name].unit;

// ok / warning / alarm
function zoneFor(name, value) {
  const { warn, alarm } = SENSORS[name];
  const outside = ([low, high]) => value > high || (low !== null && value < low);
  return outside(alarm) ? 'alarm' : outside(warn) ? 'warning' : 'ok';
}

// [30, 60] -> "below 30 or above 60 %"
function limitText(name, kind) {
  const [low, high] = SENSORS[name][kind];
  return (low === null ? '' : 'below ' + low + ' or ') + 'above ' + high + ' ' + SENSORS[name].unit;
}
