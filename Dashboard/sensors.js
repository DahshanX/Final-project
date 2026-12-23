// Sensor settings, used by every page.
// min/max: gauge range | span: smallest chart height, so noise doesn't look like a spike
// warn/alarm: [low, high] limits (null = no limit)
const SENSORS = {
  temp: { label: 'Air temperature', part: 'DHT22', node: 'Sensor node', unit: '°C',
          min: 0, max: 50, decimals: 1, span: 10, warn: [0, 35], alarm: [0, 42],
          high: 'Check the airflow and look for a hot part on the board.',
          low: 'The room is freezing. Warm it up before moving the arm.' },
  hum:  { label: 'Humidity', part: 'DHT22', node: 'Sensor node', unit: '%',
          min: 0, max: 100, decimals: 0, span: 20, warn: [30, 60], alarm: [20, 80],
          high: 'Moist air can cause rust and short circuits. Air out or dry the room.',
          low: 'Dry air builds up static, which can damage electronics. Ground yourself before touching the boards.' },
  volt: { label: 'Servo voltage', part: 'INA219', node: 'Motors node', unit: 'V',
          min: 4, max: 8, decimals: 2, span: 1, warn: [5.5, 6.6], alarm: [4.8, 7.2],
          high: 'The servos can burn. Turn the 6 V supply down.',
          low: 'The 6 V supply may be overloaded. Check it and its wires.' },
  curr: { label: 'Motor current', part: '6 × INA219', node: 'Motors node', unit: 'A',
          min: 0, max: 15, decimals: 2, span: 2, warn: [null, 6], alarm: [null, 10],
          high: 'A joint may be blocked or carrying too much. Free the arm and check the load.' },
  gas:  { label: 'Gas', part: 'MQ5', node: 'Sensor node', unit: '%',
          min: 0, max: 100, decimals: 0, span: 20, warn: [null, 40], alarm: [null, 70],
          high: 'There may be flammable gas. Open the windows, avoid sparks and find the source.' },
  air:  { label: 'Air quality', part: 'MQ135', node: 'Sensor node', unit: '%',
          min: 0, max: 100, decimals: 0, span: 20, warn: [null, 40], alarm: [null, 70],
          high: 'The air is bad (smoke, solder fumes or solvents). Air out the room.' }
};

const NODES = { gateway: 'Gateway', sensor: 'Sensor node', motors: 'Motors node' };

// 27.04 -> "27.0"
const fixed = (name, value) => Number(value).toFixed(SENSORS[name].decimals);
const withUnit = (name, value) => fixed(name, value) + ' ' + SENSORS[name].unit;

// Is a reading outside its limits? Returns { level, side, limit }, or null when it is fine
function limitHit(name, value) {
  for (const level of ['alarm', 'warning']) {
    const [low, high] = SENSORS[name][level === 'alarm' ? 'alarm' : 'warn'];
    if (high !== null && value > high) return { level, side: 'high', limit: high };
    if (low !== null && value < low) return { level, side: 'low', limit: low };
  }
  return null;
}

// [30, 60] -> "below 30 or above 60 %"
function limitText(name, kind) {
  const [low, high] = SENSORS[name][kind];
  return (low === null ? '' : 'below ' + low + ' or ') + 'above ' + high + ' ' + SENSORS[name].unit;
}
