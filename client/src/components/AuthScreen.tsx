import { AlertTriangle, CalendarDays, KeyRound, Lock, ShieldCheck, User as UserIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AuthConfig, User } from '../types';

interface Props {
  onAuthed: (user: User) => void;
}

export function AuthScreen({ onAuthed }: Props) {
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api
      .getAuthConfig()
      .then((cfg) => {
        setAuthConfig(cfg);
        if (!cfg.registrationOpen) setMode('login');
      })
      .catch(() => {});
  }, []);

  const registrationOpen = authConfig ? authConfig.registrationOpen : false;
  const setupRequired = Boolean(authConfig?.setupRequired);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const user =
        mode === 'login'
          ? await api.login({ username, password })
          : await api.register({
              username,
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

          <div className="field">
            <label>
              <UserIcon size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
              帳號
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如：wayne（3~32 字元英數）"
              autoComplete="username"
              required
            />
          </div>

          {mode === 'register' && (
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

          <div className="field">
            <label>
              <Lock size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
              密碼
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'register' ? '至少 8 個字元' : '請輸入密碼'}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
            />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: 10 }} disabled={loading}>
            {loading ? '處理中...' : mode === 'login' ? '登入' : '建立擁有者並登入'}
          </button>
        </form>
        )}

        <div className="auth-footer" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>本實例為個人自架環境，資料與憑證完全保存在你自己的主機中。</div>
        </div>
      </div>
    </div>
  );
}
