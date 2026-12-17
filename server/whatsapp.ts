import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
  type WAMessage,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { processAssistantMessage, resolveCanonicalBaseUrl, type AssistantImageInput } from './ai.js';
import {
  getSettings,
  getUserById,
  hasSentMessageId,
  logMessage,
  recordSentMessageId,
} from './db.js';
import type { WhatsAppDiagnosis, WhatsAppStatus } from './types.js';

const RAW_DATA_ROOT = process.env.WHATSCHEDULE_DATA_DIR || process.env.WTSCHEDULER_DATA_DIR;
const DATA_ROOT = RAW_DATA_ROOT
  ? path.resolve(RAW_DATA_ROOT)
  : path.resolve(process.cwd(), 'data');
const AUTH_ROOT = path.join(DATA_ROOT, 'wa-auth');

function normalizeJid(jid?: string | null): string {
  if (!jid) return '';
  return jid.replace(/:\d+@/, '@').toLowerCase();
}

function unwrapMessage(msg: WAMessage): WAMessage['message'] {
  let m = msg.message;
  while (m) {
    if (m.ephemeralMessage?.message) {
      m = m.ephemeralMessage.message;
    } else if (m.viewOnceMessage?.message) {
      m = m.viewOnceMessage.message;
    } else {
      break;
    }
  }
  return m;
}

function extractMessageText(msg: WAMessage): string {
  const m = unwrapMessage(msg);
  if (!m) return '';
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  return '';
}

function getImageMimeType(msg: WAMessage): string | null {
  const m = unwrapMessage(msg);
  if (!m?.imageMessage) return null;
  return m.imageMessage.mimetype || 'image/jpeg';
}

export class PairingError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

// WhatsApp keeps an unpaired socket open for one 60s QR plus roughly five 20s rotations; the code dies with it
const PAIRING_SOCKET_LIFETIME_MS = 160_000;
const PAIRING_EXPIRED_MESSAGE = '配對碼已失效，請重新產生後盡快輸入。';

/** Fields describing the active pairing code; always cleared together */
const NO_PAIRING_CODE = { pairingCode: null, pairingPhone: null, pairingExpiresAt: null } as const;

/** Allowed national-number lengths for common country codes, used to catch a missing country code */
const NATIONAL_LENGTHS: Record<string, number[]> = {
  '1': [10],
  '7': [10],
  '44': [9, 10],
  '60': [8, 9, 10],
  '61': [9],
  '65': [8],
  '81': [9, 10],
  '86': [9, 10, 11],
  '91': [10],
  '852': [8],
  '853': [8],
  '886': [8, 9],
};

function maskPhone(phone: string): string {
  return `***${phone.slice(-4)}`;
}

/** Keep long digit runs (phone numbers, JIDs) out of the logs */
function redactDigits(text: string): string {
  return text.replace(/\d{7,}/g, (d) => maskPhone(d));
}

export function normalizePairingPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()+]/g, '');
  if (!/^\d+$/.test(cleaned)) {
    throw new PairingError('請輸入純數字手機號碼（含國碼，例如 85291234567 或 886912345678）', 400);
  }
  if (cleaned.startsWith('0')) {
    throw new PairingError(
      '請加上國際區碼並去掉開頭的 0（例如台灣 0912345678 請填 886912345678，香港請填 85291234567）',
      400
    );
  }
  if (cleaned.length === 8) {
    throw new PairingError('號碼似乎漏了國碼，請選擇國碼或在前面加上（例如香港 64xxxxxx 請填 85264xxxxxx）', 400);
  }
  if (cleaned.length < 9 || cleaned.length > 15) {
    throw new PairingError('手機號碼長度不正確（含國碼需 9～15 碼）', 400);
  }
  const countryCode = Object.keys(NATIONAL_LENGTHS).find((cc) => cleaned.startsWith(cc));
  if (countryCode) {
    const national = cleaned.slice(countryCode.length);
    if (national.startsWith('0')) {
      throw new PairingError(`請去掉國碼 +${countryCode} 後面的 0`, 400);
    }
    if (!NATIONAL_LENGTHS[countryCode].includes(national.length)) {
      throw new PairingError(`+${countryCode} 的號碼長度不正確，請檢查國碼和號碼是否有漏`, 400);
    }
  }
  return cleaned;
}

