import { Bell, Check, CheckCircle2, Cloud, Copy, Download, ExternalLink, Lock, RefreshCw, Smartphone, Sparkles, Upload, X, XCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import type { AppSettings, ICloudCalendarInfo } from '../types';

interface Props {
  settings: AppSettings;
  onClose: () => void;
  onSave: (next: Partial<AppSettings>) => Promise<void>;
}

interface Preset {
  id: string;
  label: string;
  badge: string;
  provider: 'gemini' | 'openai';
  baseUrl?: string;
  model: string;
  keyUrl: string;
  hint: string;
}

const PRESETS: Preset[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter（推薦）',
    badge: '香港直連・支援看圖',
    provider: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'qwen/qwen3-vl-235b-a22b-instruct',
    keyUrl: 'https://openrouter.ai/keys',
    hint: '預設一條路推薦！不受香港地區限制，高性價比視覺模型可直接看懂手機截圖並精準排程。',
  },
  {
    id: 'groq',
    label: 'Groq',
    badge: '超快免費',
    provider: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    keyUrl: 'https://console.groq.com/keys',
    hint: '速度極快且免費額度大方，支援 Llama / Qwen 等模型。',
  },
  {
    id: 'bigmodel',
    label: '智譜 BigModel',
    badge: '免費中文強',
    provider: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    hint: 'glm-4-flash 為免費模型，中文日期與口語理解非常穩定。',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    badge: '中文精準',
    provider: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    hint: '香港直連，中文排程準確率高且費用極低。',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    badge: '需非受限地區',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    hint: 'Google AI Studio 免費額度（部分地區如香港受限，需改用其他服務或代理）。',
  },
];

function detectPresetId(form: AppSettings): string {
  if (form.aiProvider === 'gemini') return 'gemini';
  const url = form.openaiBaseUrl.toLowerCase();
  if (url.includes('openrouter.ai')) return 'openrouter';
  if (url.includes('groq.com')) return 'groq';
  if (url.includes('bigmodel.cn')) return 'bigmodel';
  if (url.includes('deepseek.com')) return 'deepseek';
  return 'custom';
}

