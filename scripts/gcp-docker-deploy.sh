#!/usr/bin/env bash
# Google Cloud Always Free (e2-micro) Docker deployment for Wtscheduler
# Run directly in Google Cloud Shell: https://shell.cloud.google.com
set -euo pipefail

ZONE="${WTS_GCP_ZONE:-us-west1-b}"
VM_NAME="${WTS_GCP_VM:-wtscheduler-vm}"
IMAGE="${WTS_IMAGE:-ghcr.io/aicoding0625/wtscheduler:latest}"
TIMEZONE="${WTS_TIMEZONE:-Asia/Taipei}"
OWNER_USERNAME="${WTS_OWNER_USERNAME:-owner}"

echo "🚀 Wtscheduler — Google Cloud 免費機 (e2-micro + Docker) 一鍵部署"
echo ""

if [ -z "${OWNER_PASSWORD:-}" ]; then
  read -r -s -p "請設定擁有者登入密碼（至少 8 碼）：" OWNER_PASSWORD
  echo ""
fi
if [ "${#OWNER_PASSWORD}" -lt 8 ]; then
  echo "❌ 密碼長度至少需 8 碼，請重新執行。"
  exit 1
fi

echo "📦 [1/3] 確保防火牆僅開放 HTTP/HTTPS (80, 443)..."
gcloud compute firewall-rules describe allow-http >/dev/null 2>&1 || \
  gcloud compute firewall-rules create allow-http --allow=tcp:80 --target-tags=http-server --quiet
gcloud compute firewall-rules describe allow-https >/dev/null 2>&1 || \
  gcloud compute firewall-rules create allow-https --allow=tcp:443 --target-tags=https-server --quiet

STARTUP_SCRIPT="$(cat <<EOF
#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# 1GB swap for e2-micro stability
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
if ! command -v caddy >/dev/null 2>&1; then
  apt-get update -y && apt-get install -y caddy
fi

mkdir -p /opt/wtscheduler/data
docker pull "${IMAGE}"
docker rm -f wtscheduler 2>/dev/null || true
docker run -d \
  --name wtscheduler \
  --restart unless-stopped \
  -p 127.0.0.1:3001:3001 \
  -v /opt/wtscheduler/data:/app/data \
  -e PORT=3001 \
  -e WTSCHEDULER_DATA_DIR=/app/data \
  -e SINGLE_OWNER_MODE=true \
  -e OWNER_USERNAME="${OWNER_USERNAME}" \
  -e OWNER_PASSWORD="${OWNER_PASSWORD}" \
  -e TIMEZONE="${TIMEZONE}" \
  "${IMAGE}"

PUBLIC_IP="\$(curl -fsS -H 'Metadata-Flavor: Google' http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)"
cat > /etc/caddy/Caddyfile <<CADDY
\${PUBLIC_IP}.sslip.io {
  reverse_proxy 127.0.0.1:3001
}
CADDY
systemctl enable caddy
systemctl restart caddy
EOF
)"

echo "🖥️  [2/3] 建立免費規格 e2-micro 主機（${ZONE}，30GB 標準磁碟）..."
gcloud compute instances create "${VM_NAME}" \
  --zone="${ZONE}" \
  --machine-type=e2-micro \
  --boot-disk-size=30GB \
  --boot-disk-type=pd-standard \
  --image-family=ubuntu-2404-lts-amd64 \
  --image-project=ubuntu-os-cloud \
  --tags=http-server,https-server \
  --metadata="startup-script=${STARTUP_SCRIPT}"

IP="$(gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" --format='get(networkInterfaces[0].accessConfigs[0].natIP)')"
echo ""
echo "✅ [3/3] 主機已建立！約等待 2～3 分鐘完成 Docker 與 HTTPS 自動安裝後，即可開啟："
echo "🌐 https://${IP}.sslip.io"
echo "👤 帳號：${OWNER_USERNAME}（密碼為你剛剛輸入的密碼）"
