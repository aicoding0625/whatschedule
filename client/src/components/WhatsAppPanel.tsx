import { Check, Copy, KeyRound, LogOut, Plug, PlugZap, QrCode, Send, Settings, Smartphone, Stethoscope } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { COUNTRY_CODES, composePhone, formatPhone } from '../phone';
import type { WhatsAppDiagnosticsReport, WhatsAppStatus } from '../types';

interface Props {
  status: WhatsAppStatus;
  onStatusChange: (status: WhatsAppStatus) => void;
  onOpenSettings?: () => void;
}

function reportProblem(report: WhatsAppDiagnosticsReport): { level: string; title: string; advice: string } {
  if (!report.whatsappReachable && report.diagnosis.level !== 'ok') {
    return {
      level: 'problem',
      title: '伺服器連不到 WhatsApp',
      advice: '問題在伺服器網絡，不是你的手機或號碼。請稍後再試，或重新啟動部署。',
    };
  }
  return report.diagnosis;
}

function formatEvents(report: WhatsAppDiagnosticsReport): string[] {
  return report.diagnosis.events.map(
    (e) => `${new Date(e.at).toLocaleTimeString('zh-HK', { hour12: false })}  ${e.text}`
  );
}

function reportText(report: WhatsAppDiagnosticsReport): string {
  const { title, advice } = reportProblem(report);
  return [
    'WhatSchedule WhatsApp 檢查報告',
    `時間：${new Date().toLocaleString('zh-HK', { hour12: false })}`,
    `版本：${report.version?.slice(0, 7) ?? '未知'}`,
    `伺服器連到 WhatsApp：${report.whatsappReachable ? '正常' : '失敗'}`,
    `結果：${title}`,
    `建議：${advice}`,
    '記錄：',
    ...formatEvents(report),
  ].join('\n');
}

const REPORT_COLORS: Record<string, { color: string; background: string }> = {
  ok: { color: '#166534', background: '#f0fdf4' },
  info: { color: '#1e40af', background: '#eff6ff' },
  problem: { color: '#92400e', background: '#fffbeb' },
};