/** How far the most recent linking attempt got */
interface LinkAttempt {
  phone: string | null;
  issued: boolean;
  accepted: boolean;
  linked: boolean;
  failure: string | null;
  closeCode: number | null;
}

const MAX_EVENTS = 40;

function describeClose(code: number | undefined, message: string): string {
  switch (code) {
    case DisconnectReason.timedOut:
      return '連線逾時或配對時限已過（408）';
    case DisconnectReason.loggedOut:
      return 'WhatsApp 拒絕登入或已登出此裝置（401）';
    case DisconnectReason.forbidden:
      return 'WhatsApp 拒絕此帳號連線（403）';
    case DisconnectReason.connectionReplaced:
      return '連線被另一個實例取代（440）';
    case DisconnectReason.restartRequired:
      return 'WhatsApp 要求重新連線（515，配對後屬正常）';
    default:
      return `連線中斷（${code ?? '無代碼'}${message ? `：${message}` : ''}）`;
  }
}

export class WhatsAppSession {
  readonly userId: string;
  private readonly authDir: string;
  private readonly pool: WhatsAppPool;
  private readonly socketFactory: typeof makeWASocket;
  private readonly skipVersionFetch: boolean;
  private sock: WASocket | null = null;
  private socketOpenedAt = 0;
  private firstQrAt = 0;
  private pairingIssuedAt = 0;
  private pairingInFlight = false;
  private attempt: LinkAttempt | null = null;
  private events: WhatsAppDiagnosis['events'] = [];
  private qrWaiters: Array<() => void> = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private manualDisconnect = false;
  private sentMessageIds = new Map<string, number>();
  private status: WhatsAppStatus = {
    state: 'disconnected',
    qrDataUrl: null,
    ...NO_PAIRING_CODE,
    pairingCooldownUntil: null,
    phoneNumber: null,
    userName: null,
    selfJid: null,
    lastError: null,
  };

  constructor(
    userId: string,
    pool: WhatsAppPool,
    options?: { socketFactory?: typeof makeWASocket; skipVersionFetch?: boolean }
  ) {
    this.userId = userId;
    this.pool = pool;
    this.socketFactory = options?.socketFactory ?? makeWASocket;
    this.skipVersionFetch = Boolean(options?.skipVersionFetch);
    this.authDir = path.join(AUTH_ROOT, userId);
  }

  getStatus(): WhatsAppStatus {
    return { ...this.status };
  }

  hasSavedSession(): boolean {
    return fs.existsSync(path.join(this.authDir, 'creds.json'));
  }

  private setStatus(partial: Partial<WhatsAppStatus>) {
    this.status = { ...this.status, ...partial };
    this.pool.emit('status', this.userId, this.getStatus());
  }

  /** Kept in memory for the in-app check button, since most owners never see the server log */
  private recordEvent(text: string) {
    this.events.push({ at: Date.now(), text });
    if (this.events.length > MAX_EVENTS) this.events.shift();
  }

  private startAttempt(phone: string | null): LinkAttempt {
    this.attempt = { phone, issued: false, accepted: false, linked: false, failure: null, closeCode: null };
    return this.attempt;
  }

