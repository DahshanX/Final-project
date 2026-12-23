// ServoSphere gateway (ESP32): CAN bus -> MQTT.
// The only board that talks to the MQTT broker.
// Needs no extra libraries. Copy secrets.example.h to secrets.h first.
#include <WiFi.h>
#include <sys/time.h>
#include "driver/twai.h"
#include "esp_crt_bundle.h"
#include "mqtt_client.h"
#include "secrets.h"

// ---------- Settings ----------
const gpio_num_t CAN_TX = GPIO_NUM_32;   // to the transceiver's D pin
const gpio_num_t CAN_RX = GPIO_NUM_33;   // to the transceiver's R pin
const char* MQTT_SERVER = "mqtts://mqtt.servosphere.dev:8883";

const uint32_t PULSE_MS = 1000;          // gateway pulse
const uint32_t NODE_LOST_MS = 3000;      // no heartbeat = offline

// CAN message IDs (see docs/system-design.md)
const uint32_t ID_POWER = 0x104;
const uint32_t ID_ENV = 0x200;
const uint32_t ID_HEARTBEAT = 0x700;     // + node number
const uint8_t GATEWAY_ID = 1;

// The boards behind the gateway
struct Node {
  uint8_t id;
  const char* name;
  uint32_t lastPulse;
  const char* state;                     // online, warning or offline
};
Node nodes[] = {
  { 2, "motors", 0, "offline" },
  { 3, "sensor", 0, "offline" },
};

esp_mqtt_client_handle_t mqtt;
volatile bool mqttOnline = false;
volatile bool sendAllStates = false;     // set after every MQTT connect

// ---------- MQTT ----------
void publish(const char* topic, const char* text) {
  if (mqttOnline) esp_mqtt_client_publish(mqtt, topic, text, 0, 0, 0);
}

// Node state: kept by the broker, so new viewers get it right away
void publishState(const char* name, const char* state) {
  char topic[48], text[32];
  snprintf(topic, sizeof(topic), "servosphere/status/%s", name);
  snprintf(text, sizeof(text), "{\"state\":\"%s\"}", state);
  if (mqttOnline) esp_mqtt_client_publish(mqtt, topic, text, 0, 1, 1);
}

void publishPulse(const char* name, uint32_t minutes) {
  char topic[48], text[32];
  snprintf(topic, sizeof(topic), "servosphere/status/%s/pulse", name);
  snprintf(text, sizeof(text), "{\"up\":%lu}", (unsigned long)minutes);
  publish(topic, text);
}

void onMqtt(void*, esp_event_base_t, int32_t event, void*) {
  if (event == MQTT_EVENT_CONNECTED) {
    mqttOnline = true;
    sendAllStates = true;
    Serial.println("MQTT connected");
  }
  if (event == MQTT_EVENT_DISCONNECTED) {
    mqttOnline = false;
    Serial.println("MQTT lost, trying again");
  }
}

void startMqtt() {
  esp_mqtt_client_config_t config = {};
  config.broker.address.uri = MQTT_SERVER;
  config.broker.verification.crt_bundle_attach = esp_crt_bundle_attach;   // check the server's certificate
  config.credentials.username = MQTT_USER;
  config.credentials.authentication.password = MQTT_PASSWORD;
  config.session.keepalive = 10;
  // The broker sends this for us if the gateway disappears
  config.session.last_will.topic = "servosphere/status/gateway";
  config.session.last_will.msg = "{\"state\":\"offline\"}";
  config.session.last_will.qos = 1;
  config.session.last_will.retain = 1;

  mqtt = esp_mqtt_client_init(&config);
  esp_mqtt_client_register_event(mqtt, MQTT_EVENT_ANY, onMqtt, nullptr);
  esp_mqtt_client_start(mqtt);
}

// ---------- CAN ----------
void startCan() {
  twai_general_config_t general = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX, CAN_RX, TWAI_MODE_NORMAL);
  general.rx_queue_len = 32;
  twai_timing_config_t speed = TWAI_TIMING_CONFIG_500KBITS();
  twai_filter_config_t filter = TWAI_FILTER_CONFIG_ACCEPT_ALL();
  if (twai_driver_install(&general, &speed, &filter) != ESP_OK || twai_start() != ESP_OK) {
    Serial.println("CAN did not start. Check the pins.");
  }
}

