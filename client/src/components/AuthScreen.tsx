import { AlertTriangle, CalendarDays, KeyRound, Lock, ShieldCheck, User as UserIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AuthConfig, User } from '../types';

interface Props {
  onAuthed: (user: User) => void;
}

const getPasswordRules = (pwd: string) => [
  { label: '至少 8 字元', ok: pwd.length >= 8 },
  { label: '大寫英文', ok: /[A-Z]/.test(pwd) },
  { label: '小寫英文', ok: /[a-z]/.test(pwd) },
  { label: '數字', ok: /[0-9]/.test(pwd) },
  { label: '符號', ok: /[^A-Za-z0-9]/.test(pwd) },
];

export function AuthScreen({ onAuthed }: Props) {
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSentMsg, setOtpSentMsg] = useState<string | null>(null);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [displayName, setDisplayName] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [otpCooldown]);

  useEffect(() => {
    api
      .getAuthConfig()
      .then((cfg) => {
        setAuthConfig(cfg);
        if (cfg.firstTimeSetup) {
          setMode('register');
          setUsername((prev) => prev || cfg.defaultUsername || 'ws');
        } else if (!cfg.registrationOpen) {
          setMode('login');
        }
      })
      .catch(() => {});
  }, []);

  const registrationOpen = authConfig ? authConfig.registrationOpen : false;
  const setupRequired = Boolean(authConfig?.setupRequired);
  const firstTimeSetup = Boolean(authConfig?.firstTimeSetup);
  const singleOwnerMode = authConfig ? authConfig.singleOwnerMode : true;

  const handleSendOtp = async () => {
    if (!singleOwnerMode && !username.trim()) {
      setError('請先輸入你的帳號名稱');
      return;
    }
    setError(null);
    setOtpSentMsg(null);
    setOtpBusy(true);
    try {
      const res = await api.requestPasswordResetOtp(singleOwnerMode ? '' : username.trim());
      setOtpSentMsg(res.message || '驗證碼已發送到你的 WhatsApp 聊天室（5 分鐘內有效）');
      setOtpCooldown(res.cooldownSec || 60);
    } catch (err) {
      setError(err instanceof Error ? err.message : '發送驗證碼失敗');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'forgot') {
      if (password !== confirmPassword) {
        setError('兩次輸入的新密碼不一致');
        return;
      }
      setLoading(true);
      try {
        const user = await api.resetPasswordWithOtp({
          username: singleOwnerMode ? '' : username.trim(),
          otp: otp.trim(),
          newPassword: password,
        });
        onAuthed(user);
      } catch (err) {
        setError(err instanceof Error ? err.message : '重設密碼失敗');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'register' && password !== confirmPassword) {
      setError('兩次輸入的密碼不一致');
      return;
    }

    setLoading(true);
    try {
      const user =
        mode === 'login'
          ? await api.login({ username: singleOwnerMode ? '' : username, password })
          : await api.register({
              username: singleOwnerMode ? (authConfig?.defaultUsername || 'ws') : username,
              password,
              displayName,
              ...(authConfig?.requiresSetupCode ? { setupCode } : {}),
            });
      onAuthed(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失敗');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="card auth-card">
        <div className="auth-brand">
          <div className="brand-icon" style={{ width: 44, height: 44 }}>
            <CalendarDays size={24} />
          </div>
          <div>
            <div style={{ fontSize: 20, fontWeight: 800 }}>WhatSchedule</div>
            <div style={{ fontSize: 13, color: '#64748b' }}>
              個人專屬 WhatsApp AI 行事曆
            </div>
          </div>
        </div>

        {setupRequired ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 13,
              color: '#92400e',
              background: '#fef3c7',
              border: '1px solid #f59e0b',
              borderRadius: 10,
              padding: '12px 14px',
              lineHeight: 1.55,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
              <AlertTriangle size={16} /> 尚未完成擁有者初始化（已自動鎖定公開註冊）
            </div>
            <div>
              為防止陌生人搶先註冊，請前往部署平台（Zeabur／Railway／Docker）的環境變數設定：
            </div>
            <div>
              • <code>OWNER_PASSWORD</code>（至少 8 碼，推薦）或 <code>SETUP_CODE</code>
            </div>
            <div>儲存並重新部署容器後，即可在此直接登入。</div>
          </div>
        ) : firstTimeSetup ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              fontSize: 13,
              color: '#1e40af',
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: 10,
              padding: '10px 12px',
              lineHeight: 1.5,
            }}
          >
            <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>歡迎首次啟用 WhatSchedule！</strong>
              <br />
              請設定您的專屬登入密碼，完成後系統將自動鎖定公開註冊。
            </div>
          </div>
        ) : registrationOpen ? (
          <div className="auth-tabs">
            <button
              type="button"
              className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              登入帳號
            </button>
            <button
              type="button"
              className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
            >
              首次建立擁有者
            </button>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12.5,
              color: '#166534',
              background: '#f0fdf4',
              border: '1px solid #bbf7d0',
              borderRadius: 10,
              padding: '8px 12px',
            }}
          >
            <ShieldCheck size={15} />
            單一擁有者模式・公開註冊已鎖定
          </div>
        )}

        {!setupRequired && (
        <form onSubmit={handleSubmit} className="auth-form">
          {error && <div className="auth-error">{error}</div>}

          {!singleOwnerMode && (
            <div className="field">
              <label>
                <UserIcon size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                帳號
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如：ws（2~32 字元英數）"
                autoComplete="username"
                required
              />
            </div>
          )}

          {mode === 'register' && !firstTimeSetup && (
            <div className="field">
              <label>顯示名稱（選填）</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例如：Wayne"
              />
            </div>
          )}

          {mode === 'register' && authConfig?.requiresSetupCode && (
            <div className="field">
              <label>
                <KeyRound size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                Setup Code（初始化碼）
              </label>
              <input
                type="password"
                value={setupCode}
                onChange={(e) => setSetupCode(e.target.value)}
                placeholder="請輸入伺服器設定的 SETUP_CODE"
                required
              />
            </div>
          )}

          {mode === 'forgot' && (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-wa btn-sm"
                  disabled={otpBusy || otpCooldown > 0 || (!singleOwnerMode && !username.trim())}
                  onClick={handleSendOtp}
                >
                  {otpBusy
                    ? '發送中...'
                    : otpCooldown > 0
                      ? `重新發送（${otpCooldown} 秒）`
                      : '發送 WhatsApp 驗證碼'}
                </button>
              </div>
              {otpSentMsg && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: '#166534',
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    borderRadius: 8,
                    padding: '8px 10px',
                  }}
                >
                  {otpSentMsg}
                </div>
              )}
              <div className="field">
                <label>
                  <KeyRound size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                  6 位數 WhatsApp 驗證碼
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="請輸入收到的 6 位數驗證碼"
                  required
                />
              </div>
            </>
          )}

          <div className="field">
            <label>
              <Lock size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
              {mode === 'forgot' ? '新密碼' : '密碼'}
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'login' ? '請輸入密碼' : '至少 8 碼，含大小寫英文、數字與符號'}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
            />
            {(mode === 'register' || mode === 'forgot') && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {getPasswordRules(password).map((r) => (
                  <span
                    key={r.label}
                    style={{
                      fontSize: 11.5,
                      padding: '2px 7px',
                      borderRadius: 999,
                      background: r.ok ? '#dcfce7' : '#f1f5f9',
                      color: r.ok ? '#15803d' : '#64748b',
                      fontWeight: r.ok ? 600 : 400,
                    }}
                  >
                    {r.ok ? '✓' : '○'} {r.label}
                  </span>
                ))}
              </div>
            )}
          </div>

          {(mode === 'forgot' || mode === 'register') && (
            <div className="field">
              <label>
                <Lock size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                {mode === 'forgot' ? '再次輸入新密碼' : '再次輸入密碼'}
              </label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={mode === 'forgot' ? '請再次輸入新密碼' : '請再次輸入密碼'}
                autoComplete="new-password"
                required
              />
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', padding: 10 }}
            disabled={
              loading ||
              (mode === 'forgot' &&
                (otp.length !== 6 ||
                  !getPasswordRules(password).every((r) => r.ok) ||
                  password !== confirmPassword)) ||
              (mode === 'register' &&
                (!getPasswordRules(password).every((r) => r.ok) || password !== confirmPassword))
            }
          >
            {loading
              ? '處理中...'
              : mode === 'login'
                ? '登入'
                : mode === 'forgot'
                  ? '重設密碼並登入'
                  : firstTimeSetup
                    ? '設定密碼並開始使用'
                    : '建立帳號並登入'}
          </button>

          {mode === 'login' && (
            <div style={{ textAlign: 'center', marginTop: 4 }}>
              <button
                type="button"
                onClick={() => {
                  setMode('forgot');
                  setError(null);
                  setOtpSentMsg(null);
                  setPassword('');
                  setConfirmPassword('');
                  setOtp('');
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#2563eb',
                  fontSize: 13,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                忘記密碼？透過 WhatsApp 驗證碼重設
              </button>
            </div>
          )}

          {mode === 'forgot' && (
            <div style={{ textAlign: 'center', marginTop: 4 }}>
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setOtpSentMsg(null);
                  setPassword('');
                  setConfirmPassword('');
                  setOtp('');
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#64748b',
                  fontSize: 13,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                返回登入
              </button>
            </div>
          )}
        </form>
        )}

        <div className="auth-footer" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>本實例為個人自架環境，資料與憑證完全保存在你自己的主機中。</div>
        </div>
      </div>
    </div>
  );
}
