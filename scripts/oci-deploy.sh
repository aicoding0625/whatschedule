#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Wtscheduler — Oracle Cloud Always Free (VM.Standard.E2.1.Micro) Installer
# Runs inside Oracle Cloud Shell (https://cloud.oracle.com -> top-right >_ icon)
# ==============================================================================

SOURCE_HOST="${WTSCHEDULER_SOURCE_HOST:-https://wtscheduler.aicoding0625.com}"
VM_NAME="${WTSCHEDULER_VM_NAME:-wtscheduler-vm}"
SHAPE="VM.Standard.E2.1.Micro"

echo ""
echo "============================================================"
echo "  🚀 Wtscheduler — Oracle Cloud 永久免費主機一鍵安裝"
echo "============================================================"
echo "  • 機型：${SHAPE} (Always Free 永久免費規格)"
echo "  • 來源：${SOURCE_HOST}"
echo "============================================================"
echo ""

if ! command -v oci >/dev/null 2>&1; then
  echo "❌ 找不到 oci 指令，請登入 https://cloud.oracle.com 並點擊右上角「>_」開啟 Oracle Cloud Shell 執行。"
  exit 1
fi

COMPARTMENT_ID="${OCI_TENANCY:-}"
if [ -z "${COMPARTMENT_ID}" ]; then
  COMPARTMENT_ID="$(oci iam compartment list --compartment-id-in-subtree true --all --query 'data[0]."compartment-id"' --raw-output 2>/dev/null || true)"
fi
if [ -z "${COMPARTMENT_ID}" ]; then
  echo "❌ 無法取得 Compartment OCID，請確認已登入 Oracle Cloud Shell。"
  exit 1
fi
echo "✅ Compartment: ${COMPARTMENT_ID:0:28}..."

AD_LIST="$(oci iam availability-domain list --compartment-id "${COMPARTMENT_ID}" --query 'data[*].name' --raw-output | tr -d '[]",' | xargs)"
echo "✅ Availability Domains: ${AD_LIST}"

# 1. Reuse existing VCN/Subnet or create a fresh public VCN + Subnet + IGW + Route + Security List
VCN_ID="$(oci network vcn list --compartment-id "${COMPARTMENT_ID}" --display-name "wtscheduler-vcn" --query 'data[0].id' --raw-output 2>/dev/null || true)"
if [ -z "${VCN_ID}" ] || [ "${VCN_ID}" = "null" ]; then
  echo "🌐 建立專屬網路 (wtscheduler-vcn)..."
  VCN_ID="$(oci network vcn create \
    --compartment-id "${COMPARTMENT_ID}" \
    --cidr-block "10.0.0.0/16" \
    --display-name "wtscheduler-vcn" \
    --dns-label "wtsched" \
    --query 'data.id' --raw-output)"
fi

IGW_ID="$(oci network internet-gateway list --compartment-id "${COMPARTMENT_ID}" --vcn-id "${VCN_ID}" --query 'data[0].id' --raw-output 2>/dev/null || true)"
if [ -z "${IGW_ID}" ] || [ "${IGW_ID}" = "null" ]; then
  echo "🌐 建立網際網路閘道 (Internet Gateway)..."
  IGW_ID="$(oci network internet-gateway create \
    --compartment-id "${COMPARTMENT_ID}" \
    --vcn-id "${VCN_ID}" \
    --is-enabled true \
    --display-name "wtscheduler-igw" \
    --query 'data.id' --raw-output)"
fi

RT_ID="$(oci network route-table list --compartment-id "${COMPARTMENT_ID}" --vcn-id "${VCN_ID}" --query 'data[0].id' --raw-output)"
oci network route-table update \
  --rt-id "${RT_ID}" \
  --route-rules "[{\"destination\":\"0.0.0.0/0\",\"destinationType\":\"CIDR_BLOCK\",\"networkEntityId\":\"${IGW_ID}\"}]" \
  --force >/dev/null

SL_ID="$(oci network security-list list --compartment-id "${COMPARTMENT_ID}" --vcn-id "${VCN_ID}" --query 'data[0].id' --raw-output)"
echo "🔥 開放防火牆埠 (TCP 22, 80, 443, 3001)..."
oci network security-list update \
  --security-list-id "${SL_ID}" \
  --egress-security-rules '[{"destination":"0.0.0.0/0","protocol":"all"}]' \
  --ingress-security-rules '[{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":22,"max":22}}},{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":80,"max":80}}},{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":443,"max":443}}},{"source":"0.0.0.0/0","protocol":"6","tcpOptions":{"destinationPortRange":{"min":3001,"max":3001}}}]' \
  --force >/dev/null

SUBNET_ID="$(oci network subnet list --compartment-id "${COMPARTMENT_ID}" --vcn-id "${VCN_ID}" --query 'data[0].id' --raw-output 2>/dev/null || true)"
if [ -z "${SUBNET_ID}" ] || [ "${SUBNET_ID}" = "null" ]; then
  echo "🌐 建立公開子網路 (wtscheduler-subnet)..."
  SUBNET_ID="$(oci network subnet create \
    --compartment-id "${COMPARTMENT_ID}" \
    --vcn-id "${VCN_ID}" \
    --cidr-block "10.0.1.0/24" \
    --display-name "wtscheduler-subnet" \
    --route-table-id "${RT_ID}" \
    --security-list-ids "[\"${SL_ID}\"]" \
    --query 'data.id' --raw-output)"
