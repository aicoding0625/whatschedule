import { Bell, CheckCircle2, Cloud, Download, ExternalLink, Lock, RefreshCw, Sparkles, Upload, X, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import {
  disableDeviceWebPush,
  enableDeviceWebPush,
  getCurrentDevicePushSubscription,
  isIosDevice,
  isStandalonePwa,
  isWebPushSupported,
} from '../push';
import type { AppSettings, ICloudCalendarInfo } from '../types';

export type SettingsSection = 'ai' | 'whatsapp' | 'calendar' | 'notify' | 'account';

interface Props {
  settings: AppSettings;
  section: SettingsSection;
  onClose: () => void;
  onSave: (next: Partial<AppSettings>) => Promise<void>;
}

const SECTION_TITLES: Record<SettingsSection, string> = {
  ai: 'AI 助理設定',
  whatsapp: 'WhatsApp 溝通設定',
  calendar: '行事曆同步設定',
  notify: '每日提醒與手機通知設定',
  account: '其他設定',
};

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

interface OpenRouterModelPreset {
  id: string;
  label: string;
  tier: 'paid' | 'free';
  rateText: string;
  estimate5Usd: string;
  note: string;
}

const OPENROUTER_MODEL_PRESETS: OpenRouterModelPreset[] = [
  {
    id: 'qwen/qwen3-vl-235b-a22b-instruct',
    label: 'Qwen3 VL 235B（收費・推薦，中文與看圖最準）',
    tier: 'paid',
    rateText: '輸入 $0.21 / 輸出 $1.90（每百萬 tokens）',
    estimate5Usd: '約 1 年以上（約 5,000 次對話）',
    note: '穩定不排隊，中文語意與複雜截圖解析準確度最高。',
  },
  {
    id: 'google/gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash Lite（收費・超省錢極速）',
    tier: 'paid',
    rateText: '輸入 $0.10 / 輸出 $0.40（每百萬 tokens）',
    estimate5Usd: '約 2～3 年（約 15,000 次對話）',
    note: '回應極快、費用極低，支援看懂截圖與日常排程。',
  },
  {
    id: 'qwen/qwen3-vl-30b-a3b-instruct',
    label: 'Qwen3 VL 30B（收費・高 CP 值）',
    tier: 'paid',
    rateText: '輸入 $0.15 / 輸出 $0.60（每百萬 tokens）',
    estimate5Usd: '約 2 年（約 10,000 次對話）',
    note: '輕量視覺模型，兼顧速度、中文準度與低成本。',
  },
  {
    id: 'openai/gpt-4o-mini',
    label: 'GPT-4o mini（收費・經典穩定）',
    tier: 'paid',
    rateText: '輸入 $0.15 / 輸出 $0.60（每百萬 tokens）',
    estimate5Usd: '約 2 年（約 10,000 次對話）',
    note: 'OpenAI 經典平價模型，支援看圖與穩定 JSON 輸出。',
  },
  {
    id: 'openai/gpt-4.1-mini',
    label: 'GPT-4.1 mini（收費・進階推理）',
    tier: 'paid',
    rateText: '輸入 $0.40 / 輸出 $1.60（每百萬 tokens）',
    estimate5Usd: '約 8～12 個月（約 3,800 次對話）',
    note: '較強的複雜行程推理與長文整理能力。',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    label: 'Nemotron 3.5 Super VL（免費・支援看圖）',
    tier: 'free',
    rateText: '$0（免費額度內）',
    estimate5Usd: '免費試用（免儲值）',
    note: '零成本試用且支援看截圖；免費模型有頻率與每日上限，遇限流系統會自動切換備援免費模型。',
  },
  {
    id: 'google/gemma-4-31b-it:free',
    label: 'Gemma 4 31B（免費・支援看圖）',
    tier: 'free',
    rateText: '$0（免費額度內）',
    estimate5Usd: '免費試用（免儲值）',
    note: 'Google 開源視覺模型，零成本試用，有免費頻率與每日額度限制。',
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    label: 'Gemma 4 26B（免費・支援看圖）',
    tier: 'free',
    rateText: '$0（免費額度內）',
    estimate5Usd: '免費試用（免儲值）',
    note: '輕量開源視覺模型，回應較快，有免費頻率與每日額度限制。',
  },
  {
    id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    label: 'Nemotron 3 Nano Omni 30B（免費・支援看圖）',
    tier: 'free',
    rateText: '$0（免費額度內）',
    estimate5Usd: '免費試用（免儲值）',
    note: '支援視覺與推理的免費備援模型，有免費頻率與每日額度限制。',
  },
];

function estimateFiveUsdDuration(promptPerMillion: number, completionPerMillion: number): string {
  // ~2,000 input + ~300 output tokens per WhatsApp turn, ~15 turns/day
  const costPerTurn = (2000 * promptPerMillion + 300 * completionPerMillion) / 1_000_000;
  if (!Number.isFinite(costPerTurn) || costPerTurn <= 0) return '免費試用（免儲值）';
  const totalTurns = Math.round(5 / costPerTurn);
  const months = totalTurns / (15 * 30);
  if (months >= 24) return `約 ${Math.round(months / 12)} 年（約 ${totalTurns.toLocaleString()} 次對話）`;
  if (months >= 12) return `約 1～2 年（約 ${totalTurns.toLocaleString()} 次對話）`;
  const m = Math.max(1, Math.round(months));
  return `約 ${m} 個月（約 ${totalTurns.toLocaleString()} 次對話）`;
}

const TIMEZONE_OPTIONS = [
  { value: 'Asia/Hong_Kong', label: '香港 (Asia/Hong_Kong, UTC+8)' },
  { value: 'Asia/Taipei', label: '台北 (Asia/Taipei, UTC+8)' },
  { value: 'Asia/Macau', label: '澳門 (Asia/Macau, UTC+8)' },
  { value: 'Asia/Singapore', label: '新加坡 (Asia/Singapore, UTC+8)' },
  { value: 'Asia/Shanghai', label: '上海／北京 (Asia/Shanghai, UTC+8)' },
  { value: 'Asia/Tokyo', label: '東京 (Asia/Tokyo, UTC+9)' },
  { value: 'Asia/Seoul', label: '首爾 (Asia/Seoul, UTC+9)' },
  { value: 'Australia/Sydney', label: '雪梨 (Australia/Sydney)' },
  { value: 'Europe/London', label: '倫敦 (Europe/London)' },
  { value: 'America/New_York', label: '紐約 (America/New_York)' },
  { value: 'America/Los_Angeles', label: '洛杉磯 (America/Los_Angeles)' },
  { value: 'America/Vancouver', label: '溫哥華 (America/Vancouver)' },
  { value: 'America/Toronto', label: '多倫多 (America/Toronto)' },
];

export function SettingsModal({ settings, section, onClose, onSave }: Props) {
  const isLegacyNonOpenRouter =
    settings.aiProvider === 'gemini' ||
    (Boolean(settings.openaiBaseUrl?.trim()) &&
      !settings.openaiBaseUrl.toLowerCase().includes('openrouter.ai'));

  const [form, setForm] = useState<AppSettings>({
    ...settings,
    openaiBaseUrl: settings.openaiBaseUrl?.trim() || OPENROUTER_BASE_URL,
    openaiModel: settings.openaiModel?.trim() || 'qwen/qwen3-vl-235b-a22b-instruct',
    geminiApiKey: '',
    openaiApiKey: '',
    icloudAppPassword: '',
  });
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
  const [pushBusy, setPushBusy] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushDeviceCount, setPushDeviceCount] = useState(0);
  const [pushStatus, setPushStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const needsIosInstall = isIosDevice() && !isStandalonePwa();
  const pushSupported = isWebPushSupported();

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [st, sub] = await Promise.all([
          api.getPushStatus(),
          getCurrentDevicePushSubscription(),
        ]);
        if (!active) return;
        setPushDeviceCount(st.subscriptionCount);
        setPushSubscribed(Boolean(sub));
      } catch {
        // ignore
      }
    })();
    return () => {
      active = false;
    };
  }, []);
  const [waGroups, setWaGroups] = useState<Array<{ jid: string; subject: string }>>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsErr, setGroupsErr] = useState<string | null>(null);
  const [modelPresets, setModelPresets] = useState<OpenRouterModelPreset[]>(OPENROUTER_MODEL_PRESETS);
  const [modelsLiveSynced, setModelsLiveSynced] = useState(false);

  useEffect(() => {
    if (section !== 'ai') return;
    let cancelled = false;
    api
      .getOpenRouterModels()
      .then((res) => {
        if (cancelled || !res.models || res.models.length === 0) return;
        const staticById = new Map(OPENROUTER_MODEL_PRESETS.map((p) => [p.id, p]));
        const merged: OpenRouterModelPreset[] = res.models.map((m) => {
          const base = staticById.get(m.id);
          if (m.tier === 'free') {
            return {
              id: m.id,
              label: base?.label || `${m.name}（免費・支援看圖）`,
              tier: 'free',
              rateText: '$0（免費額度內）',
              estimate5Usd: '免費試用（免儲值）',
              note:
                base?.note ||
                '支援看懂截圖的免費模型；免費模型有頻率與每日額度限制，遇限流系統會自動切換備援免費模型。',
            };
          }
          const rateText = `輸入 $${m.promptPerMillion.toFixed(2)} / 輸出 $${m.completionPerMillion.toFixed(2)}（每百萬 tokens）`;
          return {
            id: m.id,
            label: base?.label || `${m.name}（收費・支援看圖）`,
            tier: 'paid',
            rateText,
            estimate5Usd: estimateFiveUsdDuration(m.promptPerMillion, m.completionPerMillion),
            note: base?.note || '支援看懂截圖與日常排程，按實際用量計費。',
          };
        });
        if (merged.length > 0) {
          setModelPresets(merged);
          setModelsLiveSynced(res.live);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section]);
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{
    currentCommit: string | null;
    latestCommit: string | null;
    latestMessage: string | null;
    hasUpdate: boolean;
    isDocker: boolean;
    canSelfUpdate: boolean;
    updating: boolean;
    lastError: string | null;
  } | null>(null);
  const [updateMsg, setUpdateMsg] = useState<{ ok: boolean; message: string } | null>(null);

  const handleCheckUpdate = async () => {
    setUpdateChecking(true);
    setUpdateMsg(null);
    try {
      const st = await api.getUpdateStatus();
      setUpdateInfo(st);
      if (st.lastError) {
        setUpdateMsg({ ok: false, message: `上次更新失敗：${st.lastError}` });
      }
    } catch (err) {
      setUpdateMsg({ ok: false, message: err instanceof Error ? err.message : '檢查更新失敗' });
    } finally {
      setUpdateChecking(false);
    }
  };

  useEffect(() => {
    if (section === 'account') {
      handleCheckUpdate().catch(() => {});
    }
  }, [section]);

  const handleSelfUpdate = async () => {
    if (!window.confirm('確定要立即下載並更新至最新版嗎？（會完整保留所有行程、設定與 WhatsApp 連線，過程約 30～60 秒後自動重啟）')) {
      return;
    }
    setUpdatingApp(true);
    setUpdateMsg(null);
    try {
      const res = await api.triggerSelfUpdate();
      setUpdateMsg({ ok: true, message: res.message || '更新中，約 30～60 秒後自動重新整理...' });
      // Poll until server restarts and comes back healthy
      let sawDown = false;
      const startedAt = Date.now();
      const poll = setInterval(async () => {
        if (Date.now() - startedAt > 240_000) {
          clearInterval(poll);
          setUpdatingApp(false);
          return;
        }
        try {
          const r = await fetch('/api/health', { cache: 'no-store' });
          if (r.ok && sawDown) {
            clearInterval(poll);
            window.location.reload();
          } else if (r.ok && Date.now() - startedAt > 25_000) {
            const st = await api.getUpdateStatus().catch(() => null);
            if (st && !st.updating) {
              clearInterval(poll);
              if (st.lastError) {
                setUpdatingApp(false);
                setUpdateMsg({ ok: false, message: `更新失敗：${st.lastError}` });
              } else {
                window.location.reload();
              }
            }
          }
        } catch {
          sawDown = true;
        }
      }, 3000);
    } catch (err) {
      setUpdateMsg({ ok: false, message: err instanceof Error ? err.message : '線上更新失敗' });
      setUpdatingApp(false);
    }
  };

  const handleEnablePush = async () => {
    setPushBusy(true);
    setPushStatus(null);
    try {
      const count = await enableDeviceWebPush();
      setPushSubscribed(true);
      setPushDeviceCount(count);
      setPushStatus({ ok: true, message: '已開啟此裝置鎖屏通知！點「發送測試通知」確認效果' });
    } catch (err) {
      setPushStatus({ ok: false, message: err instanceof Error ? err.message : '無法開啟推播通知' });
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setPushBusy(true);
    setPushStatus(null);
    try {
      const count = await disableDeviceWebPush();
      setPushSubscribed(false);
      setPushDeviceCount(count);
      setPushStatus({ ok: true, message: '已關閉此裝置的推播通知' });
    } catch (err) {
      setPushStatus({ ok: false, message: err instanceof Error ? err.message : '取消訂閱失敗' });
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    setPushBusy(true);
    setPushStatus(null);
    try {
      await api.testPush();
      setPushStatus({ ok: true, message: '測試通知已送出！請查看手機通知欄' });
    } catch (err) {
      setPushStatus({ ok: false, message: err instanceof Error ? err.message : '測試通知發送失敗' });
    } finally {
      setPushBusy(false);
    }
  };

  const handleChangePassword = async () => {
    if (newPwd !== confirmPwd) {
      setPwdMsg({ ok: false, message: '兩次輸入的新密碼不一致' });
      return;
    }
    setPwdBusy(true);
    setPwdMsg(null);
    try {
      const res = await api.changePassword(currentPwd, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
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
    setForm((prev) => ({
      ...prev,
      waListenMode: 'whitelist_only',
      waAllowedJids: jid,
      waNotifyJid: jid,
    }));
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
          <span>{SECTION_TITLES[section]}</span>
          <button className="btn btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {section === 'ai' && (
              <>
            <div className="field">
              <label>
                <Sparkles size={13} style={{ verticalAlign: -2, marginRight: 4 }} />
                AI 服務設定（統一使用 OpenRouter）
              </label>
              <div className="byok-guide">
                <div style={{ fontSize: 12.5, color: '#1e3a8a', lineHeight: 1.55 }}>
                  統一透過 <strong>OpenRouter</strong> 接入 AI（香港、台灣與全球皆可直連，支援看懂截圖排程）。
                  <br />
                  • <strong>付費模型</strong>（推薦，例如 <code>qwen/qwen3-vl-235b-a22b-instruct</code>）：穩定不排隊、看圖與中文排程最準，按實際用量計費，<strong>個人日常使用儲值幾美元就夠用 1 年</strong>。
                  <br />
                  • <strong>免費模型</strong>（零成本試用）：名稱含 <code>:free</code> 的模型（例如 <code>google/gemma-3-27b-it:free</code>），但有頻率與每日額度限制。
                  <br />
                  ※ 實際免費額度、收費標準與可用模型清單一律以{' '}
                  <a href="https://openrouter.ai/models" target="_blank" rel="noopener noreferrer">
                    OpenRouter 官方網站
                  </a>{' '}
                  為準。
                </div>
                <a
                  href="https://openrouter.ai/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-sm"
                  style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                >
                  <ExternalLink size={14} /> 前往 OpenRouter 取得 API Key
                </a>
              </div>
            </div>

            {isLegacyNonOpenRouter && form.aiProvider === settings.aiProvider && (
              <div
                style={{
                  fontSize: 12.5,
                  color: '#92400e',
                  background: '#fef3c7',
                  border: '1px solid #f59e0b',
                  borderRadius: 10,
                  padding: '8px 12px',
                  lineHeight: 1.5,
                }}
              >
                ℹ️ 偵測到你目前使用舊版 AI 設定（
                {settings.aiProvider === 'gemini' ? 'Gemini' : settings.openaiBaseUrl}
                ）。若不輸入新的 OpenRouter API Key，儲存其他設定時會完整保留你原本的 AI 連線不受影響。
              </div>
            )}

            <div className="field">
              <label>
                OpenRouter API Key{' '}
                {settings.hasOpenaiApiKey && !isLegacyNonOpenRouter && (
                  <span style={{ fontSize: 12, color: '#15803d', fontWeight: 500 }}>
                    （已設定：{settings.openaiApiKey}）
                  </span>
                )}
              </label>
              <input
                type="password"
                value={form.openaiApiKey}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    ...(val.trim()
                      ? { aiProvider: 'openai', openaiBaseUrl: OPENROUTER_BASE_URL }
                      : {
                          aiProvider: settings.aiProvider,
                          openaiBaseUrl: settings.openaiBaseUrl?.trim() || OPENROUTER_BASE_URL,
                        }),
                    openaiApiKey: val,
                  }));
                  setTestResult(null);
                }}
                placeholder={
                  settings.hasOpenaiApiKey && !isLegacyNonOpenRouter
                    ? '已安全儲存，留空代表不修改'
                    : 'sk-or-v1-...（填入即切換至 OpenRouter）'
                }
              />
            </div>

            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>選擇 AI 模型（僅顯示支援看圖）</span>
                {modelsLiveSynced && (
                  <span style={{ fontSize: 11.5, color: '#15803d', fontWeight: 500 }}>
                    ● 已同步 OpenRouter 即時清單與費率
                  </span>
                )}
              </label>
              {(() => {
                const matchedPreset = modelPresets.find((p) => p.id === form.openaiModel);
                const isCustom = !matchedPreset;
                return (
                  <>
                    <select
                      value={isCustom ? '__custom__' : form.openaiModel}
                      onChange={(e) => {
                        if (e.target.value === '__custom__') {
                          setForm({ ...form, openaiModel: '' });
                        } else {
                          setForm({ ...form, openaiModel: e.target.value });
                        }
                        setTestResult(null);
                      }}
                    >
                      <optgroup label="收費模型（推薦・穩定不排隊）">
                        {modelPresets.filter((p) => p.tier === 'paid').map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="免費模型（零成本試用・有頻率限制）">
                        {modelPresets.filter((p) => p.tier === 'free').map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </optgroup>
                      <option value="__custom__">自訂其他 OpenRouter 模型 ID...</option>
                    </select>

                    {isCustom && (
                      <input
                        type="text"
                        style={{ marginTop: 8 }}
                        value={form.openaiModel}
                        onChange={(e) => setForm({ ...form, openaiModel: e.target.value })}
                        placeholder="貼上 OpenRouter 模型 ID，例如 qwen/qwen3-vl-235b-a22b-instruct"
                      />
                    )}

                    {matchedPreset ? (
                      <div
                        style={{
                          marginTop: 8,
                          padding: '10px 12px',
                          borderRadius: 10,
                          background: matchedPreset.tier === 'free' ? '#f0fdf4' : '#f8fafc',
                          border: `1px solid ${matchedPreset.tier === 'free' ? '#bbf7d0' : 'var(--border)'}`,
                          fontSize: 12.5,
                          lineHeight: 1.6,
                          color: '#334155',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                          <span
                            className="badge"
                            style={{
                              background: matchedPreset.tier === 'free' ? '#dcfce7' : '#dbeafe',
                              color: matchedPreset.tier === 'free' ? '#15803d' : '#1d4ed8',
                              fontWeight: 700,
                            }}
                          >
                            {matchedPreset.tier === 'free' ? '免費' : '收費（按量計費）'}
                          </span>
                          <code style={{ fontSize: 11.5, color: '#475569' }}>{matchedPreset.id}</code>
                        </div>
                        {matchedPreset.tier === 'paid' ? (
                          <>
                            <div>• 參考費率：{matchedPreset.rateText}</div>
                            <div>
                              • 儲值 <strong>US$5</strong> 約可用：<strong>{matchedPreset.estimate5Usd}</strong>
                              <span style={{ color: '#64748b' }}>（依每日約 15 次對話估算）</span>
                            </div>
                          </>
                        ) : (
                          <div>• 費用：<strong>{matchedPreset.rateText}</strong>（{matchedPreset.estimate5Usd}）</div>
                        )}
                        <div style={{ color: '#64748b', marginTop: 2 }}>{matchedPreset.note}</div>
                      </div>
                    ) : (
                      form.openaiModel.trim() && (
                        <div style={{ marginTop: 6, fontSize: 12, color: '#64748b' }}>
                          {form.openaiModel.trim().endsWith(':free')
                            ? '目前為自訂免費模型（實際額度以 OpenRouter 官網為準）。'
                            : '目前為自訂模型（實際費率請參考 OpenRouter 官方 Models 頁面）。'}
                        </div>
                      )
                    )}
                  </>
                );
              })()}
            </div>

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
              </>
            )}

            {section === 'whatsapp' && (
              <>
            <div className="field-row">
              <div className="field">
                <label>時區</label>
                <select
                  value={form.timezone || 'Asia/Hong_Kong'}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                >
                  {!TIMEZONE_OPTIONS.some((o) => o.value === form.timezone) && form.timezone && (
                    <option value={form.timezone}>{form.timezone}</option>
                  )}
                  {TIMEZONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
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

            <div className="field">
              <label>與 WhatSchedule 溝通方式</label>
              <select
                value={form.waListenMode === 'self' ? 'self' : 'whitelist_only'}
                onChange={(e) => {
                  const nextMode = e.target.value as 'self' | 'whitelist_only';
                  setForm((prev) => ({
                    ...prev,
                    waListenMode: nextMode,
                    ...(nextMode === 'self' ? { waNotifyJid: '', waAllowedJids: '' } : {}),
                  }));
                }}
              >
                <option value="self">傳訊息給自己</option>
                <option value="whitelist_only">指定群組</option>
              </select>
            </div>

            <div className="field">
              <label>專屬助理群組 JID（選填，留空＝傳訊息給自己）</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  style={{ flex: 1, minWidth: 200 }}
                  value={form.waNotifyJid || form.waAllowedJids}
                  onChange={(e) => {
                    const v = e.target.value;
                    setForm((prev) => ({ ...prev, waNotifyJid: v, waAllowedJids: v }));
                  }}
                  placeholder="留空＝自己，或按下方按鈕挑選群組"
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
              <div
                style={{
                  marginTop: 10,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#f8fafc',
                  border: '1px solid var(--border)',
                  fontSize: 12.5,
                  color: '#475569',
                  lineHeight: 1.6,
                }}
              >
                <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>
                  💡 推薦用法：建立「只有自己的專屬群組」（可設專屬鈴聲）
                </div>
                <div>1. 在 WhatsApp 建立新群組，先隨便加一位親友，將群組命名為「<strong>行事曆助理</strong>」。</div>
                <div>2. 建好後把剛剛加入的親友<strong>移出群組</strong>，群組就只剩你一個人。</div>
                <div>3. 回到這裡按「<strong>讀取我的 WhatsApp 群組</strong>」點選該群組並儲存設定。</div>
                <div>4. 在 WhatsApp 打開該群組資訊頁即可自訂專屬通知鈴聲，也不會跟「傳訊息給自己」混在一起！</div>
              </div>
            </div>
              </>
            )}

            {section === 'calendar' && (
              <>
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

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                    disabled={
                      icloudBusy ||
                      !form.icloudAppleId ||
                      (!form.icloudAppPassword && !settings.hasIcloudAppPassword)
                    }
                    onClick={handleFetchICloudCalendars}
                  >
                    <Cloud size={14} /> {icloudBusy ? '連線中...' : '連線並讀取 iCloud 日曆'}
                  </button>
                  {(icloudCalendars.length > 0 || form.icloudCalendarUrl) && (
                    <select
                      aria-label="選擇要雙向同步的 iPhone 日曆"
                      value={form.icloudCalendarUrl}
                      onChange={(e) => {
                        const picked = icloudCalendars.find((c) => c.url === e.target.value);
                        setForm({
                          ...form,
                          icloudCalendarUrl: e.target.value,
                          icloudCalendarName: picked?.displayName || form.icloudCalendarName,
                        });
                      }}
                      style={{
                        flex: 1,
                        minWidth: 120,
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        fontSize: 13.5,
                        background: '#fff',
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
                  )}
                </div>

                {form.icloudCalendarUrl && (
                  <div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={icloudBusy}
                      onClick={handleSyncICloudNow}
                    >
                      <RefreshCw size={14} /> 立即雙向同步
                    </button>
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
              </>
            )}

            {section === 'notify' && (
              <>
            <div className="field">
              <label>時區</label>
              <select
                value={form.timezone || 'Asia/Hong_Kong'}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
              >
                {!TIMEZONE_OPTIONS.some((o) => o.value === form.timezone) && form.timezone && (
                  <option value={form.timezone}>{form.timezone}</option>
                )}
                {TIMEZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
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

            <div className="field" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Bell size={15} color="#0284c7" />
                  手機鎖屏推播通知
                </span>
                {pushDeviceCount > 0 && (
                  <span style={{ fontSize: 12, color: '#15803d', fontWeight: 500 }}>
                    已啟用 {pushDeviceCount} 台裝置
                  </span>
                )}
              </label>
              <div className="byok-guide" style={{ background: '#f0f9ff', borderColor: '#bae6fd' }}>
                <div style={{ fontSize: 12.5, color: '#0c4a6e' }}>
                  {needsIosInstall ? (
                    <>
                      <strong>iPhone 開啟步驟：</strong>
                      <br />
                      1. 點擊下方 Safari「<strong>分享</strong>」按鈕 → 選擇「<strong>加入主畫面</strong>」
                      <br />
                      2. 從桌面打開 <strong>WhatSchedule</strong> 圖示 → 回到此處點「開啟此裝置推播通知」即可！
                    </>
                  ) : (
                    <>
                      開啟後，所有行程到點提醒與每日摘要都會直接彈出手機鎖屏通知，<strong>無需長開網頁</strong>（iPhone 請先「加入主畫面」再從桌面圖示開啟）。
                    </>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
                {!pushSubscribed ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={pushBusy || !pushSupported || needsIosInstall}
                    onClick={handleEnablePush}
                  >
                    {pushBusy ? '開啟中...' : '開啟此裝置推播通知'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={pushBusy}
                      onClick={handleTestPush}
                    >
                      {pushBusy ? '發送中...' : '發送測試通知'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={pushBusy}
                      onClick={handleDisablePush}
                    >
                      關閉此裝置通知
                    </button>
                  </>
                )}
                {!pushSubscribed && pushDeviceCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={pushBusy}
                    onClick={handleTestPush}
                  >
                    測試其他已啟用裝置
                  </button>
                )}
                {pushStatus && (
                  <span
                    style={{
                      fontSize: 12.5,
                      color: pushStatus.ok ? '#15803d' : '#b91c1c',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    {pushStatus.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                    {pushStatus.message}
                  </span>
                )}
              </div>
            </div>
              </>
            )}

            {section === 'account' && (
              <>
            <div className="field">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Lock size={15} color="#0f766e" />
                修改擁有者登入密碼（修改後會自動登出其他裝置）
              </label>
              <input
                type="password"
                value={currentPwd}
                onChange={(e) => setCurrentPwd(e.target.value)}
                placeholder="目前密碼"
                autoComplete="current-password"
              />
              <div className="field-row" style={{ marginTop: 6 }}>
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => {
                    setNewPwd(e.target.value);
                    setPwdMsg(null);
                  }}
                  placeholder="新密碼（至少 8 碼）"
                  autoComplete="new-password"
                />
                <input
                  type="password"
                  value={confirmPwd}
                  onChange={(e) => {
                    setConfirmPwd(e.target.value);
                    setPwdMsg(null);
                  }}
                  placeholder="再次輸入新密碼"
                  autoComplete="new-password"
                />
              </div>
              {confirmPwd && newPwd !== confirmPwd && (
                <div style={{ fontSize: 12, color: '#b91c1c', marginTop: 4 }}>
                  兩次輸入的新密碼不一致
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={pwdBusy || !currentPwd || newPwd.length < 8 || newPwd !== confirmPwd}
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

            <div className="field" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Download size={15} color="#2563eb" />
                資料備份與還原
              </label>
              <div style={{ fontSize: 12.5, color: '#475569', marginBottom: 4 }}>
                可完整匯出行程、設定與 WhatsApp 登入憑證。匯入還原後會清除舊登入狀態並自動重啟，請改用備份檔內的帳密登入。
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

            <div className="field" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <RefreshCw size={15} color="#0284c7" />
                系統版本與一鍵更新
              </label>
              <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.55, marginBottom: 6 }}>
                {updateInfo ? (
                  <>
                    目前版本：<code>{updateInfo.currentCommit || '未知'}</code>
                    {' · '}
                    最新版本：<code>{updateInfo.latestCommit || '查詢中'}</code>
                    {updateInfo.hasUpdate ? (
                      <span style={{ color: '#b45309', fontWeight: 600 }}>（有新版本可更新）</span>
                    ) : updateInfo.latestCommit && updateInfo.currentCommit ? (
                      <span style={{ color: '#15803d', fontWeight: 600 }}>（已是最新）</span>
                    ) : null}
                    {updateInfo.latestMessage && (
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                        最新變更：{updateInfo.latestMessage}
                      </div>
                    )}
                    {updateInfo.isDocker && (
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                        目前為 Docker 容器環境，請在雲端平台點擊 Redeploy 或重跑部署腳本升級（不刪資料）。
                      </div>
                    )}
                  </>
                ) : (
                  '可從官方 GitHub 檢查並一鍵更新至最新版（完整保留資料與 WhatsApp 連線）。'
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={updateChecking || updatingApp}
                  onClick={handleCheckUpdate}
                >
                  <RefreshCw size={14} className={updateChecking ? 'spin' : ''} />
                  {updateChecking ? '檢查中...' : '檢查更新'}
                </button>
                {(!updateInfo || updateInfo.canSelfUpdate) && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={
                      updatingApp ||
                      Boolean(
                        updateInfo?.currentCommit &&
                          updateInfo?.latestCommit &&
                          !updateInfo.hasUpdate
                      )
                    }
                    onClick={handleSelfUpdate}
                  >
                    <RefreshCw size={14} className={updatingApp ? 'spin' : ''} />
                    {updatingApp
                      ? '更新重啟中...'
                      : updateInfo?.currentCommit &&
                          updateInfo?.latestCommit &&
                          !updateInfo.hasUpdate
                        ? '已是最新版本'
                        : '立即自動更新'}
                  </button>
                )}
              </div>
              {updateMsg && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: updateMsg.ok ? '#15803d' : '#b91c1c',
                    marginTop: 6,
                  }}
                >
                  {updateMsg.message}
                </div>
              )}
            </div>
              </>
            )}
          </div>

          <div className="modal-footer">
            <span className="field-hint">僅儲存在此帳號的專屬設定中</span>
            <div style={{ display: 'flex', gap: 8 }}>
              {section === 'account' ? (
                <button type="button" className="btn btn-primary" onClick={onClose}>
                  完成
                </button>
              ) : (
                <>
                  <button type="button" className="btn" onClick={onClose} disabled={saving}>
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? '儲存中...' : '儲存設定'}
                  </button>
                </>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
