import { LogOut, Plug, PlugZap, Send, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import type { WhatsAppStatus } from '../types';

interface Props {
  status: WhatsAppStatus;
  onStatusChange: (status: WhatsAppStatus) => void;
}

export function WhatsAppPanel({ status, onStatusChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  const runAction = async (fn: () => Promise<WhatsAppStatus>) => {
    setBusy(true);
    setTestMsg(null);
    try {
      const next = await fn();
      onStatusChange(next);
    } finally {
      setBusy(false);
    }
  };

  const handleTestSend = async () => {
    setBusy(true);
    setTestMsg(null);
    try {
      await api.testWhatsApp();
      setTestMsg('✅ 已發送測試訊息到你的 WhatsApp「傳訊息給自己」聊天室！');
    } catch (err) {
      setTestMsg(`⚠️ ${err instanceof Error ? err.message : '發送失敗'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="panel-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Smartphone size={17} color="#16a34a" />
          WhatsApp 連線狀態
        </span>
        <span className={`badge ${status.state === 'connected' ? 'whatsapp' : ''}`}>
          {status.state === 'connected'
            ? '已連線'
            : status.state === 'qr'
              ? '請掃描 QR'
              : status.state === 'connecting'
                ? '連線中...'
                : '未連線'}
        </span>
      </div>

      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {status.lastError && (
          <div style={{ fontSize: 12.5, color: '#b91c1c', background: '#fef2f2', padding: 8, borderRadius: 8 }}>
            {status.lastError}
          </div>
        )}

        {status.state === 'qr' && status.qrDataUrl && (
          <div className="qr-box">
            <img src={status.qrDataUrl} alt="WhatsApp QR Code" />
            <div style={{ fontSize: 12.5, color: '#475569' }}>
              打開手機 WhatsApp → 設定 → <strong>已連結的裝置</strong> → 連結裝置，掃描此 QR Code
            </div>
          </div>
        )}

        {status.state === 'connected' && (
          <div style={{ fontSize: 13.5, color: '#166534', background: '#f0fdf4', padding: 10, borderRadius: 8 }}>
            <div>
              <strong>帳號：</strong>
              {status.userName || '已登入'} {status.phoneNumber ? `(+${status.phoneNumber})` : ''}
            </div>
            <div style={{ fontSize: 12.5, marginTop: 4, color: '#15803d' }}>
              直接在手機 WhatsApp 的「傳訊息給自己」聊天室打字，就能安排、修改或查詢行程！
            </div>
          </div>
        )}

        {status.state === 'disconnected' && (
          <div style={{ fontSize: 13, color: '#64748b' }}>
            點擊下方按鈕產生 QR Code，連結你的個人 WhatsApp 帳號。預設僅監聽「自己傳給自己」的訊息，不會打擾其他人。
          </div>
        )}

        {testMsg && (
          <div style={{ fontSize: 12.5, color: testMsg.startsWith('✅') ? '#15803d' : '#b91c1c' }}>
            {testMsg}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {status.state === 'disconnected' ? (
            <button
              className="btn btn-wa btn-sm"
              disabled={busy}
              onClick={() => runAction(api.connectWhatsApp)}
            >
              <PlugZap size={15} /> 連結 WhatsApp
            </button>
          ) : (
            <>
              {status.state === 'connected' && (
                <button
                  className="btn btn-wa btn-sm"
                  disabled={busy}
                  onClick={handleTestSend}
                >
                  <Send size={14} /> 發送測試訊息
                </button>
              )}
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => runAction(api.disconnectWhatsApp)}
              >
                <Plug size={15} /> 暫時中斷
              </button>
              <button
                className="btn btn-danger btn-sm"
                disabled={busy}
                onClick={() => runAction(api.logoutWhatsApp)}
              >
                <LogOut size={15} /> 登出裝置
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