fi

# 2. Check existing instance or launch Always Free VM
INSTANCE_ID="$(oci compute instance list --compartment-id "${COMPARTMENT_ID}" --display-name "${VM_NAME}" --lifecycle-state RUNNING --query 'data[0].id' --raw-output 2>/dev/null || true)"

if [ -n "${INSTANCE_ID}" ] && [ "${INSTANCE_ID}" != "null" ]; then
  echo "ℹ️  主機 ${VM_NAME} 已存在且運行中，直接檢查服務狀態..."
else
  USER_DATA_FILE="$(mktemp)"
  cat > "${USER_DATA_FILE}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
curl -fsSL '${SOURCE_HOST}/install/vm-setup.sh' | bash
EOF

  launch_with_shape() {
    local try_shape="$1"
    local shape_config="$2"
    local try_ad="$3"

    local img_id
    img_id="$(oci compute image list \
      --compartment-id "${COMPARTMENT_ID}" \
      --operating-system "Canonical Ubuntu" \
      --operating-system-version "24.04" \
      --shape "${try_shape}" \
      --sort-by TIMECREATED --sort-order DESC \
      --query 'data[0].id' --raw-output 2>/dev/null || true)"
    if [ -z "${img_id}" ] || [ "${img_id}" = "null" ]; then
      img_id="$(oci compute image list \
        --compartment-id "${COMPARTMENT_ID}" \
        --operating-system "Canonical Ubuntu" \
        --shape "${try_shape}" \
        --sort-by TIMECREATED --sort-order DESC \
        --query 'data[0].id' --raw-output 2>/dev/null || true)"
    fi
    if [ -z "${img_id}" ] || [ "${img_id}" = "null" ]; then
      return 1
    fi

    echo "🖥️  嘗試建立永久免費主機 (${try_shape} @ ${try_ad})..."
    if [ -n "${shape_config}" ]; then
      INSTANCE_ID="$(oci compute instance launch \
        --compartment-id "${COMPARTMENT_ID}" \
        --availability-domain "${try_ad}" \
        --display-name "${VM_NAME}" \
        --shape "${try_shape}" \
        --shape-config "${shape_config}" \
        --image-id "${img_id}" \
        --subnet-id "${SUBNET_ID}" \
        --assign-public-ip true \
        --user-data-file "${USER_DATA_FILE}" \
        --wait-for-state RUNNING \
        --query 'data.id' --raw-output 2>&1)" && return 0
    else
      INSTANCE_ID="$(oci compute instance launch \
        --compartment-id "${COMPARTMENT_ID}" \
        --availability-domain "${try_ad}" \
        --display-name "${VM_NAME}" \
        --shape "${try_shape}" \
        --image-id "${img_id}" \
        --subnet-id "${SUBNET_ID}" \
        --assign-public-ip true \
        --user-data-file "${USER_DATA_FILE}" \
        --wait-for-state RUNNING \
        --query 'data.id' --raw-output 2>&1)" && return 0
    fi
    echo "   ⚠️  ${try_shape} @ ${try_ad} 暫時缺貨或失敗，嘗試下一個選項..."
    INSTANCE_ID=""
    return 1
  }

  LAUNCHED=0
  for AD in ${AD_LIST}; do
    if launch_with_shape "VM.Standard.E2.1.Micro" "" "${AD}"; then
      LAUNCHED=1
      break
    fi
    if launch_with_shape "VM.Standard.A1.Flex" '{"ocpus":1,"memoryInGBs":6}' "${AD}"; then
      LAUNCHED=1
      break
    fi
  done

  rm -f "${USER_DATA_FILE}"

  if [ "${LAUNCHED}" -ne 1 ] || [ -z "${INSTANCE_ID}" ]; then
    echo ""
    echo "❌ 此區域目前所有免費機型（E2.1.Micro 與 A1.Flex）皆暫時缺貨 (Out of host capacity)。"
    echo "👉 建議：稍後重試此指令，或在 Oracle 控制台升級為 Pay-As-You-Go（仍享 Always Free 免費額度，且優先配給庫存）。"
    exit 1
  fi
fi

PUBLIC_IP="$(oci compute instance list-vnics --instance-id "${INSTANCE_ID}" --query 'data[0]."public-ip"' --raw-output)"

echo ""
echo "⏳ 主機已建立 (${PUBLIC_IP})，正在自動等待服務安裝並上線（約 1～2 分鐘）..."
READY=0
for i in $(seq 1 48); do
  if curl -fsS --max-time 3 "http://${PUBLIC_IP}:3001/api/health" >/dev/null 2>&1; then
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
  echo "     https://${PUBLIC_IP}.sslip.io"
  echo ""
  echo "  📌 你的專屬行程＆待辦看板（適合釘選在 WhatsApp 群組）："
  echo "     https://${PUBLIC_IP}.sslip.io/board"
  echo ""
  echo "  （備用 HTTP 位址：http://${PUBLIC_IP}:3001）"
  echo "============================================================"
else
  echo "⚠️  等待超過 4 分鐘尚未偵測到 3001 埠回應，請稍等片刻再試開啟："
  echo "   http://${PUBLIC_IP}:3001"
fi
echo ""