  getDiagnosis(): WhatsAppDiagnosis {
    const result = (level: WhatsAppDiagnosis['level'], title: string, advice: string): WhatsAppDiagnosis => ({
      level,
      title,
      advice,
      events: [...this.events],
    });
    const a = this.attempt;

    if (this.status.state === 'connected') {
      return result('ok', 'WhatsApp 已連線，運作正常', '可按「測試」發送一則測試訊息。');
    }
    if (a?.linked || a?.accepted) {
      return a.closeCode === null || a.closeCode === DisconnectReason.restartRequired
        ? result('info', '手機已接受，正在完成連線', '請等約 30 秒再按一次「檢查」。')
        : result(
            'problem',
            '手機已接受，但之後連線失敗',
            '請按「登出」清除舊資料，再改用 QR Code 重試一次。仍然失敗請複製報告給協助你的人。'
          );
    }
    if (a?.failure) {
      return result(
        'problem',
        '未能產生配對碼',
        `原因：${a.failure}。請等幾分鐘再試，或改用 QR Code；短時間內不要連續重試。`
      );
    }
    if (this.status.pairingCode && a?.phone) {
      return result(
        'info',
        `配對碼有效，但未收到手機 ${a.phone} 的有效輸入`,
        '請在該號碼的 WhatsApp 輸入。如果手機已顯示「無法連結裝置」，請核對號碼和 app（普通版或 Business），或改用 QR Code。'
      );
    }
    if (a?.issued) {
      return result(
        'problem',
        `配對碼已失效，期間沒有收到手機 ${a.phone} 的有效輸入`,
        '可能是太遲輸入、輸入到另一個 WhatsApp 帳號，或被 WhatsApp 拒絕。請改用 QR Code；也失敗的話，隔幾小時再試。'
      );
    }
    if (a) return result('info', '正在產生配對碼', '請稍候再按一次「檢查」。');
    if (this.status.state === 'qr') {
      return result('info', 'QR Code 已準備好，等待手機掃描', '請用手機 WhatsApp 的「已連結的裝置」掃描最新的 QR Code。');
    }
    return this.status.lastError
      ? result('problem', 'WhatsApp 未連線', this.status.lastError)
      : result('info', '還沒有配對記錄', '請先產生配對碼或 QR Code 試一次，失敗後再按「檢查」。記錄在系統重啟後會清空。');
  }

  private rememberSentId(id?: string | null) {
    if (!id) return;
    const now = Date.now();
    this.sentMessageIds.set(id, now);
    try {
      recordSentMessageId(this.userId, id);
    } catch {
      // ignore
    }
    for (const [k, ts] of this.sentMessageIds.entries()) {
      if (now - ts > 10 * 60 * 1000) {
        this.sentMessageIds.delete(k);
      }
    }
  }

