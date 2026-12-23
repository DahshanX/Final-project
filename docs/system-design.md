# ServoSphere — System Design

How every part talks to every other part. Keep this file up to date when a message changes.

---

## 1. Overview

```
 Joystick remote (ATmega328P)
        │ nRF24L01 (radio)
        ▼
   Motors node ───┐
                  │ CAN bus (500 kbit/s)
   Sensor node ───┤
                  │
   Gateway (ESP32) ── Wi-Fi ── MQTT over TLS (8883) ──► Mosquitto ──► Node app ──► PostgreSQL
                                                                         │  ▲
                                                           WebSocket     │  │  HTTPS (commands)
                                                                         ▼  │
   Cam node (ESP32-CAM) ── HTTPS (not MQTT) ──────────────────────────► Dashboard (servosphere.dev)
```

**Rules**
- The **gateway is the only device that uses MQTT.** Motors and sensor nodes only use CAN.
- The **cam node never uses MQTT.** It sends pictures over HTTPS to the Node app.
- The **dashboard never talks to MQTT or the devices directly.** It only talks to the Node app.
- **STOP always wins**, wherever it comes from (remote, site or a node fault).

---

## 2. Remote → Motors node (nRF24L01)

Uses the existing `Packet` from the remote firmware (8 bytes):

| Byte | Field | Notes |
|---|---|---|
| 0 | `Pack_NUM` | counts up, wraps at 255 (detects lost packets) |
| 1–6 | `Angles[6]` | base, shoulder, elbow, wrist pitch, wrist roll, gripper (0–180°) |
| 7 | `Flags` | `0x01` mode · `0x02` slow · `0x04` parking · `0x08` gripper release |

- Sent every **20 ms**.
- **Failsafe:** if the motors node gets no packet for **500 ms**, it holds the current position and reports `REMOTE_LOST`.

---

## 3. CAN bus (motors node, sensor node, gateway)

**Settings:** 500 kbit/s, standard 11-bit IDs, little-endian numbers.
**Priority:** a lower ID wins the bus, so STOP has the lowest ID.

**Node IDs:** `1` gateway · `2` motors node · `3` sensor node

### 3.1 Messages

| ID | Name | From → To | Rate | Data (bytes) |
|---|---|---|---|---|
| `0x000` | **E-STOP** | any → all | on event | `[0]` source node, `[1]` reason (1 site, 2 remote, 3 fault) |
| `0x001` | **E-STOP clear** | gateway → motors | on event | `[0]` source node |
| `0x010` | Arm target angles | gateway → motors | 20 Hz while active | `[0–5]` angles (°), `[6]` flags, `[7]` sequence |
| `0x011` | Arm action | gateway → motors | on event | `[0]` action, `[1]` argument, `[2]` command id |
| `0x012` | Action result | motors → gateway | on event | `[0]` command id, `[1]` result (0 ok, 1 refused, 2 failed) |
| `0x100` | Arm state | motors → gateway | 10 Hz | `[0–5]` angles (°), `[6]` flags, `[7]` control source (0 idle, 1 remote, 2 site, 3 macro) |
| `0x101` | Joint currents A | motors → gateway | 2 Hz | 4 × uint16 mA: joints 1–4 |
| `0x102` | Joint currents B | motors → gateway | 2 Hz | 2 × uint16 mA: joint 5, gripper · `[4–5]` fault bits |
| `0x103` | Gyroscope | motors → gateway | 10 Hz | 3 × int16 (0.1 °/s): X, Y, Z |
| `0x104` | Arm power | motors → gateway | 1 Hz | uint16 voltage (mV), uint16 total motor current (mA), int16 arm temp (0.01 °C), `[6]` motor status |
| `0x200` | Environment | sensor → gateway | every 2 s | int16 air temp (0.01 °C), uint16 humidity, uint16 gas, uint16 air quality (all 0.01 %) |
| `0x700 + node` | Heartbeat (pulse) | every node | 1 Hz | `[0]` state (0 ok, 1 warning, 2 error), `[1]` uptime (min, wraps) |

**Arm actions (`0x011`, byte 0):** `1` home · `2` open gripper · `3` close gripper · `4` replay macro (arg = macro id) · `5` start recording · `6` stop recording

**Fault bits (`0x102`, bytes 4–5):** bit 0 over-current · bit 1 joint limit · bit 2 remote lost · bit 3 E-STOP active

**Motor status (`0x104`, byte 6):** `0` stopped · `1` running · `2` fault

