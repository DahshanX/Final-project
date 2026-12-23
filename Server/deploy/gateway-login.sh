#!/bin/bash
# Gives the gateway ESP32 a new MQTT password and tests it.
# Run on the server: sudo bash gateway-login.sh
set -euo pipefail
cd /
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash gateway-login.sh"; exit 1; }

PASSWD=/etc/mosquitto/passwd
OUT=/home/deploy/gateway-login.txt

# 1. Back up, then set the new password
cp -p "$PASSWD" "$PASSWD.bak-$(date +%Y%m%d-%H%M%S)"
PW=$(openssl rand -hex 16)
mosquitto_passwd -b "$PASSWD" gateway "$PW"
chown mosquitto:mosquitto "$PASSWD"
chmod 640 "$PASSWD"
systemctl reload mosquitto
sleep 1

# 2. Save it where only the deploy user can read it
install -o deploy -g deploy -m 600 /dev/null "$OUT"
echo "$PW" > "$OUT"

# 3. Send one pulse the same way the ESP32 does (TLS, port 8883)
RESULT=$(mosquitto_pub -V 5 -q 1 -h mqtt.servosphere.dev -p 8883 --capath /etc/ssl/certs \
  -u gateway -P "$PW" -t servosphere/status/gateway/pulse -m '{"up":0}' 2>&1) \
  || { echo "TEST FAILED: $RESULT"; exit 1; }
[ -z "$RESULT" ] || { echo "TEST FAILED: $RESULT"; exit 1; }
echo "ALL DONE"