  async connect(): Promise<void> {
    if (
      this.sock &&
      (this.status.state === 'connecting' ||
        this.status.state === 'connected' ||
        this.status.state === 'qr')
    ) {
      return;
    }

    this.manualDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    fs.mkdirSync(this.authDir, { recursive: true });
    this.setStatus({ state: 'connecting', qrDataUrl: null, ...NO_PAIRING_CODE, lastError: this.keptNotice() });

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      let version: [number, number, number] | undefined;
      if (!this.skipVersionFetch) {
        try {
          const fetched = await fetchLatestBaileysVersion();
          version = fetched.version;
        } catch {
          // Fallback to Baileys default version
        }
      }

      const sock = this.socketFactory({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.macOS('WhatSchedule'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });

      this.sock = sock;
      this.socketOpenedAt = Date.now();
      this.firstQrAt = 0;

      sock.ev.on('creds.update', saveCreds);

      let codeAcceptedLogged = false;
      sock.ev.on('creds.update', (creds) => {
        // Baileys sets registered once the phone has accepted the code and the key exchange went through
        if (creds.registered && this.status.pairingCode && !codeAcceptedLogged) {
          codeAcceptedLogged = true;
          if (this.attempt) this.attempt.accepted = true;
          this.recordEvent('手機已接受配對碼');
          console.log(`[WhatsApp:${this.userId}] pairing code accepted by phone after ${this.pairingAgeSec()}s`);
        }
      });

      sock.ev.on('connection.update', async (update) => {
        // A replaced socket can report its close late; it must not touch the new socket's status
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (update.isNewLogin) {
          (this.attempt ?? this.startAttempt(null)).linked = true;
          this.recordEvent('裝置連結成功，等待重新連線');
          console.log(`[WhatsApp:${this.userId}] device linked`);
        }

        if (qr) {
          if (!this.firstQrAt) {
            this.firstQrAt = Date.now();
            this.recordEvent('已連到 WhatsApp，等待配對');
          }
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
            if (this.sock !== sock) return;
            // Preserve active pairingCode on subsequent QR rotations
            this.setStatus({ state: 'qr', qrDataUrl, lastError: this.keptNotice() });
            const waiters = this.qrWaiters.splice(0);
            for (const w of waiters) w();
          } catch (err) {
            console.error(`[WhatsApp:${this.userId}] QR DataURL error:`, err);
          }
        }

        if (connection === 'open') {
          this.reconnectAttempts = 0;
          const rawId = sock.user?.id || '';
          const selfJid = normalizeJid(rawId);
          const phoneNumber = selfJid.split('@')[0] || null;
          console.log(`[WhatsApp:${this.userId}] connected`);
          this.recordEvent('WhatsApp 已連線');
          this.attempt = null;
          this.setStatus({
            state: 'connected',
            qrDataUrl: null,
            ...NO_PAIRING_CODE,
            pairingCooldownUntil: null,
            phoneNumber,
            userName: sock.user?.name || null,
            selfJid,
            lastError: null,
          });
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })
            ?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isReplaced = statusCode === DisconnectReason.connectionReplaced;
          const errMessage = lastDisconnect?.error?.message || null;
          const codeExpired =
            Boolean(this.status.pairingCode) && statusCode === DisconnectReason.timedOut;

          console.warn(
            `[WhatsApp:${this.userId}] connection closed: code=${statusCode ?? 'none'} reason="${redactDigits(errMessage || '')}"` +
              (this.status.pairingCode ? ` pairingCodeAge=${this.pairingAgeSec()}s` : '')
          );

          this.recordEvent(describeClose(statusCode, redactDigits(errMessage || '')));
          if (this.attempt) this.attempt.closeCode = statusCode ?? 0;

          this.sock = null;
          this.socketOpenedAt = 0;

          if (isLoggedOut) {
            fs.rmSync(this.authDir, { recursive: true, force: true });
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              ...NO_PAIRING_CODE,
              phoneNumber: null,
              userName: null,
              selfJid: null,
              lastError: 'WhatsApp 已登出，請重新配對或掃描 QR Code 連線。',
            });
            return;
          }