**Broken sensor:** send `0x7FFF` for a signed value or `0xFFFF` for an unsigned one. The gateway leaves it out.

### 3.2 Who controls the arm

1. **E-STOP active** → nothing moves until an `E-STOP clear` arrives.
2. **Remote active** (sticks moved in the last 2 s) → the remote controls the arm. Site movement commands are refused (result `1`).
3. **Otherwise** → site commands and macros are allowed.

### Sensors

| Sensor | Measures | Where | Connects by |
|---|---|---|---|
| MPU6050 | Arm rotation and acceleration | on the arm | I2C |
| DS18B20 | Arm temperature | on the arm | 1-Wire (4.7 kΩ pull-up to 3.3 V) |
| 6 × INA219 | Current of each motor (5 joints + gripper), and supply voltage | board | I2C |
| DHT22 | Air temperature and humidity | board | one data pin, read every 2 s at most |
| MQ5 | Flammable gas, as a 0–100 % level | board | analog, through a voltage divider |
| MQ135 | Air quality, as a 0–100 % level (lower is better) | board | analog, through a voltage divider |

- **INA219 addresses:** common modules have solder pads for only 4 addresses. Put 3 on each of the ESP32's two I2C buses.
- The **motors node reads all 6 INA219s**, so it can stop the arm itself on over-current. The sensor node reads the DHT22, MQ5 and MQ135.
- The dashboard's voltage and total current come from the INA219s.

### Servo limits (MG996R at 6 V)

| Value | Warning | Danger |
|---|---|---|
| Servo voltage | below 5.5 V or above 6.6 V | below 4.8 V or above 7.2 V |
| Current of one motor | above 1.5 A | above 2.2 A |
| Total motor current | above 6 A | above 10 A |

- One MG996R draws roughly 0.5–0.9 A moving and 2.5 A stalled. Starting values: tune them on the real arm.
- Stop the arm only if a motor stays in danger for about 0.5 s, because servos spike briefly when they start.
- All 6 stalled at once is about 15 A, so size the 6 V supply and wiring for that.

### 3.3 Wiring

- **All three CAN nodes are ESP32** (gateway, motors node, sensor node). CAN is built in (TWAI), so each only needs a 3.3 V transceiver: **SN65HVD230**. No MCP2515 needed.
- Connect the ESP32's TWAI TX/RX pins (suggested: TX GPIO 32, RX GPIO 33, set in code) to the transceiver's D/R pins.
- Put a **120 Ω resistor at each end** of the bus. Use twisted pair for CAN-H and CAN-L, and share ground between nodes.
- The motors node also drives the **nRF24L01 over SPI**, so keep those SPI pins separate from the CAN pins.

---

## 4. MQTT (gateway ↔ server)

**Broker:** Mosquitto on servosphere.dev, port **8883 (TLS)**. One login for the gateway, one for the Node app.
**Prefix:** `servosphere/`. All messages are JSON. `ts` = Unix time in ms (set by the gateway).

### 4.1 Gateway → server

| Topic | QoS | Retained | Rate | Example |
|---|---|---|---|---|
| `servosphere/sensors/env` | 0 | no | every 2 s | `{"ts":…,"temp":27.4,"hum":48,"gas":12,"air":20}`, leave out a value if its sensor fails |
| `servosphere/sensors/power` | 0 | no | 1 Hz | `{"ts":…,"volt":6.0,"curr":1.82,"motor":"running"}` |
| `servosphere/arm/state` | 0 | no | 10 Hz | `{"ts":…,"angles":[45,72,110,15,90,0],"mode":1,"slow":false,"parking":false,"source":"remote"}` |
| `servosphere/arm/telemetry` | 0 | no | 2 Hz | `{"ts":…,"currents":[0.76,1.72,1.04,0.48,0.35,0.2],"gyro":[1.4,-0.6,12.8],"temp":31.5,"faults":[]}` |
| `servosphere/status/<node>` | 1 | **yes** | on change | `{"state":"online"}` · nodes: `gateway`, `motors`, `sensor` |
| `servosphere/status/<node>/pulse` | 0 | no | 1 Hz | `{"up":12}` (minutes since start), sent for each heartbeat |
| `servosphere/arm/ack` | 1 | no | on event | `{"id":"c-1042","ok":true}` |

**Gateway offline:** the gateway sets a last-will message on `servosphere/status/gateway` = `{"state":"offline"}` (retained). The broker publishes it if the gateway drops.

