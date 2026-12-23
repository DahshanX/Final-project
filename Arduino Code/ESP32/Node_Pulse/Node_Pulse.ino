// ServoSphere: pulse for the motors node and the sensor node (ESP32).
// Sends one CAN heartbeat a second. Use it to test the wiring,
// then copy the pulse part into the real node code.
#include "driver/twai.h"

// ---------- Settings ----------
const uint8_t NODE_ID = 2;               // 2 = motors node, 3 = sensor node
const gpio_num_t CAN_TX = GPIO_NUM_32;   // to the transceiver's D pin
const gpio_num_t CAN_RX = GPIO_NUM_33;   // to the transceiver's R pin

void startCan() {
  twai_general_config_t general = TWAI_GENERAL_CONFIG_DEFAULT(CAN_TX, CAN_RX, TWAI_MODE_NORMAL);
  twai_timing_config_t speed = TWAI_TIMING_CONFIG_500KBITS();
  twai_filter_config_t filter = TWAI_FILTER_CONFIG_ACCEPT_ALL();
  if (twai_driver_install(&general, &speed, &filter) != ESP_OK || twai_start() != ESP_OK) {
    Serial.println("CAN did not start. Check the pins.");
  }
}

// Restart CAN after too many bus errors
void checkCan() {
  twai_status_info_t info;
  if (twai_get_status_info(&info) != ESP_OK) return;
  if (info.state == TWAI_STATE_BUS_OFF) twai_initiate_recovery();
  if (info.state == TWAI_STATE_STOPPED) twai_start();
}

// state: 0 ok, 1 warning, 2 error
void sendPulse(uint8_t state) {
  twai_message_t msg = {};
  msg.identifier = 0x700 + NODE_ID;
  msg.data_length_code = 2;
  msg.data[0] = state;
  msg.data[1] = millis() / 60000;        // uptime in minutes
  if (twai_transmit(&msg, 0) != ESP_OK) Serial.println("Pulse not sent. Is the gateway connected?");
}

void setup() {
  Serial.begin(115200);
  startCan();
}

void loop() {
  static uint32_t lastPulse = 0;
  if (millis() - lastPulse >= 1000) {
    lastPulse = millis();
    checkCan();
    sendPulse(0);
  }
}
