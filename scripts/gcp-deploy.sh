#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Wtscheduler — Google Cloud Always Free (e2-micro) One-Click Installer
# Runs inside Google Cloud Shell (https://shell.cloud.google.com)
# ==============================================================================

SOURCE_HOST="${WTSCHEDULER_SOURCE_HOST:-https://wtscheduler.aicoding0625.com}"
VM_NAME="${WTSCHEDULER_VM_NAME:-wtscheduler-vm}"
ZONE="${WTSCHEDULER_ZONE:-us-west1-b}"
FIREWALL_RULE="allow-wtscheduler-3001"

echo ""
echo "============================================================"
echo "  🚀 Wtscheduler — Google Cloud 永久免費 e2-micro 一鍵安裝"
echo "============================================================"
echo "  • 機型：e2-micro (Always Free 永久免費規格)"
echo "  • 地區：${ZONE} (美國機房，可直接免翻牆用 Gemini 免費額度)"
echo "============================================================"
echo ""

if ! command -v gcloud >/dev/null 2>&1; then
  echo "❌ 找不到 gcloud 指令，請在 Google Cloud Shell (https://shell.cloud.google.com) 中執行此腳本。"
  exit 1
fi

# 1. Pick project: prefer current project -> first existing project -> create new project
PROJECT_ID="$(gcloud config get-value project 2>/dev/null || true)"
if [ -z "${PROJECT_ID}" ] || [ "${PROJECT_ID}" = "(unset)" ]; then
  FIRST_PROJECT="$(gcloud projects list --format='value(projectId)' --limit=1 2>/dev/null || true)"
  if [ -n "${FIRST_PROJECT}" ]; then
    PROJECT_ID="${FIRST_PROJECT}"
    echo "📋 自動選用現有專案：${PROJECT_ID}"
  else
    PROJECT_ID="wtscheduler-$(date +%s | tail -c 6)"
    echo "➕ 自動建立新專案：${PROJECT_ID}..."
    gcloud projects create "${PROJECT_ID}" --name="Wtscheduler"
  fi
  gcloud config set project "${PROJECT_ID}" --quiet
fi

echo "✅ 使用專案：${PROJECT_ID}"

# 2. Ensure billing account is linked (required by GCP even for Always Free e2-micro)
BILLING_ENABLED="$(gcloud billing projects describe "${PROJECT_ID}" --format='value(billingEnabled)' 2>/dev/null || true)"
if [ "${BILLING_ENABLED}" != "True" ]; then
  echo "💳 檢查並自動綁定帳單帳戶（Always Free 免費額度不會扣費）..."
  BILLING_ID="$(gcloud billing accounts list --filter='open=true' --format='value(name)' 2>/dev/null | head -n 1 || true)"
  if [ -n "${BILLING_ID}" ]; then
    echo "🔗 正在將帳單帳戶 ${BILLING_ID} 連結至專案 ${PROJECT_ID}..."
    gcloud billing projects link "${PROJECT_ID}" --billing-account="${BILLING_ID}"
  else
    echo ""
    echo "❌ 你的 Google Cloud 帳號尚未開通帳單帳戶（Billing Account），無法啟用免費 e2-micro。"
    echo "👉 請先開啟以下連結完成免費試用／帳單綁定，再重新執行同一行安裝指令："
    echo "   https://console.cloud.google.com/billing/linkedaccount?project=${PROJECT_ID}"
    echo ""
    exit 1
  fi
fi

# 3. Enable Compute Engine API
echo "⚙️  啟用 Compute Engine API（首次可能需 30~60 秒）..."
gcloud services enable compute.googleapis.com --project="${PROJECT_ID}"

# 4. Ensure firewall rule for ports 80, 443, 3001
echo "🔥 確認防火牆規則 (${FIREWALL_RULE}, TCP:80,443,3001)..."
if ! gcloud compute firewall-rules describe "${FIREWALL_RULE}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud compute firewall-rules create "${FIREWALL_RULE}" \
    --project="${PROJECT_ID}" \
    --allow=tcp:80,tcp:443,tcp:3001 \
    --target-tags=wtscheduler \
    --description="Allow Wtscheduler HTTPS and setup web UI"
fi

# 5. Create VM if not exists
STARTUP_SCRIPT="#!/usr/bin/env bash
set -euo pipefail
if [ -f /opt/wtscheduler/.installed ]; then
  systemctl restart wtscheduler.service || true
  exit 0
fi
curl -fsSL '${SOURCE_HOST}/install/vm-setup.sh' | bash
"

if gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "ℹ️  主機 ${VM_NAME} 已存在，直接檢查服務狀態..."
else
  echo "🖥️  正在建立永久免費 e2-micro 主機 (${VM_NAME} @ ${ZONE})..."
  gcloud compute instances create "${VM_NAME}" \
    --project="${PROJECT_ID}" \
    --zone="${ZONE}" \
    --machine-type=e2-micro \
    --image-family=ubuntu-2404-lts-amd64 \
    --image-project=ubuntu-os-cloud \
    --boot-disk-size=30GB \
    --boot-disk-type=pd-standard \
    --tags=wtscheduler \
    --metadata="startup-script=${STARTUP_SCRIPT}"
fi

EXTERNAL_IP="$(gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" --project="${PROJECT_ID}" --format='get(networkInterfaces[0].accessConfigs[0].natIP)')"

echo ""
echo "⏳ 主機已建立 (${EXTERNAL_IP})，正在自動等待服務安裝並上線（約 1～2 分鐘）..."
READY=0
for i in $(seq 1 48); do
  if curl -fsS --max-time 3 "http://${EXTERNAL_IP}:3001/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  ELAPSED=$((i * 5))
  echo "   ...安裝中（已等待 ${ELAPSED} 秒）"
  sleep 5
done

echo ""
if [ "${READY}" -eq 1 ]; then
  echo "============================================================"
  echo "  🎉 全部安裝完成且服務已上線！"
  echo "============================================================"
  echo "  👉 請直接開啟你的專屬 HTTPS 設定頁："
  echo ""
  echo "     https://${EXTERNAL_IP}.sslip.io"
  echo ""
  echo "  📌 你的專屬行程＆待辦看板（適合釘選在 WhatsApp 群組）："
  echo "     https://${EXTERNAL_IP}.sslip.io/board"
  echo ""
  echo "  （備用 HTTP 位址：http://${EXTERNAL_IP}:3001）"
  echo "============================================================"
else
  echo "⚠️  等待超過 4 分鐘尚未偵測到 3001 埠回應。"
  echo "👉 可執行以下指令補跑安裝並查看進度："
  echo "   gcloud compute ssh ${VM_NAME} --zone=${ZONE} --command=\"curl -fsSL ${SOURCE_HOST}/install/vm-setup.sh | sudo bash\""
fi
echo ""