**Node offline:** if no CAN heartbeat arrives for 3 s, the gateway publishes `offline` for that node.

**Pulse:** the gateway sends its own pulse every second, and one for each CAN heartbeat it receives. The dashboard shows how long ago the last one was, and turns red after 5 s.

### 4.2 Server → gateway

| Topic | QoS | Example |
|---|---|---|
| `servosphere/arm/stop` | 1 | `{"id":"c-1043","clear":false}` (`clear:true` releases the stop) |
| `servosphere/arm/cmd` | 1 | `{"id":"c-1042","action":"home"}` · actions: `home`, `open`, `close`, `replay` (+`"macro":1`), `record_start`, `record_stop` |
| `servosphere/arm/angles` | 0 | `{"angles":[…6…]}`, used while replaying a macro (20 Hz) |

The gateway turns each of these into the matching CAN message (section 3).

---

## 5. Camera (ESP32-CAM → server, no MQTT)

- The ESP32-CAM sends a JPEG with **HTTPS POST** to `/api/camera/frame`, using a device token in the header.
- **Live view:** about 2–5 frames per second. The server keeps only the newest frame and pushes it to open dashboards over WebSocket.
- **History:** the server saves **one frame every 10 s** (and on every E-STOP) to disk, with a row in `camera_frames`.
- The ESP32-CAM is **never exposed to the internet directly**. It sends out; nobody connects in. This works behind any Wi-Fi router, and the camera never has to serve more than one connection.

---

## 6. Server (Node app)

| Job | How |
|---|---|
| Read device data | subscribes to `servosphere/sensors/#`, `servosphere/arm/#`, `servosphere/status/#` |
| Store history | writes to PostgreSQL (section 7) |
| Live dashboard | WebSocket at `/ws` pushes readings, arm state, status and camera frames |
| Arm control | `POST /api/arm/stop`, `/api/arm/cmd` → publishes MQTT, waits for `arm/ack` (5 s timeout) |
| Camera | `POST /api/camera/frame` (device token), `GET /api/camera/latest.jpg` |

**Accounts:** one account per person.
- Login: `POST /api/login` with username + password → session cookie (HTTP-only, secure). `POST /api/logout`.
- Passwords stored as **argon2** hashes, never plain text.
- **Roles:** `viewer` (watch only) and `operator` (can control the arm). Accounts are created by an admin, with no public sign-up.
- Every arm command is saved in `audit_log` with the user who sent it.
- Control endpoints **require an operator login**. Viewing pages can stay public.

**Macros (stored on the server):**
- Record: the server saves `arm/state` angles at 20 Hz between `record_start` and `record_stop` into `macros.steps`.
- Replay: the server sends the saved angles on `servosphere/arm/angles` at the recorded timing. The gateway forwards them as CAN `0x010`.
- Any STOP or remote movement cancels a replay right away.
- API: `GET /api/macros`, `POST /api/macros/:id/replay`, `DELETE /api/macros/:id` (operator only for changes).

---

## 7. Database tables (PostgreSQL)

| Table | Columns |
|---|---|
| `users` | `id`, `username`, `password_hash`, `role` (viewer/operator/admin), `active`, `created_at` |
| `devices` | `id`, `name`, `label`, `kind`, `created_at` |
| `readings` | `device_id`, `ts` (server time), `payload` (jsonb, e.g. `{"temp":27.4,"hum":48,"gas":12,"air":20}`) |
| `arm_state` | `ts`, `angles` (int[6]), `currents` (real[6]), `gyro` (real[3]), `temp`, `source`, `faults` |
| `node_status` | `ts`, `node`, `state` |
| `audit_log` | `id`, `user_id`, `action`, `detail` (jsonb), `ts`: every arm command and who sent it |
| `macros` | `id`, `name`, `steps` (jsonb: list of angle sets + timing), `created_by` (user_id), `created_at` |
| `camera_frames` | `id`, `ts`, `path` |

Created so far: `users`, `devices`, `readings`, `audit_log`. The others are added when needed.

The dashboard's 15-minute averages come from `readings` (one SQL query grouping by 15 minutes).

---

## 8. Decisions

| Topic | Decision |
|---|---|
| Node links | CAN bus between motors node, sensor node and gateway |
| Boards | ESP32 for gateway, motors node and sensor node · ESP32-CAM for the camera · ATmega328P for the remote |
| Arm control from the site | Yes (STOP, home, gripper, macros) |
| Macro storage | On the server; replayed by streaming angles |
| Dashboard login | One account per person, with viewer / operator roles |