// Restart CAN after too many bus errors (loose wire, short circuit)
void checkCan() {
  twai_status_info_t info;
  if (twai_get_status_info(&info) != ESP_OK) return;
  if (info.state == TWAI_STATE_BUS_OFF) twai_initiate_recovery();
  if (info.state == TWAI_STATE_STOPPED) twai_start();
}

void sendHeartbeat() {
  twai_message_t msg = {};
  msg.identifier = ID_HEARTBEAT + GATEWAY_ID;
  msg.data_length_code = 2;
  msg.data[0] = 0;                       // state: ok
  msg.data[1] = millis() / 60000;        // uptime in minutes
  twai_transmit(&msg, 0);
}

// Numbers are little-endian: low byte first
uint16_t readU16(const twai_message_t& msg, int i) { return msg.data[i] | (msg.data[i + 1] << 8); }
int16_t readS16(const twai_message_t& msg, int i) { return (int16_t)readU16(msg, i); }

// Current time in ms, or 0 while the clock isn't set
uint64_t nowMs() {
  timeval t;
  gettimeofday(&t, nullptr);
  return t.tv_sec > 1700000000 ? t.tv_sec * 1000ULL + t.tv_usec / 1000 : 0;
}

// Adds "name":value to the JSON text
void addValue(String& json, const char* name, float value) {
  json += String(",\"") + name + "\":" + String(value, 2);
}

// Air sensors. A broken sensor sends the highest number and is left out.
void onEnv(const twai_message_t& msg) {
  String json = "{\"ts\":" + String(nowMs());
  if (readS16(msg, 0) != 0x7FFF) addValue(json, "temp", readS16(msg, 0) / 100.0);
  if (readU16(msg, 2) != 0xFFFF) addValue(json, "hum", readU16(msg, 2) / 100.0);
  if (readU16(msg, 4) != 0xFFFF) addValue(json, "gas", readU16(msg, 4) / 100.0);
  if (readU16(msg, 6) != 0xFFFF) addValue(json, "air", readU16(msg, 6) / 100.0);
  publish("servosphere/sensors/env", (json + "}").c_str());
}

// Servo voltage and total motor current
void onPower(const twai_message_t& msg) {
  static const char* MOTOR[] = { "stopped", "running", "fault" };
  String json = "{\"ts\":" + String(nowMs());
  if (readU16(msg, 0) != 0xFFFF) addValue(json, "volt", readU16(msg, 0) / 1000.0);
  if (readU16(msg, 2) != 0xFFFF) addValue(json, "curr", readU16(msg, 2) / 1000.0);
  if (msg.data[6] < 3) json += String(",\"motor\":\"") + MOTOR[msg.data[6]] + "\"";
  publish("servosphere/sensors/power", (json + "}").c_str());
}

void setNodeState(Node& node, const char* state) {
  if (strcmp(node.state, state) == 0) return;
  node.state = state;
  publishState(node.name, state);
  Serial.printf("%s: %s\n", node.name, state);
}

void onHeartbeat(Node& node, const twai_message_t& msg) {
  node.lastPulse = millis();
  setNodeState(node, msg.data[0] == 0 ? "online" : "warning");
  publishPulse(node.name, msg.data[1]);
}

void readCan() {
  twai_message_t msg;
  while (twai_receive(&msg, 0) == ESP_OK) {
    if (msg.extd || msg.rtr) continue;
    if (msg.identifier == ID_ENV && msg.data_length_code == 8) onEnv(msg);
    if (msg.identifier == ID_POWER && msg.data_length_code >= 7) onPower(msg);
    for (Node& node : nodes) {
      if (msg.identifier == ID_HEARTBEAT + node.id && msg.data_length_code >= 2) onHeartbeat(node, msg);
    }
  }
}

// ---------- Main ----------
void setup() {
  Serial.begin(115200);
  startCan();
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org");      // clock for the "ts" values
  startMqtt();                           // keeps trying until Wi-Fi is up
}

void loop() {
  readCan();

  // After every connect: tell the broker how each board is doing
  if (sendAllStates) {
    sendAllStates = false;
    publishState("gateway", "online");
    for (Node& node : nodes) publishState(node.name, node.state);
  }

  // Boards that went quiet
  for (Node& node : nodes) {
    if (millis() - node.lastPulse > NODE_LOST_MS) setNodeState(node, "offline");
  }

  // Own pulse
  static uint32_t lastPulse = 0;
  if (millis() - lastPulse >= PULSE_MS) {
    lastPulse = millis();
    checkCan();
    sendHeartbeat();
    publishPulse("gateway", millis() / 60000);
  }

  delay(2);
}
