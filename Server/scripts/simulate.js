// Sends fake sensor readings once a second, like the real gateway will.
// Run: npm run simulate          (until Ctrl+C)
//      npm run simulate -- 10    (10 seconds)
import mqtt from 'mqtt';

const seconds = Number(process.argv[2]) || Infinity;
const client = await mqtt.connectAsync(process.env.MQTT_URL, {
  username: process.env.SIM_USER,
  password: process.env.SIM_PASSWORD
});
console.log('Sending fake readings...');

// Random value around a center
const around = (center, spread) =>
  Number((center + (Math.random() - 0.5) * spread).toFixed(2));

let count = 0;
const timer = setInterval(async () => {
  const ts = Date.now();
  // Voltage and total motor current: every second
  client.publish('servosphere/sensors/power', JSON.stringify({
    ts, volt: around(6, 0.2), curr: around(1.8, 0.6), motor: 'running'
  }));
  // Air sensors: every 2 seconds (the DHT22 can't go faster)
  if (count % 2 === 0) {
    client.publish('servosphere/sensors/env', JSON.stringify({
      ts, temp: around(27, 2), hum: around(48, 6), gas: around(12, 4), air: around(22, 5)
    }));
  }

  if (++count >= seconds) {
    clearInterval(timer);
    await client.endAsync();
    console.log('Sent', count, 'rounds');
  }
}, 1000);
