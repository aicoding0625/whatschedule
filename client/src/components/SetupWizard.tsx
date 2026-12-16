import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Rocket,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';

interface Props {
  onBack: () => void;
}

const TOTAL_STEPS = 6;

const STEP_LABELS = [
  '1. 開通雲端',
  '2. 一鍵裝主機',
  '3. 領 AI Key',
  '4. 綁定 AI',
  '5. 掃碼 WhatsApp',
  '6. 連 iPhone 日曆',
];

export function SetupWizard({ onBack }: Props) {
  const [cloud, setCloud] = useState<'oracle' | 'gcp'>('oracle');
  const [step, setStep] = useState(1);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedClose, setCopiedClose] = useState(false);
  const [copiedUpdate, setCopiedUpdate] = useState(false);
  const [vmUrl, setVmUrl] = useState('');

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://whatschedule.aicoding0625.com';
  const deployCmd =
    cloud === 'oracle'
      ? `curl -sSL ${origin}/install/oci-deploy.sh | bash`
      : `curl -sSL ${origin}/install/gcp-deploy.sh | bash`;
  const closeFirewallCmd = `gcloud compute firewall-rules delete allow-whatschedule-3001 --quiet`;
  const updateVmCmd = `gcloud compute ssh whatschedule-vm --zone=us-west1-b --command="curl -fsSL ${origin}/install/vm-setup.sh | sudo bash"`;

  const normalizedVmUrl = vmUrl.trim()
    ? vmUrl.trim().startsWith('http')
      ? vmUrl.trim().replace(/\/+$/, '')
      : `https://${vmUrl.trim().replace(/\/+$/, '')}`
    : '';

  const copyText = async (text: string, which: 'deploy' | 'close' | 'update') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'deploy') {
        setCopiedCmd(true);
        setTimeout(() => setCopiedCmd(false), 2000);
      } else if (which === 'update') {
        setCopiedUpdate(true);
        setTimeout(() => setCopiedUpdate(false), 2000);
      } else {
        setCopiedClose(true);
        setTimeout(() => setCopiedClose(false), 2000);
      }
    } catch {
      // ignore
    }
  };

  return (
    <div className="wizard-shell">
      <div className="card wizard-card">
        <div className="wizard-topbar">
          <button className="btn btn-sm" onClick={onBack}>
            <ArrowLeft size={14} /> 返回登入頁
          </button>
          <span className="wizard-step-pill">
            步驟 {step} / {TOTAL_STEPS}：{STEP_LABELS[step - 1]}
          </span>
        </div>

        <div className="wizard-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="brand-icon" style={{ width: 38, height: 38 }}>
              <Rocket size={20} />
            </div>
            <div>
              <div style={{ fontSize: 18, fontWeight: 800 }}>
                6 步建立你自己的 24 小時 WhatsApp AI 行事曆
              </div>
              <div style={{ fontSize: 12.5, color: '#64748b' }}>
                全程約 8 分鐘・不存任何資料在本站・裝好後永久免費跑在你自己的雲端主機
              </div>
            </div>
          </div>

          <div className="wizard-progress">
            {Array.from({ length: TOTAL_STEPS }, (_, i) => (
              <button
                key={i}
                type="button"
                className={`wizard-dot ${i + 1 === step ? 'active' : i + 1 < step ? 'done' : ''}`}
                onClick={() => setStep(i + 1)}
                title={STEP_LABELS[i]}
              >
                {i + 1 < step ? <Check size={12} /> : i + 1}
              </button>
            ))}
          </div>
        </div>

        <div className="wizard-body">
          {step === 1 && (
            <div className="wizard-section">
              <div className="auth-tabs" style={{ maxWidth: 360 }}>
                <button
                  type="button"
                  className={`auth-tab ${cloud === 'oracle' ? 'active' : ''}`}
                  onClick={() => setCloud('oracle')}
                >
                  Oracle Cloud（推薦・免預付）
                </button>
                <button
                  type="button"
                  className={`auth-tab ${cloud === 'gcp' ? 'active' : ''}`}
                  onClick={() => setCloud('gcp')}
                >
                  Google Cloud
                </button>
              </div>

              {cloud === 'oracle' ? (
                <>
                  <h3>
                    <Cloud size={18} color="#2563eb" /> 步驟 1：申請 Oracle Cloud 永久免費帳號（約 2 分鐘）
                  </h3>
                  <p>
                    Oracle Cloud 提供 <strong>2 台永久免費 Linux 主機（Always Free）</strong>
                    ，只做約 $1 美金臨時信用卡驗證並自動退還，<strong>不用預付 HK$250</strong>。
                  </p>

                  <ol className="wizard-list">
                    <li>點擊下方按鈕前往 <strong>Oracle Cloud Free Tier</strong> 註冊頁，填寫姓名與 Email 驗證信箱。</li>
                    <li>
                      選擇 <strong>Home Region（主區域）</strong> 時，建議選<strong>美國機房</strong>（例如{' '}
                      <code>US West (San Jose)</code> 或 <code>US West (Phoenix)</code>）— 之後主機還能免翻牆直連免費 Google Gemini！
                    </li>
                    <li>填寫地址並綁定信用卡完成身份驗證（驗證扣款會自動退還，不會收月費）。</li>
                    <li>
                      註冊完成並登入 <strong>Oracle Cloud 控制台（cloud.oracle.com）</strong> 後，不用手動建機器，直接點「下一步」！
                    </li>
                  </ol>

                  <a
                    href="https://signup.cloud.oracle.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary"
                    style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                  >
                    <ExternalLink size={15} /> 前往 Oracle Cloud 申請永久免費帳號
                  </a>
                </>
              ) : (
                <>
                  <h3>
                    <Cloud size={18} color="#2563eb" /> 步驟 1：申請 Google Cloud 永久免費帳號（約 2 分鐘）
                  </h3>
                  <p>
                    Google Cloud 提供 <strong>1 台永久免費的美國 <code>e2-micro</code> 主機</strong>。
                  </p>
                  <ol className="wizard-list">
                    <li>點擊下方按鈕開啟 Google Cloud 免費試用頁並登入 Google 帳號。</li>
                    <li>綁定信用卡驗證身份（注意：香港部分扣帳卡／虛擬卡可能被要求可退還預付金，若遇到建議切回左側 <strong>Oracle Cloud</strong>）。</li>
                    <li>看到 Google Cloud Console 主畫面即可，直接按「下一步」。</li>
                  </ol>
                  <a
                    href="https://console.cloud.google.com/freetrial"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary"
                    style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                  >
                    <ExternalLink size={15} /> 前往 Google Cloud 開通免費帳號
                  </a>
                </>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="wizard-section">
              <h3>
                <Terminal size={18} color="#16a34a" /> 步驟 2：一鍵在{' '}
                {cloud === 'oracle' ? 'Oracle Cloud' : 'Google Cloud'} 安裝 Baileys（約 2 分鐘）
              </h3>
              <p>
                不用懂任何 Linux 指令！照以下順序貼上<strong>一行指令</strong>，系統會自動建立網路、開好防火牆、建好免費主機並安裝所有程式：
              </p>

              {cloud === 'oracle' ? (
                <ol className="wizard-list">
                  <li>先點下方灰色方框裡的「<strong>複製指令</strong>」。</li>
                  <li>
                    點綠色按鈕開啟 <strong>Oracle Cloud 控制台</strong> → 點右上角的「<strong><code>&gt;_</code>（Developer Tools → Cloud Shell）</strong>」打開黑色終端機。
                  </li>
                  <li>
                    等黑色視窗出現提示字元（如 <code>xxx@cloudshell:~ $</code>）後，<strong>貼上剛才複製的指令並按 Enter</strong>。
                  </li>
                  <li>
                    腳本會自動建立 <code>whatschedule-vm</code>（Always Free 永久免費機型）、開放 3001 埠、安裝 Node 22 + Baileys，並<strong>自動等到服務上線才印出網址</strong>（約 1.5～2 分鐘）。
                  </li>
                  <li>
                    看到「<strong>🎉 全部安裝完成且服務已上線！</strong>」與你的專屬 HTTPS 網址（格式如 <code>https://129.xxx.xxx.xxx.sslip.io</code>）後，複製貼到下方輸入框即可！
                  </li>
                </ol>
              ) : (
                <ol className="wizard-list">
                  <li>先點下方灰色方框裡的「<strong>複製指令</strong>」。</li>
                  <li>
                    點綠色按鈕開啟 <strong>Google Cloud Shell</strong>，若跳出授權視窗點「<strong>繼續 / 授權</strong>」。
                  </li>
                  <li>
                    等黑色視窗出現提示字元後，<strong>貼上剛才複製的指令並按 Enter</strong>。
                  </li>
                  <li>
                    腳本會自動選專案、綁定免費帳單、建立美國 <code>e2-micro</code>、自動申請免費 HTTPS（Caddy）並等到服務上線（約 1.5～2 分鐘）。
                  </li>
                  <li>
                    看到「<strong>🎉 全部安裝完成且服務已上線！</strong>」與專屬 HTTPS 網址（格式如 <code>https://34.82.xxx.xxx.sslip.io</code>）後，複製貼到下方輸入框即可！
                  </li>
                </ol>
              )}

              <div className="code-box">
                <code>{deployCmd}</code>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => copyText(deployCmd, 'deploy')}
                >
                  {copiedCmd ? <Check size={14} /> : <Copy size={14} />}
                  {copiedCmd ? '已複製' : '複製指令'}
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a
                  href={cloud === 'oracle' ? 'https://cloud.oracle.com' : 'https://shell.cloud.google.com'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-wa"
                  style={{ textDecoration: 'none' }}
                >
                  <ExternalLink size={15} />{' '}
                  {cloud === 'oracle' ? '開啟 Oracle Cloud 控制台（右上角 >_）' : '開啟 Google Cloud Shell'}
                </a>
              </div>

              <div className="field" style={{ marginTop: 4 }}>
                <label>貼上剛才終端機印出的「你的專屬主機網址」：</label>
                <input
                  type="text"
                  placeholder="例如：https://34.82.xxx.xxx.sslip.io"
                  value={vmUrl}
                  onChange={(e) => setVmUrl(e.target.value)}
                />
                <span className="field-hint">
                  這個網址只暫存在你目前的瀏覽器裡，不會傳給我們。
                </span>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="wizard-section">
              <h3>
                <Sparkles size={18} color="#7c3aed" /> 步驟 3：申請 AI 大腦的 API Key（約 1 分鐘）
              </h3>
              <p>
                挑<strong>其中一家</strong>申請一組 API Key 複製下來即可（之後隨時可以在設定頁更換）：
              </p>

              <div className="wizard-links">
                <a
                  href="https://openrouter.ai/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wizard-link-card"
                >
                  <div>
                    <strong>推薦 A｜OpenRouter（免翻牆・免費看圖＋可選多模型）</strong>
                    <div className="field-hint">
                      操作：點進去用 Google 帳號登入 → 點「Create Key」→ 隨便取個名字 → 複製 <code>sk-or-...</code> 開頭的金鑰。免綁卡就有免費看圖模型！
                    </div>
                  </div>
                  <ExternalLink size={16} style={{ flexShrink: 0 }} />
                </a>

                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wizard-link-card"
                >
                  <div>
                    <strong>推薦 B｜Google Gemini（美國主機免費・看圖最強）</strong>
                    <div className="field-hint">
                      操作：用 Gmail 登入 → 點「Create API key」→ 複製 <code>AIza...</code> 開頭的金鑰。
                      <br />
                      ⚠️ 若你目前人在香港，開啟 AI Studio 網頁領 Key 時需先開 VPN；領完 Key 之後，你的美國主機就能免 VPN 永久免費直連！
                    </div>
                  </div>
                  <ExternalLink size={16} style={{ flexShrink: 0 }} />
                </a>

                <a
                  href="https://platform.deepseek.com/api_keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wizard-link-card"
                >
                  <div>
                    <strong>推薦 C｜DeepSeek（免翻牆・純文字中文超準）</strong>
                    <div className="field-hint">
                      操作：登入 DeepSeek 開放平台 → 左側點「API keys」→ 建立並複製 <code>sk-...</code> 金鑰。（注意：DeepSeek 僅支援文字，不支援看圖）
                    </div>
                  </div>
                  <ExternalLink size={16} style={{ flexShrink: 0 }} />
                </a>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="wizard-section">
              <h3>
                <Sparkles size={18} color="#2563eb" /> 步驟 4：打開你的專屬主機並接上 AI（約 1 分鐘）
              </h3>
              <ol className="wizard-list">
                <li>
                  點擊下方按鈕打開你自己的主機網址（<code>{normalizedVmUrl || 'https://你的主機IP.sslip.io'}</code>）。
                  <br />
                  <span className="field-hint">
                    如果剛點開顯示「無法連線」，代表步驟 2 的背景安裝還在跑，等 30 秒再重新整理即可！
                  </span>
                </li>
                <li>
                  在登入畫面切換到「<strong>註冊新帳號</strong>」分頁 → 自訂一組只有你知道的帳號和密碼（至少 6 碼）→ 點「<strong>建立帳號並登入</strong>」。
                </li>
                <li>
                  登入後點右上角「<strong>設定</strong>」→ 點選你在步驟 3 申請的 AI 服務按鈕（例如 OpenRouter / Gemini / DeepSeek）→ 把剛才複製的 API Key 貼進去。
                </li>
                <li>
                  點「<strong>測試 AI 連線</strong>」，確認出現綠色「<strong>連線成功</strong>」後，按右下角「<strong>儲存設定</strong>」。
                </li>
              </ol>

              {normalizedVmUrl ? (
                <a
                  href={normalizedVmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary"
                  style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                >
                  <ExternalLink size={15} /> 開啟我的專屬主機（{normalizedVmUrl}）
                </a>
              ) : (
                <div className="wizard-tip">
                  <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    你還沒在步驟 2 貼上主機網址；你可以點「上一步」貼上，或直接在瀏覽器開終端機印出的{' '}
                    <code>http://IP:3001</code>。
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 5 && (
            <div className="wizard-section">
              <h3>
                <Smartphone size={18} color="#16a34a" /> 步驟 5：掃 QR Code 把你的 WhatsApp 接到主機（約 30 秒）
              </h3>
              <ol className="wizard-list">
                <li>
                  在你專屬主機的網頁中，找到「<strong>WhatsApp 連線狀態</strong>」卡片，點綠色按鈕「<strong>連結 WhatsApp</strong>」。
                </li>
                <li>等待約 3～5 秒，畫面上會出現一個黑白 <strong>QR Code</strong>。</li>
                <li>
                  拿起你的手機打開 <strong>WhatsApp</strong>：
                  <ul style={{ marginTop: 6, paddingLeft: 18 }}>
                    <li>
                      <strong>iPhone</strong>：點右下角「<strong>設定</strong>」→「<strong>已連結的裝置</strong>」→「<strong>連結裝置</strong>」→ 掃描網頁上的 QR Code。
                    </li>
                    <li>
                      <strong>Android</strong>：點右上角「<strong>⋮</strong>」→「<strong>已連結的裝置</strong>」→「<strong>連結裝置</strong>」→ 掃描 QR Code。
                    </li>
                  </ul>
                </li>
                <li>
                  等網頁狀態變成綠燈「<strong>WhatsApp 已連線</strong>」，點一下「<strong>發送測試訊息</strong>」。
                </li>
                <li>
                  打開手機 WhatsApp → 點「新對話」→ 點最上方的「<strong>你自己（Message Yourself）</strong>」，確認有收到助理發來的歡迎訊息！
                </li>
              </ol>

              {normalizedVmUrl && (
                <a
                  href={normalizedVmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-wa"
                  style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                >
                  <ExternalLink size={15} /> 前往我的主機連結 WhatsApp
                </a>
              )}
            </div>
          )}

          {step === 6 && (
            <div className="wizard-section">
              <h3>
                <Calendar size={18} color="#0284c7" /> 步驟 6：連結 Apple iPhone 原生日曆（約 1 分鐘）
              </h3>
              <ol className="wizard-list">
                <li>
                  點下方按鈕打開 <strong>account.apple.com</strong> 並登入你的 Apple ID。
                </li>
                <li>
                  點「<strong>登入與安全性</strong>（Sign-In and Security）」→ 點「<strong>App 專用密碼</strong>（App-Specific Passwords）」→ 點「<strong>產生 App 專用密碼</strong>」。
                </li>
                <li>
                  名稱輸入 <code>Whatschedule</code> → 驗證你的 Apple 密碼 → <strong>複製畫面上那組 16 位英文字母密碼</strong>（格式如 <code>abcd-efgh-ijkl-mnop</code>）。
                </li>
                <li>
                  回到你自己的主機網頁 → 點右上角「<strong>設定</strong>」→ 滑到最下方勾選「<strong>Apple iCloud 行事曆雙向同步</strong>」。
                </li>
                <li>
                  輸入你的 <strong>Apple ID（Email）</strong> 與剛才複製的 <strong>App 專用密碼</strong> → 點「<strong>連線並讀取 iCloud 日曆</strong>」。
                </li>
                <li>
                  在下拉選單選擇你 iPhone 常用的日曆（例如「行事曆」或「家庭」）→ 點「<strong>立即雙向同步</strong>」→ 按「<strong>儲存設定</strong>」！
                </li>
              </ol>

              <a
                href="https://account.apple.com"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary"
                style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
              >
                <ExternalLink size={15} /> 前往 account.apple.com 產生 App 專用密碼
              </a>

              <div className="byok-guide" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontWeight: 700,
                    color: '#166534',
                    fontSize: 13.5,
                  }}
                >
                  <ShieldCheck size={16} /> 全部搞定！以後不用再開任何網頁了
                </div>
                <div style={{ fontSize: 12.5, color: '#15803d' }}>
                  現在只要在手機 WhatsApp 的「傳訊息給自己」直接打字（如「明天下午三點開會」）或傳截圖，就會自動同步進你的 iPhone 原生日曆並在開始前提醒你！
                  <br />
                  <br />
                  <strong>🔒（選配）想徹底關閉網頁設定入口？</strong>
                  全部設完後，可在 Cloud Shell 執行下方指令關閉 3001 埠，背景仍會 24 小時繼續運作：
                </div>
                <div className="code-box" style={{ background: '#fff' }}>
                  <code>{closeFirewallCmd}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText(closeFirewallCmd, 'close')}
                  >
                    {copiedClose ? <Check size={14} /> : <Copy size={14} />}
                    {copiedClose ? '已複製' : '複製'}
                  </button>
                </div>
                <div style={{ fontSize: 12.5, color: '#15803d', marginTop: 6 }}>
                  <strong>🔄 日後一鍵更新你的 GCP 主機到最新版（保留所有資料與 WhatsApp 連線）：</strong>
                </div>
                <div className="code-box" style={{ background: '#fff' }}>
                  <code>{updateVmCmd}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText(updateVmCmd, 'update')}
                  >
                    {copiedUpdate ? <Check size={14} /> : <Copy size={14} />}
                    {copiedUpdate ? '已複製' : '複製'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="wizard-footer">
          <button
            type="button"
            className="btn"
            disabled={step === 1}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
          >
            <ArrowLeft size={15} /> 上一步
          </button>

          {step < TOTAL_STEPS ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setStep((s) => Math.min(TOTAL_STEPS, s + 1))}
            >
              下一步 <ArrowRight size={15} />
            </button>
          ) : (
            <button type="button" className="btn btn-wa" onClick={onBack}>
              <CheckCircle2 size={15} /> 完成設定
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
