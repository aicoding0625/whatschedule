#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

SOURCE_HOST="${WTSCHEDULER_SOURCE_HOST:-https://wtscheduler.aicoding0625.com}"

echo "📦 [1/5] 設定 1GB Swap 虛擬記憶體..."
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "📦 [2/5] 安裝 Node.js 22 LTS..."
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
  apt-get update -y
  apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "📦 [3/5] 下載預編譯版 Wtscheduler..."
mkdir -p /opt/wtscheduler
cd /opt/wtscheduler
curl -fsSL "${SOURCE_HOST}/install/wtscheduler-bundle.tar.gz" -o bundle.tar.gz
tar -xzf bundle.tar.gz
rm -f bundle.tar.gz
cp -n .env.example .env 2>/dev/null || true

echo "📦 [4/5] 安裝執行套件（免編譯）..."
if ! npm install --omit=dev; then
  echo "⚙️  偵測到需要編譯原生套件，補裝 build-essential..."
  apt-get update -y && apt-get install -y build-essential python3
  npm install --omit=dev
fi

echo "📦 [5/5] 建立並啟動 wtscheduler.service..."
NODE_BIN="$(command -v node)"
cat > /etc/systemd/system/wtscheduler.service <<EOF
[Unit]
Description=Wtscheduler - Personal WhatsApp Calendar Assistant
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/wtscheduler
ExecStart=${NODE_BIN} /opt/wtscheduler/dist/server/index.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PORT=3001

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable wtscheduler.service
systemctl restart wtscheduler.service
touch /opt/wtscheduler/.installed

# Open ports 80, 443, 3001 in local firewall (required on Oracle Cloud Ubuntu images)
if command -v iptables >/dev/null 2>&1; then
  for PORT in 80 443 3001; do
    iptables -C INPUT -p tcp --dport "${PORT}" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "${PORT}" -j ACCEPT || true
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then
    netfilter-persistent save >/dev/null 2>&1 || true
  fi
fi

echo "🔒 [6/6] 設定免費自動 HTTPS (Caddy + sslip.io)..."
PUBLIC_IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || curl -fsS --max-time 5 -H 'Metadata-Flavor: Google' http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || true)"
if [ -n "${PUBLIC_IP}" ]; then
  if ! command -v caddy >/dev/null 2>&1; then
    apt-get update -y
    apt-get install -y caddy || true
  fi
  if command -v caddy >/dev/null 2>&1; then
    cat > /etc/caddy/Caddyfile <<CADDYEOF
${PUBLIC_IP}.sslip.io {
  reverse_proxy 127.0.0.1:3001
}
CADDYEOF
    systemctl enable caddy
    systemctl restart caddy || true
    echo "🌐 專屬 HTTPS 網址：https://${PUBLIC_IP}.sslip.io"
  fi
fi

echo "✅ 等待服務啟動並健康檢查..."
for i in $(seq 1 15); do
  if curl -sS http://127.0.0.1:3001/api/health 2>/dev/null; then
    echo ""
    exit 0
  fi
  sleep 1
done
echo "⚠️  服務仍在啟動中，請稍候 5 秒再重新整理網頁。"