export function WhatsAppPanel({ status, onStatusChange, onOpenSettings }: Props) {
  const [mode, setMode] = useState<'pairing' | 'qr'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'pairing' : 'qr'
  );
  const [countryCode, setCountryCode] = useState('852');
  const [phoneInput, setPhoneInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pairErr, setPairErr] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [report, setReport] = useState<WhatsAppDiagnosticsReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const cooldownRemain =
    status.pairingCooldownUntil && status.pairingCooldownUntil > nowMs
      ? Math.ceil((status.pairingCooldownUntil - nowMs) / 1000)
      : 0;
  const expiresRemain = status.pairingExpiresAt
    ? Math.max(0, Math.ceil((status.pairingExpiresAt - nowMs) / 1000))
    : 0;

  const fullPhone = composePhone(countryCode, phoneInput);
  // The code only works for the number it was issued for, so hide it once another number is typed
  const codeIsForOtherPhone = Boolean(
    status.pairingCode && status.pairingPhone && fullPhone && fullPhone !== status.pairingPhone
  );

  useEffect(() => {
    const until = Math.max(status.pairingCooldownUntil ?? 0, status.pairingExpiresAt ?? 0);
    if (until <= Date.now()) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status.pairingCooldownUntil, status.pairingExpiresAt]);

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
      const next = await api.requestWhatsAppPairingCode(fullPhone);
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

  const handleCheck = async () => {
    setChecking(true);
    setPairErr(null);
    setCopiedReport(false);
    try {
      setReport(await api.checkWhatsApp());
    } catch (err) {
      setPairErr(err instanceof Error ? err.message : '檢查失敗');
    } finally {
      setChecking(false);
    }
  };

  const handleCopyReport = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(reportText(report));
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      setPairErr('無法自動複製，請直接截圖這份報告');
    }
  };

  const handleTestSend = async () => {
    setBusy(true);
    setTestMsg(null);
    try {
      await api.testWhatsApp();
      setTestMsg('✅ 已發送測試訊息到你的 WhatsApp（傳訊息給自己或指定群組）！');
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
            {codeIsForOtherPhone ? (
              <div style={{ fontSize: 12.5, color: '#92400e', background: '#fffbeb', padding: 10, borderRadius: 8 }}>
                號碼已更改，之前的配對碼只適用於 {formatPhone(status.pairingPhone!)}，請重新產生。
              </div>
            ) : status.pairingCode ? (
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
                {status.pairingPhone && (
                  <div style={{ fontSize: 12.5, color: '#166534' }}>
                    只適用於 <strong>{formatPhone(status.pairingPhone)}</strong>
                  </div>
                )}
                {status.pairingExpiresAt && (
                  <div style={{ fontSize: 12, color: expiresRemain > 30 ? '#15803d' : '#b91c1c' }}>
                    {expiresRemain > 0
                      ? `約 ${Math.floor(expiresRemain / 60)}:${String(expiresRemain % 60).padStart(2, '0')} 後失效`
                      : '配對碼可能已失效，請重新產生'}
                  </div>
                )}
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
                  <br />
                  如同時裝有 WhatsApp Business，請在上述號碼所屬的 app 輸入。
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.5 }}>
                手上只有一支手機時，直接輸入你的 WhatsApp 電話號碼取得 8 位配對碼，無需掃描 QR Code。
              </div>
            )}

            <form onSubmit={handleRequestPairingCode} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="field" style={{ margin: 0 }}>
                <label htmlFor="wa-country-code">WhatsApp 登記的手機號碼</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <select
                    id="wa-country-code"
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                    style={{ flex: '0 0 auto', width: 'auto' }}
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.label} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="手機號碼"
                    type="tel"
                    inputMode="numeric"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder={countryCode ? '手機號碼' : '國碼 + 手機號碼'}
                    style={{ flex: '1 1 0', minWidth: 0 }}
                    required
                  />
                </div>
                {fullPhone && <div className="field-hint">將使用 {formatPhone(fullPhone)} 產生配對碼</div>}
              </div>
              <button
                type="submit"
                className="btn btn-wa btn-sm"
                disabled={busy || cooldownRemain > 0 || !fullPhone}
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
              直接在 WhatsApp（傳訊息給自己或指定群組）打字或丟截圖，就能管理行程與待辦！
            </div>
          </div>
        )}

        {testMsg && (
          <div style={{ fontSize: 12.5, color: testMsg.startsWith('✅') ? '#15803d' : '#b91c1c' }}>
            {testMsg}
          </div>
        )}

        {report && (
          <div
            role="status"
            style={{ fontSize: 12.5, lineHeight: 1.5, padding: 10, borderRadius: 8, ...REPORT_COLORS[reportProblem(report).level] }}
          >
            <strong>{reportProblem(report).title}</strong>
            <div>{reportProblem(report).advice}</div>
            {report.diagnosis.events.length > 0 && (
              <div style={{ marginTop: 8, color: '#475569', maxHeight: 160, overflowY: 'auto' }}>
                {formatEvents(report).map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button type="button" className="btn btn-sm" onClick={handleCopyReport}>
                {copiedReport ? <Check size={14} /> : <Copy size={14} />} {copiedReport ? '已複製' : '複製報告'}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setReport(null)}>
                關閉
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {onOpenSettings && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ whiteSpace: 'nowrap' }}
              onClick={onOpenSettings}
            >
              <Settings size={14} /> 設定
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            style={{ whiteSpace: 'nowrap' }}
            disabled={checking}
            onClick={handleCheck}
          >
            <Stethoscope size={14} /> {checking ? '檢查中...' : '檢查'}
          </button>
          {status.state === 'disconnected' ? (
            mode === 'qr' && (
              <button
                className="btn btn-wa btn-sm"
                style={{ whiteSpace: 'nowrap' }}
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
                  style={{ whiteSpace: 'nowrap' }}
                  disabled={busy}
                  onClick={handleTestSend}
                >
                  <Send size={14} /> 測試
                </button>
              )}
              <button
                className="btn btn-sm"
                style={{ whiteSpace: 'nowrap' }}
                disabled={busy}
                onClick={() => runAction(api.disconnectWhatsApp)}
              >
                <Plug size={14} /> 中斷
              </button>
              <button
                className="btn btn-danger btn-sm"
                style={{ whiteSpace: 'nowrap' }}
                disabled={busy}
                onClick={() => runAction(api.logoutWhatsApp)}
              >
                <LogOut size={14} /> 登出
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
