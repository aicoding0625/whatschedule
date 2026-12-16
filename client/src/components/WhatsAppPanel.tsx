import { Check, Copy, KeyRound, LogOut, Plug, PlugZap, QrCode, Send, Settings, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { WhatsAppStatus } from '../types';

interface Props {
  status: WhatsAppStatus;
  onStatusChange: (status: WhatsAppStatus) => void;
  onOpenSettings?: () => void;
}

export function WhatsAppPanel({ status, onStatusChange, onOpenSettings }: Props) {
  const [mode, setMode] = useState<'pairing' | 'qr'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'pairing' : 'qr'
  );
  const [phoneInput, setPhoneInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pairErr, setPairErr] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const cooldownRemain =
    status.pairingCooldownUntil && status.pairingCooldownUntil > nowMs
      ? Math.ceil((status.pairingCooldownUntil - nowMs) / 1000)
      : 0;

  useEffect(() => {
    if (!status.pairingCooldownUntil || status.pairingCooldownUntil <= Date.now()) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status.pairingCooldownUntil]);

  // If server already has an active pairingCode (e.g. after returning from WhatsApp app), keep pairing view visible
  useEffect(() => {
    if (status.pairingCode) {
      setMode('pairing');
    }
  }, [status.pairingCode]);

  const runAction = async (fn: () => Promise<WhatsAppStatus>) => {
    setBusy(true);
    setTestMsg(null);
    setPairErr(null);
    try {
      const next = await fn();
      onStatusChange(next);
    } catch (err) {
      setPairErr(err instanceof Error ? err.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestPairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setPairErr(null);
    setTestMsg(null);
    try {
      const next = await api.requestWhatsAppPairingCode(phoneInput);
      onStatusChange(next);
      setNowMs(Date.now());
    } catch (err) {
      setPairErr(err instanceof Error ? err.message : '無法產生配對碼');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPairingCode = async () => {
    if (!status.pairingCode) return;
    try {
      await navigator.clipboard.writeText(status.pairingCode.replace(/-/g, ''));
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // ignore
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
            : status.pairingCode
              ? '等待輸入 8 碼'
              : status.state === 'qr'
                ? '請掃描 QR'
                : status.state === 'connecting'
                  ? '連線中...'
                  : '未連線'}
        </span>
      </div>

      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(status.lastError || pairErr) && (
          <div style={{ fontSize: 12.5, color: '#b91c1c', background: '#fef2f2', padding: 8, borderRadius: 8 }}>
            {pairErr || status.lastError}
          </div>
        )}

        {status.state !== 'connected' && (
          <div className="auth-tabs" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={`auth-tab ${mode === 'pairing' ? 'active' : ''}`}
              onClick={() => {
                setMode('pairing');
                setPairErr(null);
              }}
            >
              <KeyRound size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
              單支手機 8 碼配對
            </button>
            <button
              type="button"
              className={`auth-tab ${mode === 'qr' ? 'active' : ''}`}
              onClick={() => {
                setMode('qr');
                setPairErr(null);
              }}
            >
              <QrCode size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
              掃描 QR Code
            </button>
          </div>
        )}

        {status.state !== 'connected' && mode === 'pairing' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {status.pairingCode ? (
              <div
                style={{
                  background: '#f0fdf4',
                  border: '1px solid #86efac',
                  borderRadius: 12,
                  padding: '14px 12px',
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 12.5, color: '#166534', fontWeight: 600 }}>
                  你的專屬 8 位配對碼（切到 WhatsApp 輸入，本頁重整不會換碼）
                </div>
                <div
                  style={{
                    fontSize: 28,
                    fontWeight: 800,
                    letterSpacing: 4,
                    color: '#0f172a',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                >
                  {status.pairingCode}
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-wa btn-sm"
                    onClick={handleCopyPairingCode}
                  >
                    {copiedCode ? <Check size={14} /> : <Copy size={14} />}
                    {copiedCode ? '已複製 8 碼' : '一鍵複製配對碼'}
                  </button>
                </div>
                <div style={{ fontSize: 12, color: '#15803d', lineHeight: 1.5, textAlign: 'left' }}>
                  1. 打開手機 WhatsApp → 設定 → <strong>已連結的裝置</strong> → 連結裝置
                  <br />
                  2. 點擊底部「<strong>改用電話號碼連結</strong>」
                  <br />
                  3. 貼上上方 8 位配對碼即可完成連線
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.5 }}>
                手上只有一支手機時，直接輸入你的 WhatsApp 電話號碼取得 8 位配對碼，無需掃描 QR Code。
              </div>
            )}

            <form onSubmit={handleRequestPairingCode} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="field" style={{ margin: 0 }}>
                <label>WhatsApp 手機號碼（含國碼，不加 + 與開頭 0）</label>
                <input
                  type="tel"
                  inputMode="numeric"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="例如：85291234567 或 886912345678"
                  required
                />
              </div>
              <button
                type="submit"
                className="btn btn-wa btn-sm"
                disabled={busy || cooldownRemain > 0 || !phoneInput.trim()}
              >
                <KeyRound size={14} />{' '}
                {busy
                  ? '產生配對碼中...'
                  : cooldownRemain > 0
                    ? `重新產生（${cooldownRemain} 秒後可用）`
                    : status.pairingCode
                      ? '重新產生配對碼'
                      : '取得 8 碼配對碼'}
              </button>
            </form>
          </div>
        )}

        {status.state !== 'connected' && mode === 'qr' && (
          <>
            {status.state === 'qr' && status.qrDataUrl ? (
              <div className="qr-box">
                <img src={status.qrDataUrl} alt="WhatsApp QR Code" />
                <div style={{ fontSize: 12.5, color: '#475569' }}>
                  打開手機 WhatsApp → 設定 → <strong>已連結的裝置</strong> → 連結裝置，掃描此 QR Code
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 13, color: '#64748b' }}>
                點擊下方按鈕產生 QR Code（若只有一支手機，請切回上方「單支手機 8 碼配對」）。
              </div>
            )}
          </>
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

        {testMsg && (
          <div style={{ fontSize: 12.5, color: testMsg.startsWith('✅') ? '#15803d' : '#b91c1c' }}>
            {testMsg}
          </div>
        )}

        <div style={{ display: 'flex', gap: 6, flexWrap: 'nowrap', alignItems: 'center' }}>
          {onOpenSettings && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: '5px 8px', fontSize: 12, whiteSpace: 'nowrap' }}
              onClick={onOpenSettings}
            >
              <Settings size={13} /> 設定
            </button>
          )}
          {status.state === 'disconnected' ? (
            mode === 'qr' && (
              <button
                className="btn btn-wa btn-sm"
                style={{ padding: '5px 10px', fontSize: 12, whiteSpace: 'nowrap' }}
                disabled={busy}
                onClick={() => runAction(api.connectWhatsApp)}
              >
                <PlugZap size={14} /> 產生 QR Code
              </button>
            )
          ) : (
            <>
              {status.state === 'connected' && (
                <button
                  className="btn btn-wa btn-sm"
                  style={{ padding: '5px 8px', fontSize: 12, whiteSpace: 'nowrap' }}
                  disabled={busy}
                  onClick={handleTestSend}
                >
                  <Send size={13} /> 測試
                </button>
              )}
              <button
                className="btn btn-sm"
                style={{ padding: '5px 8px', fontSize: 12, whiteSpace: 'nowrap' }}
                disabled={busy}
                onClick={() => runAction(api.disconnectWhatsApp)}
              >
                <Plug size={13} /> 中斷
              </button>
              <button
                className="btn btn-danger btn-sm"
                style={{ padding: '5px 8px', fontSize: 12, whiteSpace: 'nowrap' }}
                disabled={busy}
                onClick={() => runAction(api.logoutWhatsApp)}
              >
                <LogOut size={13} /> 登出
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
