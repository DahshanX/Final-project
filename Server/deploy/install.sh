#!/bin/bash
# Runs the server app as a service and connects nginx to it.
# Run on the server: sudo bash install.sh
set -euo pipefail
cd /
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash install.sh"; exit 1; }

APP=/var/www/servosphere.dev/app
SITE=/etc/nginx/sites-available/servosphere.dev
SNIPPET=/etc/nginx/snippets/servosphere-app.conf

# 1. Service: starts at boot, restarts after a crash
cat > /etc/systemd/system/servosphere.service <<UNIT
[Unit]
Description=ServoSphere server app
After=network.target postgresql.service mosquitto.service

[Service]
User=deploy
WorkingDirectory=$APP
ExecStart=/usr/bin/node --env-file=.env index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable servosphere
systemctl restart servosphere

# 2. nginx: send /api and /ws to the app
cat > "$SNIPPET" <<'NGINX'
location /api/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location = /ws {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 90s;
}
NGINX

BACKUP="$SITE.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$SITE" "$BACKUP"
if ! grep -qF "$SNIPPET" "$SITE"; then
  sed -i "s|^\( *\)root /var/www/servosphere.dev/html;|&\n\1include $SNIPPET;|" "$SITE"
fi
if ! grep -qF "$SNIPPET" "$SITE" || ! nginx -t; then
  cp -p "$BACKUP" "$SITE"
  echo "nginx setup failed. The old settings were put back."
  exit 1
fi
systemctl reload nginx

# 3. Check
sleep 2
systemctl is-active --quiet servosphere || { journalctl -u servosphere -n 20 --no-pager; exit 1; }
curl -fsS -o /dev/null --resolve servosphere.dev:443:127.0.0.1 https://servosphere.dev/api/history
echo "ALL DONE"
