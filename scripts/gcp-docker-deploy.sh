#!/usr/bin/env bash
# Google Cloud Always Free (e2-micro) Docker deployment for WhatSchedule
# Run in Google Cloud Shell: https://shell.cloud.google.com
#   curl -fsSL https://raw.githubusercontent.com/aicoding0625/whatschedule/main/scripts/gcp-docker-deploy.sh -o gcp-docker-deploy.sh
#   bash gcp-docker-deploy.sh
set -euo pipefail

main() {
  local ZONE="${WTS_GCP_ZONE:-us-west1-b}"
  local VM_NAME="${WTS_GCP_VM:-whatschedule-vm}"
  local IMAGE="${WTS_IMAGE:-ghcr.io/aicoding0625/whatschedule:latest}"
  local TIMEZONE="${WTS_TIMEZONE:-Asia/Taipei}"
  local OWNER_USERNAME="${WTS_OWNER_USERNAME:-owner}"
  local OWNER_PASSWORD="${OWNER_PASSWORD:-}"
  local SSH_TIMEOUT_SEC="${WTS_SSH_TIMEOUT_SEC:-240}"

  echo "🚀 WhatSchedule — Google Cloud 免費機 (e2-micro + Docker) 一鍵部署"
  echo ""

  local PROJECT_ID
  PROJECT_ID="$(gcloud config get-value project 2>/dev/null || true)"
  if [ -z "${PROJECT_ID}" ] || [ "${PROJECT_ID}" = "(unset)" ]; then
    # Prefer an existing project that already has an active billing account linked
    local BILLING_ACC
    BILLING_ACC="$(gcloud billing accounts list --filter='open=true' --format='value(name)' --limit=1 2>/dev/null || true)"
    if [ -n "${BILLING_ACC}" ]; then
      PROJECT_ID="$(gcloud billing projects list --billing-account="${BILLING_ACC}" --filter='billingEnabled=true' --format='value(projectId)' --limit=1 2>/dev/null || true)"
    fi
    if [ -z "${PROJECT_ID}" ]; then
      PROJECT_ID="$(gcloud projects list --format='value(projectId)' --limit=1 2>/dev/null || true)"
    fi
    if [ -z "${PROJECT_ID}" ]; then
      echo "❌ 目前 Google Cloud 帳號下沒有任何專案。"
      echo "👉 請先開啟 https://cloud.google.com/free 點「免費開始使用」完成開通，再重跑本腳本。"
      exit 1
    fi
    echo "ℹ️  自動選擇 Google Cloud 專案：${PROJECT_ID}"
    gcloud config set project "${PROJECT_ID}" --quiet
  else
    echo "ℹ️  使用 Google Cloud 專案：${PROJECT_ID}"
  fi

  echo "⚙️  確認 Compute Engine API 已啟用..."
  if ! gcloud services enable compute.googleapis.com --quiet >/dev/null 2>&1; then
    echo "❌ 無法啟用 Compute Engine API（專案 ${PROJECT_ID} 尚未連結結帳帳號）。"
    echo "👉 請直接點此網址完成開通後，再重跑 bash gcp-docker-deploy.sh："
    echo "   https://console.cloud.google.com/billing/linkedaccount?project=${PROJECT_ID}"
    exit 1
  fi

  local VM_EXISTS=0
  if gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" >/dev/null 2>&1; then
    VM_EXISTS=1
    echo "ℹ️  偵測到主機 ${VM_NAME}（${ZONE}）已存在，將保留既有資料並安全補齊／更新容器。"
  fi

  echo "📦 [1/4] 確保本程式所需的 HTTP/HTTPS 防火牆規則（80, 443；3001 不對外）..."
  gcloud compute firewall-rules describe allow-http >/dev/null 2>&1 || \
    gcloud compute firewall-rules create allow-http --allow=tcp:80 --target-tags=http-server --quiet
  gcloud compute firewall-rules describe allow-https >/dev/null 2>&1 || \
    gcloud compute firewall-rules create allow-https --allow=tcp:443 --target-tags=https-server --quiet

  if [ "${VM_EXISTS}" -eq 0 ]; then
    local STARTUP_FILE
    STARTUP_FILE="$(mktemp)"
    trap 'rm -f "${STARTUP_FILE:-}"' EXIT

    # Password-free boot script: installs swap/Docker/Caddy and refreshes Caddyfile on every boot
    # (so ephemeral IP changes after stop/start still keep HTTPS working automatically).
    cat > "${STARTUP_FILE}" <<'BOOTEOF'
#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

STATUS_FILE="/run/whatschedule-init.status"
LOG_FILE="/var/log/whatschedule-init.log"
exec >>"${LOG_FILE}" 2>&1
set_status() { printf '%s\n' "$1" > "${STATUS_FILE}"; }
trap 'set_status "FAILED:line_${LINENO}"' ERR

set_status "INIT_SWAP"
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v docker >/dev/null 2>&1; then
  set_status "INSTALL_DOCKER"
  curl -fsSL https://get.docker.com | sh
fi
if ! command -v caddy >/dev/null 2>&1; then
  set_status "INSTALL_CADDY"
  apt-get update -y && apt-get install -y caddy
fi

set_status "CONFIGURE_CADDY"
mkdir -p /opt/whatschedule/data
PUBLIC_IP="$(curl -fsS -H 'Metadata-Flavor: Google' http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)"
cat > /etc/caddy/Caddyfile <<CADDY
${PUBLIC_IP}.sslip.io {
  reverse_proxy 127.0.0.1:3001
}
CADDY
systemctl enable caddy
systemctl restart caddy
set_status "READY"
BOOTEOF

    echo "🖥️  [2/4] 建立免費規格 e2-micro 主機（${ZONE}，30GB 標準磁碟）..."
    gcloud compute instances create "${VM_NAME}" \
      --zone="${ZONE}" \
      --machine-type=e2-micro \
      --boot-disk-size=30GB \
      --boot-disk-type=pd-standard \
      --image-family=ubuntu-2404-lts-amd64 \
      --image-project=ubuntu-os-cloud \
      --tags=http-server,https-server \
      --metadata-from-file="startup-script=${STARTUP_FILE}" \
      --quiet
  else
    echo "🖥️  [2/4] 沿用既有主機 ${VM_NAME}（不重建、不刪資料）..."
  fi

  # Pre-generate passphrase-free SSH key for first-time Cloud Shell users to avoid interactive prompts
  if [ ! -f "${HOME}/.ssh/google_compute_engine" ]; then
    mkdir -p "${HOME}/.ssh" && chmod 700 "${HOME}/.ssh"
    ssh-keygen -t rsa -N "" -f "${HOME}/.ssh/google_compute_engine" -q || true
  fi

  echo "⏳ [3/4] 等待主機 SSH 與 Docker／Caddy 初始化完成（最多 ${SSH_TIMEOUT_SEC} 秒）..."
  local START_TS
  START_TS="$(date +%s)"
  local DEADLINE=$(( START_TS + SSH_TIMEOUT_SEC ))
  local READY=0
  local LAST_STATUS=""
  while [ "$(date +%s)" -lt "${DEADLINE}" ]; do
    local ELAPSED=$(( $(date +%s) - START_TS ))
    local SSH_OUT=""
    local SSH_RC=0
    SSH_OUT="$(gcloud compute ssh "${VM_NAME}" --zone="${ZONE}" --quiet \
      --ssh-flag="-o BatchMode=yes" --ssh-flag="-o ConnectTimeout=10" \
      --command='
        if [ -f /run/whatschedule-init.status ]; then
          cat /run/whatschedule-init.status
        elif command -v docker >/dev/null 2>&1 && command -v caddy >/dev/null 2>&1; then
          echo READY
        else
          D=0; C=0
          command -v docker >/dev/null 2>&1 && D=1
          command -v caddy >/dev/null 2>&1 && C=1
          echo "WAITING:docker=${D},caddy=${C}"
        fi
      ' </dev/null 2>&1)" || SSH_RC=$?

    if [ "${SSH_RC}" -eq 0 ]; then
      local STATUS_LINE
      STATUS_LINE="$(printf '%s\n' "${SSH_OUT}" | awk 'NF{line=$0} END{print line}')"
      if [ -z "${STATUS_LINE}" ] || [ "${STATUS_LINE}" = "READY" ]; then
        READY=1
        echo "   ✅ [${ELAPSED}s] SSH 與 Docker／Caddy 初始化完成！"
        break
      fi
      if [[ "${STATUS_LINE}" == FAILED:* ]]; then
        echo "❌ [${ELAPSED}s] 主機開機初始化失敗（${STATUS_LINE}），以下為最後 20 行安裝紀錄："
        gcloud compute ssh "${VM_NAME}" --zone="${ZONE}" --quiet \
          --ssh-flag="-o BatchMode=yes" --ssh-flag="-o ConnectTimeout=10" \
          --command="sudo tail -n 20 /var/log/whatschedule-init.log 2>/dev/null || true" </dev/null || true
        exit 1
      fi
      local HUMAN_STAGE="${STATUS_LINE}"
      case "${STATUS_LINE}" in
        INIT_SWAP) HUMAN_STAGE="建立 1GB Swap 記憶體中" ;;
        INSTALL_DOCKER) HUMAN_STAGE="安裝 Docker 中（e2-micro 約需 1～2 分鐘）" ;;
        INSTALL_CADDY) HUMAN_STAGE="安裝 Caddy 自動 HTTPS 中" ;;
        CONFIGURE_CADDY) HUMAN_STAGE="設定 HTTPS 反向代理中" ;;
        WAITING:*) HUMAN_STAGE="等待安裝完成（${STATUS_LINE#WAITING:}）" ;;
      esac
      LAST_STATUS="SSH 已連線 — ${HUMAN_STAGE}"
      echo "   ⏳ [${ELAPSED}s] ${LAST_STATUS}"
    else
      local ERR_HINT
      ERR_HINT="$(printf '%s\n' "${SSH_OUT}" | grep -iE 'error|denied|refused|timed out|passphrase|could not|failed' | tail -n 1 || true)"
      if [ -z "${ERR_HINT}" ]; then
        ERR_HINT="$(printf '%s\n' "${SSH_OUT}" | awk 'NF{line=$0} END{print line}')"
      fi
      LAST_STATUS="SSH 尚未就緒（${ERR_HINT:-連線重試中}）"
      echo "   ⏳ [${ELAPSED}s] ${LAST_STATUS}"
      if printf '%s' "${SSH_OUT}" | grep -qiE 'passphrase|Permission denied'; then
        echo "   💡 提示：若既有的 ~/.ssh/google_compute_engine 金鑰設有密碼或權限異常，請檢查金鑰後再重跑。"
      fi
    fi
    sleep 5
  done

  if [ "${READY}" -ne 1 ]; then
    echo "⚠️  等待逾時（最後狀態：${LAST_STATUS:-未知}）。"
    echo "👉 請稍候 1 分鐘後直接重新執行：bash gcp-docker-deploy.sh（安全冪等，不會重建主機）。"
    echo "👉 若需查看主機開機紀錄，可執行：gcloud compute instances get-serial-port-output ${VM_NAME} --zone=${ZONE} | tail -n 40"
    exit 1
  fi

  echo "🐳 [4/4] 檢查遠端 .env 設定並啟動 WhatSchedule 容器..."
  local HAS_REMOTE_ENV=0
  if gcloud compute ssh "${VM_NAME}" --zone="${ZONE}" --quiet \
    --command="sudo test -s /opt/whatschedule/.env" </dev/null >/dev/null 2>&1; then
    HAS_REMOTE_ENV=1
  fi

  if [ "${HAS_REMOTE_ENV}" -eq 0 ] || [ -n "${OWNER_PASSWORD}" ]; then
    if [ -z "${OWNER_PASSWORD}" ]; then
      if [ -r /dev/tty ]; then
        read -r -s -p "請設定擁有者登入密碼（至少 8 碼）：" OWNER_PASSWORD < /dev/tty
        echo "" > /dev/tty
      else
        echo "❌ 遠端尚未建立 .env 且無法讀取終端密碼，請改用：OWNER_PASSWORD='你的密碼' bash gcp-docker-deploy.sh"
        exit 1
      fi
    fi
    if [ "${#OWNER_PASSWORD}" -lt 8 ]; then
      echo "❌ 密碼長度至少需 8 碼，請重新執行。"
      exit 1
    fi
    case "${OWNER_PASSWORD}" in
      *$'\n'*|*$'\r'*)
        echo "❌ 密碼不可包含換行字元，請重新設定。"
        exit 1
        ;;
    esac

    # Atomically write literal KEY=VALUE lines over SSH stdin via temp file + chmod 600 + mv
    printf 'PORT=3001\nWHATSCHEDULE_DATA_DIR=/app/data\nSINGLE_OWNER_MODE=true\nOWNER_USERNAME=%s\nOWNER_PASSWORD=%s\nTIMEZONE=%s\n' \
      "${OWNER_USERNAME}" "${OWNER_PASSWORD}" "${TIMEZONE}" | \
      gcloud compute ssh "${VM_NAME}" --zone="${ZONE}" --quiet \
        --command="sudo mkdir -p /opt/whatschedule/data && sudo tee /opt/whatschedule/.env.tmp >/dev/null && sudo chmod 600 /opt/whatschedule/.env.tmp && sudo mv /opt/whatschedule/.env.tmp /opt/whatschedule/.env"
  fi

  gcloud compute ssh "${VM_NAME}" --zone="${ZONE}" --quiet --command="
    set -euo pipefail
    sudo docker pull '${IMAGE}'
    sudo docker rm -f whatschedule 2>/dev/null || true
    sudo docker run -d \
      --name whatschedule \
      --restart unless-stopped \
      -p 127.0.0.1:3001:3001 \
      -v /opt/whatschedule/data:/app/data \
      --env-file /opt/whatschedule/.env \
      '${IMAGE}'
  " </dev/null

  local IP
  IP="$(gcloud compute instances describe "${VM_NAME}" --zone="${ZONE}" --format='get(networkInterfaces[0].accessConfigs[0].natIP)')"
  echo ""
  echo "✅ 部署完成！專屬 HTTPS 網址："
  echo "🌐 https://${IP}.sslip.io"
  if [ "${VM_EXISTS}" -eq 0 ]; then
    echo "👤 帳號：${OWNER_USERNAME}（密碼為你剛剛輸入的密碼）"
  fi
  echo "💡 日後如需更新映像版本，只需重新執行一次 bash gcp-docker-deploy.sh（會保留所有資料）。"
}

main "$@"
