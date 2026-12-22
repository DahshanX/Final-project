// Checks sensor messages before they are saved

// Allowed values per topic: [min, max]
const LIMITS = {
  'servosphere/sensors/env': { temp: [-40, 80], hum: [0, 100], gas: [0, 100], air: [0, 100] },
  'servosphere/sensors/power': { volt: [0, 60], curr: [0, 20] }
};

// Returns the clean reading, or null if the message is not valid
export function parseReading(topic, message) {
  const limits = LIMITS[topic];
  if (!limits) return null;

  let data;
  try {
    data = JSON.parse(message.toString());
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object') return null;

  // Keep the good values, so one broken sensor doesn't lose the others
  const reading = {};
  for (const [name, [min, max]] of Object.entries(limits)) {
    const value = data[name];
    if (typeof value === 'number' && value >= min && value <= max) reading[name] = value;
  }
  return Object.keys(reading).length > 0 ? reading : null;
}