          if (isReplaced) {
            console.warn(`[WhatsApp:${this.userId}] connectionReplaced — stopping auto-reconnect to prevent kick loop`);
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              ...NO_PAIRING_CODE,
              lastError:
                '此 WhatsApp 連線已被另一個實例或裝置取代，已停止自動重連以防互踢。請確認沒有重複運行中的實例後，再手動點擊「連結 WhatsApp」。',
            });
            return;
          }

          if (this.manualDisconnect) {
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              ...NO_PAIRING_CODE,
              lastError: null,
            });
            return;
          }

          // Invalidate any uncompleted pairing code when the socket closes
          const delayMs = Math.min(60_000, 3_000 * Math.pow(2, this.reconnectAttempts));
          this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 5);
          this.setStatus({
            state: 'connecting',
            qrDataUrl: null,
            ...NO_PAIRING_CODE,
            lastError: codeExpired ? PAIRING_EXPIRED_MESSAGE : errMessage,
          });
          this.reconnectTimer = setTimeout(() => {
            this.connect().catch((e) =>
              console.error(`[WhatsApp:${this.userId}] Reconnect failed:`, e)
            );
          }, delayMs);
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) {
          await this.handleIncomingMessage(msg).catch((err) => {
            console.error(`[WhatsApp:${this.userId}] handleIncomingMessage error:`, err);
          });
        }
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[WhatsApp:${this.userId}] connect error:`, err);
      this.recordEvent(`無法建立連線：${redactDigits(errMsg)}`);
      this.sock = null;
      this.setStatus({ state: 'disconnected', qrDataUrl: null, ...NO_PAIRING_CODE, lastError: errMsg });
    }
  }

  /** The expiry notice has to survive the automatic reconnect that follows it */
  private keptNotice(): string | null {
    return this.status.lastError === PAIRING_EXPIRED_MESSAGE ? PAIRING_EXPIRED_MESSAGE : null;
  }

  private pairingAgeSec(): number {
    return Math.round((Date.now() - this.pairingIssuedAt) / 1000);
  }

  async requestPairingCode(rawPhone: string): Promise<WhatsAppStatus> {
    if (this.status.state === 'connected') {
      throw new PairingError('WhatsApp 已連線，無需重新配對', 409);
    }

    const phone = normalizePairingPhone(rawPhone);
    const now = Date.now();
    if (this.status.pairingCooldownUntil && now < this.status.pairingCooldownUntil) {
      const remain = Math.ceil((this.status.pairingCooldownUntil - now) / 1000);
      throw new PairingError(`請等待 ${remain} 秒後再重新產生配對碼（避免觸發 WhatsApp 風控）`, 429);
    }
    if (this.pairingInFlight) {
      throw new PairingError('正在產生配對碼，請稍候...', 429);
    }

    this.pairingInFlight = true;
    console.log(`[WhatsApp:${this.userId}] pairing code requested for ${maskPhone(phone)}`);
    const attempt = this.startAttempt(maskPhone(phone));
    this.recordEvent(`要求配對碼（號碼 ${maskPhone(phone)}）`);
    try {
      // If an unlinked socket has been open > 15s, close it first so we get a fresh pairing window without duplicate sockets
      if (this.sock && Date.now() - this.socketOpenedAt > 15_000) {
        await this.disconnect();
        await new Promise((r) => setTimeout(r, 300));
      }

      if (!this.sock) {
        await this.connect();
      }

      // Wait until the socket emits its first QR readiness event (max 15s)
      if (this.status.state !== 'qr') {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.qrWaiters = this.qrWaiters.filter((fn) => fn !== onReady);
            reject(new PairingError('等待 WhatsApp 連線逾時，請稍後再試', 504));
          }, 15_000);
          const onReady = () => {
            clearTimeout(timer);
            resolve();
          };
          this.qrWaiters.push(onReady);
        });
      }

      if (!this.sock) {
        throw new PairingError('WhatsApp 連線已中斷，請重新點擊產生配對碼', 503);
      }

      const rawCode = await this.sock.requestPairingCode(phone);
      this.pairingIssuedAt = Date.now();
      const formatted =
        rawCode && rawCode.length === 8
          ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}`
          : rawCode;

      this.setStatus({
        pairingCode: formatted || null,
        pairingPhone: phone,
        pairingExpiresAt: (this.firstQrAt || this.pairingIssuedAt) + PAIRING_SOCKET_LIFETIME_MS,
        pairingCooldownUntil: Date.now() + 60_000,
        lastError: null,
      });
      console.log(`[WhatsApp:${this.userId}] pairing code issued for ${maskPhone(phone)}`);
      attempt.issued = true;
      this.recordEvent('已發出配對碼');

      return this.getStatus();
    } catch (err) {
      const reason = redactDigits(err instanceof Error ? err.message : String(err));
      console.warn(`[WhatsApp:${this.userId}] pairing code request failed for ${maskPhone(phone)}: ${reason}`);
      attempt.failure = reason;
      this.recordEvent(`產生配對碼失敗：${reason}`);
      throw err;
    } finally {
      this.pairingInFlight = false;
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // ignore
      }
      this.sock = null;
    }
    this.setStatus({ state: 'disconnected', qrDataUrl: null, ...NO_PAIRING_CODE, lastError: null });
  }

  async logout(): Promise<void> {
    this.manualDisconnect = true;
    this.attempt = null;
    this.recordEvent('已按登出並清除配對資料');
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        try {
          this.sock.end(undefined);
        } catch {
          // ignore
        }
      }
      this.sock = null;
    }
    fs.rmSync(this.authDir, { recursive: true, force: true });
    this.setStatus({
      state: 'disconnected',
      qrDataUrl: null,
      ...NO_PAIRING_CODE,
      phoneNumber: null,
      userName: null,
      selfJid: null,
      lastError: null,
    });
  }

  async sendMessage(jid: string, text: string): Promise<boolean> {
    if (!this.sock || this.status.state !== 'connected') {
      return false;
    }
    const sent = await this.sock.sendMessage(jid, { text });
    this.rememberSentId(sent?.key?.id);
    return true;
  }

  async sendToSelf(text: string): Promise<boolean> {
    const settings = getSettings(this.userId);
    const targetJid = settings.waNotifyJid?.trim() || this.status.selfJid;
    if (!targetJid) return false;
    return this.sendMessage(targetJid, text);
  }

  async listGroups(): Promise<Array<{ jid: string; subject: string }>> {
    if (!this.sock || this.status.state !== 'connected') {
      throw new Error('WhatsApp 尚未連線');
    }
    const groups = await this.sock.groupFetchAllParticipating();
    return Object.values(groups)
      .map((g) => ({ jid: g.id, subject: g.subject || g.id }))
      .sort((a, b) => a.subject.localeCompare(b.subject, 'zh-Hant'));
  }

  private isAllowedChat(remoteJid: string): boolean {
    const normalizedRemote = normalizeJid(remoteJid);
    if (!normalizedRemote || normalizedRemote === 'status@broadcast') return false;

    const settings = getSettings(this.userId);
    const credsMe = this.sock?.authState?.creds?.me as { id?: string; lid?: string } | undefined;
    const selfJid = normalizeJid(this.sock?.user?.id || credsMe?.id);
    const selfLid = normalizeJid(
      (this.sock?.user as { lid?: string } | undefined)?.lid || credsMe?.lid
    );
    const isSelfChat =
      (Boolean(selfJid) && normalizedRemote === selfJid) ||
      (Boolean(selfLid) && normalizedRemote === selfLid);

    if (settings.waListenMode === 'self') {
      return isSelfChat;
    }

    if (settings.waListenMode === 'whitelist' && isSelfChat) {
      return true;
    }

    // Both 'whitelist' and 'whitelist_only' allow explicitly listed JIDs (and waNotifyJid)
    const allowed = [
      ...settings.waAllowedJids.split(','),
      settings.waNotifyJid || '',
    ]
      .map((s) => normalizeJid(s.trim()))
      .filter(Boolean);
    return allowed.includes(normalizedRemote);
  }

  private async handleIncomingMessage(msg: WAMessage): Promise<void> {
    const msgId = msg.key.id;
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || !msgId) return;

    // P0 Security: Only process messages sent by the account owner (fromMe === true),
    // and strictly exclude messages sent by this bot itself (persisted in SQLite across restarts).
    if (!msg.key.fromMe) return;
    if (this.sentMessageIds.has(msgId) || hasSentMessageId(msgId)) return;

    // P0 Privacy: Check allowed chat BEFORE extracting text or logging anything
    if (!this.isAllowedChat(remoteJid)) return;

    const rawText = extractMessageText(msg).trim();
    const imageMime = getImageMimeType(msg);
    if (!rawText && !imageMime) return;

    const settings = getSettings(this.userId);
    const prefix = settings.waTriggerPrefix.trim();
    let cleanText = rawText;

    if (prefix) {
      if (!rawText.startsWith(prefix)) return;
      cleanText = rawText.slice(prefix.length).trim();
      if (!cleanText && !imageMime) return;
    }

    // Built-in quick shortcut: /board
    if (!imageMime && /^(\/board|\/link|\/看板|看板網址)$/i.test(cleanText)) {
      const baseUrl = resolveCanonicalBaseUrl(this.userId);
      const boardUrl = `${baseUrl}/board`;
      const reply = `📌 你的專屬行事曆＆待辦看板（需登入 Session，長按此訊息可「釘選置頂」）：\n${boardUrl}`;
      await this.sendMessage(remoteJid, reply);
      return;
    }

    let imageInput: AssistantImageInput | undefined;
    if (imageMime && this.sock) {
      try {
        const buffer = (await downloadMediaMessage(
          msg,
          'buffer',
          {},
          {
            logger: pino({ level: 'silent' }),
            reuploadRequest: this.sock.updateMediaMessage,
          }
        )) as Buffer;
        if (buffer && buffer.length > 0) {
          imageInput = {
            base64: buffer.toString('base64'),
            mimeType: imageMime,
          };
        }
      } catch (err) {
        console.error(`[WhatsApp:${this.userId}] downloadMediaMessage error:`, err);
      }
    }

    const logDisplayText = imageInput
      ? cleanText
        ? `🖼️ [圖片] ${cleanText}`
        : '🖼️ [圖片]'
      : cleanText;

    const inLog = logMessage(this.userId, {
      channel: 'whatsapp',
      senderJid: remoteJid,
      direction: 'in',
      text: logDisplayText,
    });
    this.pool.emit('message', this.userId, inLog);

    const result = await processAssistantMessage(this.userId, cleanText, 'whatsapp', imageInput);

    // If reply contains a /board URL alongside other text, split the URL into a separate message for easy pinning
    const boardUrlMatch = result.reply.match(/https?:\/\/[^\s]+\/board(?:\?[^\s]*)?/i);
    if (boardUrlMatch && result.reply.trim() !== boardUrlMatch[0]) {
      const boardUrl = boardUrlMatch[0];
      const mainText = result.reply
        .replace(new RegExp(`^.*${boardUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`, 'gm'), '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (mainText) {
        await this.sendMessage(remoteJid, mainText);
      }
      await this.sendMessage(remoteJid, boardUrl);
    } else {
      await this.sendMessage(remoteJid, result.reply);
    }

    const outLog = logMessage(this.userId, {
      channel: 'whatsapp',
      senderJid: remoteJid,
      direction: 'out',
      text: result.reply,
    });
    this.pool.emit('message', this.userId, outLog);

    if (result.mutated) {
      this.pool.emit('events_updated', this.userId);
    }
  }
}

export class WhatsAppPool extends EventEmitter {
  private sessions = new Map<string, WhatsAppSession>();

  getSession(userId: string): WhatsAppSession {
    let session = this.sessions.get(userId);
    if (!session) {
      session = new WhatsAppSession(userId, this);
      this.sessions.set(userId, session);
    }
    return session;
  }

  autoConnectSavedSessions(): void {
    if (!fs.existsSync(AUTH_ROOT)) return;
    const entries = fs.readdirSync(AUTH_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const userId = entry.name;
      if (!getUserById(userId)) continue;
      const session = this.getSession(userId);
      if (session.hasSavedSession()) {
        console.log(`[WhatsApp] auto-reconnecting saved session for user ${userId.slice(0, 8)}...`);
        session.connect().catch((err) => {
          console.error(`[WhatsApp:${userId}] Auto-connect failed:`, err);
        });
      }
    }
  }

  async disconnectAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      tasks.push(session.disconnect());
    }
    await Promise.allSettled(tasks);
  }
}

export const whatsappPool = new WhatsAppPool();
