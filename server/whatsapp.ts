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
import type { WhatsAppStatus } from './types.js';

const DATA_ROOT = process.env.WTSCHEDULER_DATA_DIR
  ? path.resolve(process.env.WTSCHEDULER_DATA_DIR)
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

export class WhatsAppSession {
  readonly userId: string;
  private readonly authDir: string;
  private readonly pool: WhatsAppPool;
  private sock: WASocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private manualDisconnect = false;
  private sentMessageIds = new Map<string, number>();
  private status: WhatsAppStatus = {
    state: 'disconnected',
    qrDataUrl: null,
    phoneNumber: null,
    userName: null,
    selfJid: null,
    lastError: null,
  };

  constructor(userId: string, pool: WhatsAppPool) {
    this.userId = userId;
    this.pool = pool;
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
    if (this.sock && (this.status.state === 'connecting' || this.status.state === 'connected')) {
      return;
    }

    this.manualDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    fs.mkdirSync(this.authDir, { recursive: true });
    this.setStatus({ state: 'connecting', qrDataUrl: null, lastError: null });

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      let version: [number, number, number] | undefined;
      try {
        const fetched = await fetchLatestBaileysVersion();
        version = fetched.version;
      } catch {
        // Fallback to Baileys default version
      }

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.macOS('Wtscheduler'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
            this.setStatus({ state: 'qr', qrDataUrl, lastError: null });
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
          this.setStatus({
            state: 'connected',
            qrDataUrl: null,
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

          this.sock = null;

          if (isLoggedOut) {
            fs.rmSync(this.authDir, { recursive: true, force: true });
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              phoneNumber: null,
              userName: null,
              selfJid: null,
              lastError: 'WhatsApp 已登出，請重新掃描 QR Code 連線。',
            });
            return;
          }

          if (isReplaced) {
            console.warn(`[WhatsApp:${this.userId}] connectionReplaced — stopping auto-reconnect to prevent kick loop`);
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              lastError:
                '此 WhatsApp 連線已被另一個實例或裝置取代，已停止自動重連以防互踢。請確認沒有重複運行中的實例後，再手動點擊「連結 WhatsApp」。',
            });
            return;
          }

          if (this.manualDisconnect) {
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              lastError: null,
            });
            return;
          }

          const delayMs = Math.min(60_000, 3_000 * Math.pow(2, this.reconnectAttempts));
          this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 5);
          this.setStatus({
            state: 'connecting',
            qrDataUrl: null,
            lastError: errMessage,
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
      this.sock = null;
      this.setStatus({ state: 'disconnected', qrDataUrl: null, lastError: errMsg });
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
    this.setStatus({ state: 'disconnected', qrDataUrl: null, lastError: null });
  }

  async logout(): Promise<void> {
    this.manualDisconnect = true;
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