export function SettingsModal({ settings, onClose, onSave }: Props) {
  const [form, setForm] = useState<AppSettings>({
    ...settings,
    geminiApiKey: '',
    openaiApiKey: '',
    icloudAppPassword: '',
  });
  const [activePresetId, setActivePresetId] = useState<string>(() => detectPresetId(settings));
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [icloudCalendars, setIcloudCalendars] = useState<ICloudCalendarInfo[]>([]);
  const [icloudBusy, setIcloudBusy] = useState(false);
  const [icloudStatus, setIcloudStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleStatus, setGoogleStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [digestBusy, setDigestBusy] = useState(false);
  const [digestStatus, setDigestStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [copiedShortcutUrl, setCopiedShortcutUrl] = useState(false);
  const [copiedShortcutToken, setCopiedShortcutToken] = useState(false);
  const [boardLinkMsg, setBoardLinkMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [sendingBoardLink, setSendingBoardLink] = useState(false);
  const [waGroups, setWaGroups] = useState<Array<{ jid: string; subject: string }>>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsErr, setGroupsErr] = useState<string | null>(null);
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; message: string } | null>(null);

  const handleChangePassword = async () => {
    setPwdBusy(true);
    setPwdMsg(null);
    try {
      const res = await api.changePassword(currentPwd, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setPwdMsg({ ok: true, message: res.message || '密碼已更新' });
    } catch (err) {
      setPwdMsg({ ok: false, message: err instanceof Error ? err.message : '修改密碼失敗' });
    } finally {
      setPwdBusy(false);
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (
      !window.confirm(
        '確定要匯入此備份嗎？還原後會覆蓋目前資料庫與 WhatsApp 憑證、清除全部舊登入狀態，並自動重啟服務；重啟後請使用「備份檔內的帳號密碼」重新登入。'
      )
    ) {
      return;
    }
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const res = await api.importBackup(file);
      setBackupMsg({
        ok: true,
        message: res.message || '還原成功，正在重新啟動...',
      });
      setTimeout(() => window.location.reload(), 5000);
    } catch (err) {
      setBackupMsg({ ok: false, message: err instanceof Error ? err.message : '匯入失敗' });
    } finally {
      setBackupBusy(false);
    }
  };

  const buildSavePayload = (): Partial<AppSettings> => {
    const payload: Partial<AppSettings> = { ...form };
    // Never send empty secret fields (keeps existing server-side secret intact)
    if (!payload.geminiApiKey?.trim()) delete payload.geminiApiKey;
    if (!payload.openaiApiKey?.trim()) delete payload.openaiApiKey;
    if (!payload.icloudAppPassword?.trim()) delete payload.icloudAppPassword;
    delete payload.hasGeminiApiKey;
    delete payload.hasOpenaiApiKey;
    delete payload.hasIcloudAppPassword;
    return payload;
  };

  const handleFetchWaGroups = async () => {
    setLoadingGroups(true);
    setGroupsErr(null);
    try {
      const list = await api.listWhatsAppGroups();
      setWaGroups(list);
      if (list.length === 0) setGroupsErr('目前沒有找到任何 WhatsApp 群組');
    } catch (err) {
      setGroupsErr(err instanceof Error ? err.message : '無法讀取群組');
    } finally {
      setLoadingGroups(false);
    }
  };

  const handleSelectAssistantGroup = (jid: string) => {
    const existing = form.waAllowedJids
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!existing.includes(jid)) existing.push(jid);
    setForm((prev) => ({
      ...prev,
      waListenMode: 'whitelist_only',
      waAllowedJids: existing.join(', '),
      waNotifyJid: jid,
    }));
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const shortcutEndpoint = `${origin}/api/shortcut`;
  const boardUrl = `${origin}/board`;

  const handleSendBoardLink = async () => {
    setSendingBoardLink(true);
    setBoardLinkMsg(null);
    try {
      await api.sendBoardLinkToWhatsApp();
      setBoardLinkMsg({ ok: true, message: '已傳送到你的 WhatsApp！長按該訊息即可「釘選置頂」📌' });
    } catch (err) {
      setBoardLinkMsg({ ok: false, message: err instanceof Error ? err.message : '傳送失敗' });
    } finally {
      setSendingBoardLink(false);
    }
  };

  const handleCopyShortcutEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(shortcutEndpoint);
      setCopiedShortcutUrl(true);
      setTimeout(() => setCopiedShortcutUrl(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleCopyShortcutToken = async () => {
    try {
      await navigator.clipboard.writeText(form.shortcutToken || '');
      setCopiedShortcutToken(true);
      setTimeout(() => setCopiedShortcutToken(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleRotateShortcutToken = async () => {
    try {
      const nextToken = await api.rotateShortcutToken();
      setForm((prev) => ({ ...prev, shortcutToken: nextToken }));
    } catch {
      // ignore
    }
  };

  const activePreset = PRESETS.find((p) => p.id === activePresetId);

  const applyPreset = (preset: Preset) => {
    setActivePresetId(preset.id);
    setTestResult(null);
    if (preset.provider === 'gemini') {
      setForm((prev) => ({
        ...prev,
        aiProvider: 'gemini',
        geminiModel: preset.model,
      }));
    } else {
      setForm((prev) => ({
        ...prev,
        aiProvider: 'openai',
        openaiBaseUrl: preset.baseUrl || prev.openaiBaseUrl,
        openaiModel: preset.model,
      }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(buildSavePayload());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testAiConnection(buildSavePayload());
      setTestResult({
        ok: true,
        message: `連線成功！模型 ${res.model} 回應正常（${res.latencyMs} ms）`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '連線測試失敗',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleFetchICloudCalendars = async () => {
    setIcloudBusy(true);
    setIcloudStatus(null);
    try {
      const list = await api.listICloudCalendars({
        icloudAppleId: form.icloudAppleId,
        icloudAppPassword: form.icloudAppPassword,
      });
      setIcloudCalendars(list);
      if (list.length > 0 && !form.icloudCalendarUrl) {
        setForm((prev) => ({
          ...prev,
          icloudEnabled: true,
          icloudCalendarUrl: list[0].url,
          icloudCalendarName: list[0].displayName,
        }));
      }
      setIcloudStatus({
        ok: true,
        message: `連線成功！找到 ${list.length} 個 iCloud 日曆，請選擇要同步的日曆後按「儲存設定」。`,
      });
    } catch (err) {
      setIcloudStatus({
        ok: false,
        message: err instanceof Error ? err.message : '無法連線至 iCloud',
      });
    } finally {
      setIcloudBusy(false);
    }
  };

  const handleSyncICloudNow = async () => {
    setIcloudBusy(true);
    setIcloudStatus(null);
    try {
      await onSave(buildSavePayload());
      const sum = await api.syncICloud();
      setIcloudStatus({
        ok: true,
        message: `同步完成！匯入 ${sum.pulled} 筆、更新 ${sum.updated} 筆、推送至 iPhone ${sum.pushed} 筆。`,
      });
    } catch (err) {
      setIcloudStatus({
        ok: false,
        message: err instanceof Error ? err.message : '同步失敗',
      });
    } finally {
      setIcloudBusy(false);
    }
  };

  const handleSyncGoogleNow = async () => {
    setGoogleBusy(true);
    setGoogleStatus(null);
    try {
      await onSave(buildSavePayload());
      const sum = await api.syncGoogleIcs(form.googleIcsUrl);
      setGoogleStatus({
        ok: true,
        message: `Google 日曆同步完成！匯入 ${sum.pulled} 筆、更新 ${sum.updated} 筆。`,
      });
    } catch (err) {
      setGoogleStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'Google 日曆同步失敗',
      });
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleTestDigest = async (mode: 'today' | 'tomorrow' | 'next_week') => {
    setDigestBusy(true);
    setDigestStatus(null);
    try {
      await api.testDigest(mode);
      setDigestStatus({
        ok: true,
        message:
          mode === 'today'
            ? '已發送「今日接下來行程」到 WhatsApp！'
            : mode === 'next_week'
              ? '已發送「下週完整行程預告」到 WhatsApp！'
              : '已發送「明日行程預告」到 WhatsApp！',
      });
    } catch (err) {
      setDigestStatus({
        ok: false,
        message: err instanceof Error ? err.message : '發送失敗',
      });
    } finally {
      setDigestBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>系統與 AI 設定（BYOK）</span>
          <button className="btn btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="field">
              <label>
                <Sparkles size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                一鍵選擇 AI 服務（自動填入網址與模型）
              </label>
              <div className="preset-grid">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`preset-btn ${activePresetId === p.id ? 'active' : ''}`}
                    onClick={() => applyPreset(p)}
                  >
                    <span className="preset-name">{p.label}</span>
                    <span className="preset-badge">{p.badge}</span>
                  </button>
                ))}
              </div>
            </div>

            {activePreset && (
              <div className="byok-guide">
                <div style={{ fontSize: 12.5, color: '#1e3a8a' }}>{activePreset.hint}</div>
                <a
                  href={activePreset.keyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm"
                  style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                >
                  <ExternalLink size={14} /> 前往 {activePreset.label} 取得 API Key
                </a>
              </div>
            )}

            {form.aiProvider === 'gemini' ? (
              <>
                <div className="field">
                  <label>
                    Gemini API Key{' '}
                    {settings.hasGeminiApiKey && (
                      <span style={{ fontSize: 12, color: '#15803d', fontWeight: 500 }}>
                        （已設定：{settings.geminiApiKey}）
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    value={form.geminiApiKey}
                    onChange={(e) => {
                      setForm({ ...form, geminiApiKey: e.target.value });
                      setTestResult(null);
                    }}
                    placeholder={
                      settings.hasGeminiApiKey ? '已安全儲存，留空代表不修改' : 'AIza...'
                    }
                  />
                </div>
                <div className="field">
                  <label>Gemini 模型名稱</label>
                  <input
                    type="text"
                    value={form.geminiModel}
                    onChange={(e) => setForm({ ...form, geminiModel: e.target.value })}
                    placeholder="gemini-2.5-flash"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label>
                    API Key{' '}
                    {settings.hasOpenaiApiKey && (
                      <span style={{ fontSize: 12, color: '#15803d', fontWeight: 500 }}>
                        （已設定：{settings.openaiApiKey}）
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    value={form.openaiApiKey}
                    onChange={(e) => {
                      setForm({ ...form, openaiApiKey: e.target.value });
                      setTestResult(null);
                    }}
                    placeholder={
                      settings.hasOpenaiApiKey
                        ? '已安全儲存，留空代表不修改'
                        : 'sk-or-... / sk-... / gsk_...'
                    }
                  />
                </div>
                <div className="field-row">
                  <div className="field">
                    <label>Base URL</label>
                    <input
                      type="text"
                      value={form.openaiBaseUrl}
                      onChange={(e) => {
                        setForm({ ...form, openaiBaseUrl: e.target.value });
                        setActivePresetId('custom');
                      }}
                      placeholder="https://openrouter.ai/api/v1"
                    />
                  </div>
                  <div className="field">
                    <label>模型名稱</label>
                    <input
                      type="text"
                      value={form.openaiModel}
                      onChange={(e) => setForm({ ...form, openaiModel: e.target.value })}
                      placeholder="meta-llama/llama-3.3-70b-instruct:free"
                    />
                  </div>
                </div>
              </>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleTest}
                disabled={testing || saving}
              >
                {testing ? '測試中...' : '測試 AI 連線'}
              </button>
              {testResult && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 13,
                    color: testResult.ok ? '#15803d' : '#b91c1c',
                  }}
                >
                  {testResult.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                  {testResult.message}
                </span>
              )}
            </div>

            <div className="field-row">
              <div className="field">
                <label>時區</label>
                <input
                  type="text"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  placeholder="Asia/Hong_Kong 或 Asia/Taipei"
                />
              </div>
              <div className="field">
                <label>預設 WhatsApp 提醒</label>
                <select
                  value={
                    form.defaultReminderMinutes === null
                      ? 'none'
                      : String(form.defaultReminderMinutes)
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      defaultReminderMinutes:
                        e.target.value === 'none' ? null : Number(e.target.value),
                    })
                  }
                >
                  <option value="none">不提醒</option>
                  <option value="0">準時提醒</option>
                  <option value="5">提前 5 分鐘</option>
                  <option value="10">提前 10 分鐘</option>
                  <option value="15">提前 15 分鐘</option>
                  <option value="30">提前 30 分鐘</option>
                  <option value="60">提前 1 小時</option>
                </select>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label>WhatsApp 監聽範圍</label>
                <select
                  value={form.waListenMode}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      waListenMode: e.target.value as 'self' | 'whitelist' | 'whitelist_only',
                    })
                  }
                >
                  <option value="self">僅限「傳訊息給自己」</option>
                  <option value="whitelist_only">僅限白名單／專屬群組（不監聽自己）</option>
                  <option value="whitelist">自己對話 + 白名單 JID</option>
                </select>
              </div>
              <div className="field">
                <label>觸發前綴（選填）</label>
                <input
                  type="text"
                  value={form.waTriggerPrefix}
                  onChange={(e) => setForm({ ...form, waTriggerPrefix: e.target.value })}
                  placeholder="留空代表全部訊息"
                />
              </div>
            </div>

            {(form.waListenMode === 'whitelist' || form.waListenMode === 'whitelist_only') && (
              <div className="field">
                <label>白名單 JID（以逗號分隔）</label>
                <input
                  type="text"
                  value={form.waAllowedJids}
                  onChange={(e) => setForm({ ...form, waAllowedJids: e.target.value })}
                  placeholder="例如：1203630xxx@g.us, 85291234567@s.whatsapp.net"
                />
              </div>
            )}

            <div className="field">
              <label>提醒與定時摘要推播對象（留空＝傳訊息給自己，填入群組 JID 可享專屬鈴聲）</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  style={{ flex: 1, minWidth: 200 }}
                  value={form.waNotifyJid}
                  onChange={(e) => setForm({ ...form, waNotifyJid: e.target.value })}
                  placeholder="留空＝自己，或點右側按鈕挑選專屬群組"
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loadingGroups}
                  onClick={handleFetchWaGroups}
                >
                  {loadingGroups ? '讀取中...' : '讀取我的 WhatsApp 群組'}
                </button>
              </div>
              {groupsErr && <span style={{ fontSize: 12, color: '#b91c1c' }}>{groupsErr}</span>}
              {waGroups.length > 0 && (
                <div
                  style={{
                    marginTop: 6,
                    maxHeight: 150,
                    overflowY: 'auto',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    background: '#f8fafc',
                  }}
                >
                  {waGroups.map((g) => (
                    <div
                      key={g.jid}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 12.5,
                        padding: '4px 6px',
                        background: '#fff',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{g.subject}</div>
                        <div style={{ fontSize: 11, color: '#64748b', wordBreak: 'break-all' }}>{g.jid}</div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ whiteSpace: 'nowrap', fontSize: 11.5 }}
                        onClick={() => handleSelectAssistantGroup(g.jid)}
                      >
                        設為專屬群組
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Cloud size={15} color="#0284c7" />
                  Apple iCloud 行事曆雙向同步（iPhone 原生日曆）
                </span>
                <input
                  type="checkbox"
                  checked={form.icloudEnabled}
                  onChange={(e) => setForm({ ...form, icloudEnabled: e.target.checked })}
                />
              </label>
            </div>

            {form.icloudEnabled && (
              <>
                <div className="byok-guide" style={{ background: '#f0f9ff', borderColor: '#bae6fd' }}>
                  <div style={{ fontSize: 12.5, color: '#0c4a6e' }}>
                    1. 登入 Apple 帳號 →「登入與安全性」→「<strong>App 專用密碼</strong>」產生一組密碼
                    <br />
                    2. 填入下方 Apple ID 與 App 專用密碼，點「讀取 iCloud 日曆」選擇要同步的日曆即可！
                  </div>
                  <a
                    href="https://account.apple.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                    style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                  >
                    <ExternalLink size={14} /> 前往 account.apple.com 產生 App 專用密碼
                  </a>
                </div>

                <div className="field-row">
                  <div className="field">
                    <label>Apple ID（Email）</label>
                    <input
                      type="email"
                      value={form.icloudAppleId}
                      onChange={(e) => setForm({ ...form, icloudAppleId: e.target.value })}
                      placeholder="name@icloud.com"
                    />
                  </div>
                  <div className="field">
                    <label>
                      App 專用密碼{' '}
                      {settings.hasIcloudAppPassword && (
                        <span style={{ fontSize: 12, color: '#15803d', fontWeight: 500 }}>
                          （已設定：{settings.icloudAppPassword}）
                        </span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={form.icloudAppPassword}
                      onChange={(e) => setForm({ ...form, icloudAppPassword: e.target.value })}
                      placeholder={
                        settings.hasIcloudAppPassword
                          ? '已安全儲存，留空代表不修改'
                          : 'xxxx-xxxx-xxxx-xxxx'
                      }
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={
                      icloudBusy ||
                      !form.icloudAppleId ||
                      (!form.icloudAppPassword && !settings.hasIcloudAppPassword)
                    }
                    onClick={handleFetchICloudCalendars}
                  >
                    <Cloud size={14} /> {icloudBusy ? '連線中...' : '連線並讀取 iCloud 日曆'}
                  </button>
                  {form.icloudCalendarUrl && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={icloudBusy}
                      onClick={handleSyncICloudNow}
                    >
                      <RefreshCw size={14} /> 立即雙向同步
                    </button>
                  )}
                </div>

                {(icloudCalendars.length > 0 || form.icloudCalendarUrl) && (
                  <div className="field">
                    <label>選擇要雙向同步的 iPhone 日曆</label>
                    <select
                      value={form.icloudCalendarUrl}
                      onChange={(e) => {
                        const picked = icloudCalendars.find((c) => c.url === e.target.value);
                        setForm({
                          ...form,
                          icloudCalendarUrl: e.target.value,
                          icloudCalendarName: picked?.displayName || form.icloudCalendarName,
                        });
                      }}
                    >
                      {icloudCalendars.length === 0 && form.icloudCalendarUrl && (
                        <option value={form.icloudCalendarUrl}>
                          {form.icloudCalendarName || form.icloudCalendarUrl}
                        </option>
                      )}
                      {icloudCalendars.map((c) => (
                        <option key={c.url} value={c.url}>
                          {c.displayName}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {icloudStatus && (
                  <div
                    style={{
                      fontSize: 12.5,
                      color: icloudStatus.ok ? '#15803d' : '#b91c1c',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    {icloudStatus.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    {icloudStatus.message}
                  </div>
                )}
              </>
            )}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            <div className="field">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Cloud size={15} color="#16a34a" />
                Google 日曆（單向匯入 .ics 連結，唯讀同步）
              </label>
              <div className="byok-guide" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
                <div style={{ fontSize: 12.5, color: '#166534' }}>
                  1. 開啟 Google 日曆設定 → 左側點選你的 Gmail 日曆 → 滑到底部「整合日曆」
                  <br />
                  2. 複製「<strong>iCal 格式的私密網址</strong>（<code>.ics</code>）」貼到下方即可每 3 分鐘自動匯入！
                </div>
                <a
                  href="https://calendar.google.com/calendar/u/0/r/settings"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm"
                  style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                >
                  <ExternalLink size={14} /> 前往 Google 日曆設定複製私密網址
                </a>
              </div>
              <input
                type="text"
                value={form.googleIcsUrl}
                onChange={(e) => {
                  setForm({ ...form, googleIcsUrl: e.target.value });
                  setGoogleStatus(null);
                }}
                placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
              />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={googleBusy || !form.googleIcsUrl.trim()}
                  onClick={handleSyncGoogleNow}
                >
                  <RefreshCw size={14} /> {googleBusy ? '同步中...' : '立即同步 Google 日曆'}
                </button>
                {googleStatus && (
                  <span
                    style={{
                      fontSize: 12.5,
                      color: googleStatus.ok ? '#15803d' : '#b91c1c',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    {googleStatus.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    {googleStatus.message}
                  </span>
                )}
              </div>
            </div>

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Bell size={15} color="#f59e0b" />
                  每日定時 WhatsApp 行程摘要推播
                </span>
                <input
                  type="checkbox"
                  checked={form.dailyDigestEnabled}
                  onChange={(e) => setForm({ ...form, dailyDigestEnabled: e.target.checked })}
                />
              </label>
            </div>

            {form.dailyDigestEnabled && (
              <>
                <div className="field-row">
                  <div className="field">
                    <label>今日接下來行程提醒（逗號分隔）</label>
                    <input
                      type="text"
                      value={form.dailyTodayTimes}
                      onChange={(e) => setForm({ ...form, dailyTodayTimes: e.target.value })}
                      placeholder="07:30,11:30,17:30"
                    />
                  </div>
                  <div className="field">
                    <label>明日預告（週日自動附下週全部）</label>
                    <input
                      type="text"
                      value={form.dailyTomorrowTimes}
                      onChange={(e) => setForm({ ...form, dailyTomorrowTimes: e.target.value })}
                      placeholder="23:00"
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={digestBusy}
                    onClick={() => handleTestDigest('today')}
                  >
                    測試今日摘要
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={digestBusy}
                    onClick={() => handleTestDigest('tomorrow')}
                  >
                    測試明日預告
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={digestBusy}
                    onClick={() => handleTestDigest('next_week')}
                  >
                    測試下週預告
                  </button>
                  {digestStatus && (
                    <span
                      style={{
                        fontSize: 12.5,
                        color: digestStatus.ok ? '#15803d' : '#b91c1c',
                      }}
                    >
                      {digestStatus.message}
                    </span>
                  )}
                </div>
              </>
            )}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            <div className="field">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Smartphone size={15} color="#7c3aed" />
                iPhone 捷徑截圖加行程（安全標頭驗證）
              </label>
              <div className="byok-guide" style={{ background: '#f5f3ff', borderColor: '#ddd6fe' }}>
                <div style={{ fontSize: 12.5, color: '#4c1d95' }}>
                  為避免金鑰留存於伺服器日誌，已改為 <strong>Header 驗證</strong>（停用 <code>?token=</code>）：
                  <br />
                  1. <strong>Base64 編碼</strong>（輸入：捷徑輸入）
                  <br />
                  2. <strong>取得 URL 的內容</strong>：URL 貼下方端點 → <code>POST</code> → 標頭新增{' '}
                  <code>X-Shortcut-Token</code> = 下方 Token → JSON 鍵 <code>imageBase64</code> = 上一步編碼
                  <br />
                  3. <strong>取得辭典的值</strong>（鍵 <code>reply</code>）→ <strong>顯示通知</strong>
                </div>
              </div>
              <div className="code-box">
                <code>{shortcutEndpoint}</code>
                <button type="button" className="btn btn-sm" onClick={handleCopyShortcutEndpoint}>
                  {copiedShortcutUrl ? <Check size={14} /> : <Copy size={14} />}
                  {copiedShortcutUrl ? '已複製' : '複製端點'}
                </button>
              </div>
              <div className="code-box" style={{ marginTop: 4 }}>
                <code>X-Shortcut-Token: {form.shortcutToken || '(儲存後產生)'}</code>
                <button type="button" className="btn btn-sm" onClick={handleCopyShortcutToken}>
                  {copiedShortcutToken ? <Check size={14} /> : <Copy size={14} />}
                  {copiedShortcutToken ? '已複製' : '複製 Token'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-wa btn-sm"
                  disabled={sendingBoardLink}
                  onClick={handleSendBoardLink}
                >
                  📌 {sendingBoardLink ? '傳送中...' : '傳送「行程＆待辦專屬看板」到 WhatsApp（方便置頂）'}
                </button>
                <a
                  href={boardUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  <ExternalLink size={13} /> 預覽看板
                </a>
                <button type="button" className="btn btn-sm" onClick={handleRotateShortcutToken}>
                  <RefreshCw size={13} /> 輪換 Token
                </button>
              </div>
              {boardLinkMsg && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: boardLinkMsg.ok ? '#15803d' : '#b91c1c',
                    marginTop: 4,
                  }}
                >
                  {boardLinkMsg.message}
                </div>
              )}
            </div>

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            <div className="field">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Lock size={15} color="#0f766e" />
                修改擁有者登入密碼（修改後會自動登出其他裝置）
              </label>
              <div className="field-row">
                <input
                  type="password"
                  value={currentPwd}
                  onChange={(e) => setCurrentPwd(e.target.value)}
                  placeholder="目前密碼"
                  autoComplete="current-password"
                />
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="新密碼（至少 8 碼）"
                  autoComplete="new-password"
                />
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={pwdBusy || !currentPwd || newPwd.length < 8}
                  onClick={handleChangePassword}
                >
                  {pwdBusy ? '更新中...' : '更新密碼'}
                </button>
                {pwdMsg && (
                  <span style={{ fontSize: 12.5, color: pwdMsg.ok ? '#15803d' : '#b91c1c' }}>
                    {pwdMsg.message}
                  </span>
                )}
              </div>
            </div>

            <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

            <div className="field">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Download size={15} color="#2563eb" />
                資料備份與還原（WAL 安全 SQLite ＋ WhatsApp 憑證）
              </label>
              <div style={{ fontSize: 12.5, color: '#475569', marginBottom: 4 }}>
                可完整匯出行程、設定與 WhatsApp 登入憑證以便搬遷主機。匯入還原後會清空全部舊登入狀態並自動重啟，<strong>請改用備份檔內的帳密登入</strong>（搬遷前請先停止舊主機避免 WhatsApp 互踢）。
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <a
                  href="/api/backup/export"
                  className="btn btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  <Download size={14} /> 匯出完整備份 (.tar.gz)
                </a>
                <label
                  className="btn btn-sm"
                  style={{ cursor: backupBusy ? 'not-allowed' : 'pointer', margin: 0 }}
                >
                  <Upload size={14} /> {backupBusy ? '還原重啟中...' : '匯入備份還原 (.tar.gz)'}
                  <input
                    type="file"
                    accept=".tar.gz,.tgz,application/gzip"
                    style={{ display: 'none' }}
                    disabled={backupBusy}
                    onChange={handleImportBackup}
                  />
                </label>
              </div>
              {backupMsg && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: backupMsg.ok ? '#15803d' : '#b91c1c',
                    marginTop: 4,
                  }}
                >
                  {backupMsg.message}
                </div>
              )}
            </div>

            <div
              style={{
                fontSize: 12,
                color: '#64748b',
                background: '#f8fafc',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '10px 12px',
              }}
            >
              🔒 HTTPS 憑證與版本更新由您的雲端平台（Zeabur / Railway / Docker）原生管理，本容器不執行外部腳本，所有資料保存在持久卷中。
            </div>
          </div>

          <div className="modal-footer">
            <span className="field-hint">僅儲存在此帳號的專屬設定中</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn" onClick={onClose} disabled={saving}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? '儲存中...' : '儲存設定'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
