import {
  Bell,
  CalendarDays,
  Check,
  CheckCircle2,
  Cloud,
  LogOut,
  RefreshCw,
  Settings,
  Share2,
  Sparkles,
  User as UserIcon,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { AuthScreen } from './components/AuthScreen';
import { BoardView } from './components/BoardView';
import { SettingsModal, type SettingsSection } from './components/SettingsModal';
import { WhatsAppPanel } from './components/WhatsAppPanel';
import type { AppSettings, User, WhatsAppStatus } from './types';

const INITIAL_WA_STATUS: WhatsAppStatus = {
  state: 'disconnected',
  qrDataUrl: null,
  pairingCode: null,
  pairingCooldownUntil: null,
  pairingPhone: null,
  pairingExpiresAt: null,
  phoneNumber: null,
  userName: null,
  selfJid: null,
  lastError: null,
};

export function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [waStatus, setWaStatus] = useState<WhatsAppStatus>(INITIAL_WA_STATUS);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [sendingBoard, setSendingBoard] = useState(false);
  const [boardMsg, setBoardMsg] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);

  useEffect(() => {
    api
      .getMe()
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const refreshSettings = useCallback(() => {
    api.getSettings().then(setSettings).catch(console.error);
  }, []);

  useEffect(() => {
    if (!user) {
      setSettings(null);
      setWaStatus(INITIAL_WA_STATUS);
      return;
    }

    refreshSettings();
    api.getWhatsAppStatus().then(setWaStatus).catch(console.error);

    const es = new EventSource('/api/stream');
    es.addEventListener('whatsapp_status', (e) => {
      try {
        setWaStatus(JSON.parse((e as MessageEvent).data));
      } catch {
        // ignore
      }
    });

    return () => {
      es.close();
    };
  }, [user, refreshSettings]);

  const handleLogout = async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
    }
  };

  const isBoardRoute =
    typeof window !== 'undefined' && window.location.pathname === '/board';

  if (!authChecked) {
    return (
      <div className="auth-shell">
        <div style={{ color: '#64748b', fontSize: 14 }}>載入中...</div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthed={setUser} />;
  }

  if (isBoardRoute) {
    return <BoardView />;
  }

  const handleSaveSettings = async (next: Partial<AppSettings>) => {
    const updated = await api.updateSettings(next);
    setSettings(updated);
    if (updated.icloudEnabled && updated.icloudCalendarUrl) {
      api.syncICloud().catch(() => {});
    }
    if (updated.googleIcsUrl?.trim()) {
      api.syncGoogleIcs().catch(() => {});
    }
  };

  const handleSyncCalendars = async () => {
    if (!settings) return;
    setSyncing(true);
    setSyncMsg(null);
    try {
      const parts: string[] = [];
      if (settings.icloudEnabled && settings.icloudCalendarUrl) {
        const s = await api.syncICloud();
        parts.push(`iCloud 匯入 ${s.pulled}／更新 ${s.updated}`);
      }
      if (settings.googleIcsUrl?.trim()) {
        const s = await api.syncGoogleIcs();
        parts.push(`Google 匯入 ${s.pulled}／更新 ${s.updated}`);
      }
      setSyncMsg(parts.length > 0 ? `✅ ${parts.join('；')}` : '尚未設定外部日曆');
    } catch (err) {
      setSyncMsg(`❌ ${err instanceof Error ? err.message : '同步失敗'}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleSendBoardLink = async () => {
    setSendingBoard(true);
    setBoardMsg(null);
    try {
      await api.sendBoardLinkToWhatsApp();
      setBoardMsg('✅ 已傳送 /board 置頂連結到 WhatsApp！');
    } catch (err) {
      setBoardMsg(`❌ ${err instanceof Error ? err.message : '傳送失敗'}`);
    } finally {
      setSendingBoard(false);
    }
  };

  const handleShareToFriend = async () => {
    const shareText =
      '我在用 WhatSchedule 管理行程和待辦，超方便！\n' +
      '直接在 WhatsApp 打字或丟一張截圖，AI 就會自動記好行程、設定提醒和待辦限期，還會同步手機鎖屏通知。\n' +
      '免費自架教學：https://whatschedule.aicoding0625.com';
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = shareText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 2000);
    } catch {
      // ignore
    }
  };

  const aiConfigured = Boolean(
    settings &&
      ((settings.aiProvider === 'gemini' && (settings.hasGeminiApiKey || settings.geminiApiKey.trim())) ||
        (settings.aiProvider === 'openai' && (settings.hasOpenaiApiKey || settings.openaiApiKey.trim())))
  );

  const hasCalendarSync = Boolean(
    settings && ((settings.icloudEnabled && settings.icloudCalendarUrl) || settings.googleIcsUrl?.trim())
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <CalendarDays size={20} />
          </div>
          <span>WhatSchedule</span>
          <span className="user-chip" title={`帳號：@${user.username}`}>
            <UserIcon size={13} /> {user.displayName}
          </span>
        </div>

        <div className="topbar-actions">
          <a
            href="/board"
            className="btn btn-primary btn-sm"
            style={{ textDecoration: 'none' }}
          >
            <CalendarDays size={14} /> 行事曆/待辦
          </a>
        </div>
      </header>

      <main
        style={{
          maxWidth: 960,
          width: '100%',
          margin: '0 auto',
          padding: '20px 16px 48px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div
          style={{
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            borderRadius: 12,
            padding: '12px 16px',
            fontSize: 13.5,
            color: '#166534',
          }}
        >
          💬 <strong>日常 100% 在 WhatsApp 操作</strong>：完成下方設定後，直接對 WhatsApp 傳文字或截圖即可加行程、看待辦；本頁僅作為設定控制台。
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: 16,
            alignItems: 'stretch',
          }}
        >
          {/* Card 1: WhatsApp Connection */}
          <WhatsAppPanel
            status={waStatus}
            onStatusChange={setWaStatus}
            onOpenSettings={() => setSettingsSection('whatsapp')}
          />

          {/* Card 2: AI Provider */}
          <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
                <Sparkles size={17} color="#2563eb" />
                AI 助理設定（OpenRouter）
              </div>
              {aiConfigured ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#15803d', fontWeight: 600 }}>
                  <CheckCircle2 size={14} /> 已設定
                </span>
              ) : (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#b45309', fontWeight: 600 }}>
                  <XCircle size={14} /> 待設定
                </span>
              )}
            </div>
            <div style={{ fontSize: 13, color: '#475569', lineHeight: 1.6 }}>
              <div>
                供應商：<strong>{settings?.aiProvider === 'gemini' ? 'Google Gemini' : 'OpenAI 相容（OpenRouter）'}</strong>
              </div>
              <div>
                模型：<code>{settings?.aiProvider === 'gemini' ? settings.geminiModel : settings?.openaiModel || '—'}</code>
              </div>
              <div>
                金鑰：<code>{settings?.aiProvider === 'gemini' ? settings.geminiApiKey || '未填寫' : settings?.openaiApiKey || '未填寫'}</code>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 'auto' }}>
              <button className="btn btn-sm" onClick={() => setSettingsSection('ai')}>
                <Settings size={14} /> 設定
              </button>
            </div>
          </div>

          {/* Card 3: Calendar Sync */}
          <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
                <Cloud size={17} color="#0284c7" />
                行事曆同步
              </div>
              <span style={{ fontSize: 12, color: hasCalendarSync ? '#15803d' : '#64748b', fontWeight: 600 }}>
                {hasCalendarSync ? '已連結' : '未啟用（選填）'}
              </span>
            </div>
            <div style={{ fontSize: 13, color: '#475569', lineHeight: 1.6 }}>
              <div>
                • <strong>Apple iCloud（雙向同步）</strong>：
                {settings?.icloudEnabled && settings?.icloudCalendarUrl
                  ? `已啟用（${settings.icloudCalendarName || 'iCloud 日曆'}）`
                  : '未啟用'}
              </div>
              <div>
                • <strong>Google 日曆（單向匯入 .ics）</strong>：
                {settings?.googleIcsUrl?.trim() ? '已連結' : '未啟用'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 'auto' }}>
              <button className="btn btn-sm" onClick={() => setSettingsSection('calendar')}>
                <Settings size={14} /> 設定
              </button>
              {hasCalendarSync && (
                <button className="btn btn-sm" disabled={syncing} onClick={handleSyncCalendars}>
                  <RefreshCw size={14} className={syncing ? 'spin' : ''} />
                  {syncing ? '同步中...' : '立即同步'}
                </button>
              )}
            </div>
            {syncMsg && <div style={{ fontSize: 12.5, color: '#334155' }}>{syncMsg}</div>}
          </div>

          {/* Card 4: Daily Digest & Phone Push */}
          <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
              <Bell size={17} color="#f59e0b" />
              每日提醒與手機通知
            </div>
            <div style={{ fontSize: 13, color: '#475569', lineHeight: 1.6 }}>
              <div>
                • 今日剩餘行程推播：<code>{settings?.dailyTodayTimes || '07:30,11:30,17:30'}</code>
              </div>
              <div>
                • 夜間預告（本週／下週＋待辦）：<code>{settings?.dailyTomorrowTimes || '23:00'}</code>
              </div>
              <div>• 時區：<code>{settings?.timezone || 'Asia/Hong_Kong'}</code></div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'nowrap', alignItems: 'center', marginTop: 'auto' }}>
              <button className="btn btn-sm" style={{ whiteSpace: 'nowrap' }} onClick={() => setSettingsSection('notify')}>
                <Settings size={14} /> 設定
              </button>
              <button
                className="btn btn-wa btn-sm"
                style={{ whiteSpace: 'nowrap' }}
                disabled={sendingBoard}
                onClick={handleSendBoardLink}
              >
                📌 {sendingBoard ? '傳送中...' : '傳送看板連結'}
              </button>
            </div>
            {boardMsg && <div style={{ fontSize: 12.5, color: '#334155' }}>{boardMsg}</div>}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8, flexWrap: 'nowrap' }}>
          <button
            className="btn btn-sm"
            style={{ whiteSpace: 'nowrap' }}
            onClick={handleShareToFriend}
            title="複製推薦文案與公開網址"
          >
            {copiedShare ? <Check size={14} color="#15803d" /> : <Share2 size={14} />}
            {copiedShare ? '已複製' : '分享給朋友'}
          </button>
          <button
            className="btn btn-sm"
            style={{ whiteSpace: 'nowrap' }}
            onClick={() => setSettingsSection('account')}
            title="修改密碼與資料備份"
          >
            <Settings size={15} /> 其他設定
          </button>
          <button
            className="btn btn-sm"
            style={{ whiteSpace: 'nowrap' }}
            onClick={handleLogout}
            title="登出帳號"
          >
            <LogOut size={15} /> 登出
          </button>
        </div>
      </main>

      {settingsSection && settings && (
        <SettingsModal
          settings={settings}
          section={settingsSection}
          onClose={() => setSettingsSection(null)}
          onSave={handleSaveSettings}
        />
      )}
    </div>
  );
}
