import 'dotenv/config';
import Database from 'better-sqlite3';
import cors from 'cors';
import express, { type Response } from 'express';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { processAssistantMessage, resolveCanonicalBaseUrl } from './ai.js';
import { checkUpdateStatus, getCurrentCommit, registerRestartHandler, triggerSelfUpdate } from './updater.js';
import { getVapidPublicKey, sendWebPushToUser } from './webpush.js';
import {
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
  type AuthedRequest,
} from './auth.js';
import {
  authenticateSingleOwner,
  authenticateUser,
  backupDatabase,
  changeUserPassword,
  closeDatabase,
  countPushSubscriptions,
  countUsers,
  createEvent,
  createSession,
  createTodo,
  createUser,
  deleteEvent,
  deletePushSubscription,
  deleteSession,
  deleteTodo,
  ensureOwnerFromEnv,
  seedRailwayTrialReminderIfNeeded,
  getDataDir,
  getDbPath,
  getEventById,
  getMaskedSettings,
  getSettings,
  getUserById,
  getSingleOwnerUser,
  getUserByUsername,
  hashPassword,
  isMaskedSecret,
  listEvents,
  listRecentMessages,
  listTodos,
  logMessage,
  resetUserPasswordById,
  setRawSettingValue,
  updateEvent,
  updateSettings,
  updateTodo,
  upsertPushSubscription,
  validateStrongPassword,
  verifyPassword,
} from './db.js';

const execFileAsync = promisify(execFile);
import {
  deleteEventFromICloud,
  listICloudCalendars,
  pushEventToICloud,
  syncUserGoogleIcs,
  syncUserICloud,
} from './icloud.js';
import { sendDigestNow, startReminderScheduler, stopReminderScheduler } from './scheduler.js';
import type { AppSettings, ChatMessageLog, WhatsAppStatus } from './types.js';
import { PairingError, whatsappPool } from './whatsapp.js';

process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
});

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const SINGLE_OWNER_MODE = process.env.SINGLE_OWNER_MODE !== 'false';

let APP_VERSION = '1.0.0';
try {
  const pkgPath = path.resolve(process.cwd(), 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (typeof pkg.version === 'string') APP_VERSION = pkg.version;
} catch {
  // ignore
}

// --- Simple in-memory IP Rate Limiter for Auth endpoints ---
const authRateMap = new Map<string, { count: number; resetAt: number }>();
const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_RATE_MAX = 15;

function authRateLimit(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = authRateMap.get(ip);
  if (!entry || now > entry.resetAt) {
    authRateMap.set(ip, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    next();
    return;
  }
  entry.count += 1;
  if (entry.count > AUTH_RATE_MAX) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({
      error: `嘗試次數過多，請於 ${Math.ceil(retryAfterSec / 60)} 分鐘後再試`,
    });
    return;
  }
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of authRateMap.entries()) {
    if (now > entry.resetAt) authRateMap.delete(ip);
  }
}, 5 * 60 * 1000).unref();

app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '15mb' }));

// --- Per-user Server-Sent Events (SSE) ---
const sseClientsByUser = new Map<string, Set<Response>>();

function broadcastSse(userId: string, event: string, data: unknown): void {
  const clients = sseClientsByUser.get(userId);
  if (!clients || clients.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

whatsappPool.on('status', (userId: string, status: WhatsAppStatus) => {
  broadcastSse(userId, 'whatsapp_status', status);
});

whatsappPool.on('message', (userId: string, msg: ChatMessageLog) => {
  broadcastSse(userId, 'new_message', msg);
});

whatsappPool.on('events_updated', (userId: string) => {
  broadcastSse(userId, 'events_updated', { ts: Date.now() });
});

// --- Health (public) ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: SINGLE_OWNER_MODE ? 'single-owner' : 'multi-user',
    version: APP_VERSION,
  });
});

// --- Legacy Installer Bundle (paused) ---
app.get(['/install/wtscheduler-bundle.tar.gz', '/install/whatschedule-bundle.tar.gz'], (_req, res) => {
  // Only serve an explicitly built legacy-compatible hotfix bundle (never the breaking v2 bundle)
  const hotfixPath = path.resolve(process.cwd(), 'dist', 'install', 'gcp-hotfix-bundle.tar.gz');
  if (!fs.existsSync(hotfixPath)) {
    res.status(404).json({
      error: 'Legacy bundle download is paused. Please use the Docker / Zeabur / Railway deployment template.',
    });
    return;
  }
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', 'attachment; filename="wtscheduler-bundle.tar.gz"');
  res.sendFile(hotfixPath);
});

// --- Auth Endpoints ---
app.get('/api/auth/config', (_req, res) => {
  const userCount = countUsers();
  const hasSetupCode = Boolean(process.env.SETUP_CODE?.trim());
  const firstTimeSetup = SINGLE_OWNER_MODE && userCount === 0;
  const setupRequired = false;
  const registrationOpen = firstTimeSetup || (!SINGLE_OWNER_MODE && hasSetupCode);
  const requiresSetupCode = registrationOpen && hasSetupCode;
  const defaultUsername = (process.env.OWNER_USERNAME || 'ws').trim().toLowerCase() || 'ws';
  res.json({
    singleOwnerMode: SINGLE_OWNER_MODE,
    registrationOpen,
    requiresSetupCode,
    setupRequired,
    firstTimeSetup,
    defaultUsername,
    version: APP_VERSION,
  });
});

app.post('/api/auth/register', authRateLimit, (req, res) => {
  try {
    const userCount = countUsers();
    if (SINGLE_OWNER_MODE && userCount > 0) {
      res.status(403).json({
        error: '此實例已完成擁有者初始化，公開註冊已永久關閉。如需重設密碼請透過伺服器環境變數 RESET_OWNER_PASSWORD 操作。',
      });
      return;
    }

    const expectedSetupCode = process.env.SETUP_CODE?.trim();
    if (!SINGLE_OWNER_MODE && !expectedSetupCode) {
      res.status(403).json({
        error:
          '安全保護：多用戶模式必須先設定 SETUP_CODE 邀請碼才能開放註冊，請於環境變數設定 SETUP_CODE 後重啟服務。',
      });
      return;
    }

    if (expectedSetupCode) {
      const provided = typeof req.body?.setupCode === 'string' ? req.body.setupCode.trim() : '';
      if (provided !== expectedSetupCode) {
        res.status(403).json({ error: 'Setup Code 錯誤或未填寫' });
        return;
      }
    }

    const { username: rawUsername, password, displayName } = req.body ?? {};
    const defaultOwnerUsername = (process.env.OWNER_USERNAME || 'ws').trim().toLowerCase() || 'ws';
    const username =
      SINGLE_OWNER_MODE && (typeof rawUsername !== 'string' || !rawUsername.trim())
        ? defaultOwnerUsername
        : rawUsername;
    if (typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: '請輸入帳號與密碼' });
      return;
    }
    const user = createUser(username, password, typeof displayName === 'string' ? displayName : '');
    if (userCount === 0) {
      seedRailwayTrialReminderIfNeeded(user.id);
    }
    const session = createSession(user.id);
    setSessionCookie(req, res, session.token);
    res.status(201).json({ user });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '註冊失敗' });
  }
});

app.post('/api/auth/change-password', requireAuth, authRateLimit, (req: AuthedRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: '請輸入目前密碼與新密碼' });
      return;
    }
    changeUserPassword(req.user!.id, currentPassword, newPassword);
    // Issue a fresh session for this browser while all other sessions have been invalidated
    const nextSession = createSession(req.user!.id);
    setSessionCookie(req, res, nextSession.token);
    res.json({ ok: true, message: '密碼已更新，其他裝置的舊登入已全部登出' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '修改密碼失敗' });
  }
});

app.post('/api/auth/login', authRateLimit, (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof password !== 'string' || !password) {
    res.status(400).json({ error: SINGLE_OWNER_MODE ? '請輸入密碼' : '請輸入帳號與密碼' });
    return;
  }
  const cleanUsername = typeof username === 'string' ? username.trim() : '';
  if (!SINGLE_OWNER_MODE && !cleanUsername) {
    res.status(400).json({ error: '請輸入帳號與密碼' });
    return;
  }
  const user =
    SINGLE_OWNER_MODE && !cleanUsername
      ? authenticateSingleOwner(password)
      : authenticateUser(cleanUsername, password);
  if (!user) {
    res.status(401).json({ error: SINGLE_OWNER_MODE ? '密碼錯誤' : '帳號或密碼錯誤' });
    return;
  }
  const session = createSession(user.id);
  setSessionCookie(req, res, session.token);
  res.json({ user });
});

app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  if (req.sessionToken) {
    deleteSession(req.sessionToken);
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

// --- Forgot Password via WhatsApp 6-digit OTP ---
interface PasswordResetOtpEntry {
  otpHash: string;
  expiresAt: number;
  cooldownUntil: number;
  attempts: number;
}
const passwordResetOtps = new Map<string, PasswordResetOtpEntry>();
const passwordResetCooldowns = new Map<string, number>();
const passwordResetSendHistory = new Map<string, number[]>();
const OTP_HOURLY_LIMIT = 3;
const OTP_DAILY_LIMIT = 10;

app.post('/api/auth/forgot-password/request', authRateLimit, async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  if (!SINGLE_OWNER_MODE && !username) {
    res.status(400).json({ error: '請輸入要重設密碼的帳號名稱' });
    return;
  }

  const user = SINGLE_OWNER_MODE && !username ? getSingleOwnerUser() : getUserByUsername(username);
  if (!user) {
    res.status(400).json({ error: '找不到此帳號，請確認帳號名稱是否正確' });
    return;
  }

  const now = Date.now();
  const cooldownUntil = Math.max(
    passwordResetCooldowns.get(user.id) ?? 0,
    passwordResetOtps.get(user.id)?.cooldownUntil ?? 0
  );
  if (now < cooldownUntil) {
    const remain = Math.ceil((cooldownUntil - now) / 1000);
    res.status(429).json({ error: `請等待 ${remain} 秒後再重新發送驗證碼` });
    return;
  }

  const history = (passwordResetSendHistory.get(user.id) ?? []).filter(
    (ts) => now - ts < 24 * 60 * 60 * 1000
  );
  const lastHourCount = history.filter((ts) => now - ts < 60 * 60 * 1000).length;
  if (lastHourCount >= OTP_HOURLY_LIMIT || history.length >= OTP_DAILY_LIMIT) {
    passwordResetSendHistory.set(user.id, history);
    res.status(429).json({
      error:
        '發送驗證碼次數已達上限（每小時最多 3 次、每日最多 10 次）。請稍後再試，或改用環境變數 RESET_OWNER_PASSWORD 重設密碼。',
    });
    return;
  }

  const session = whatsappPool.getSession(user.id);
  if (session.getStatus().state !== 'connected') {
    res.status(400).json({
      error:
        '此帳號的 WhatsApp 目前未連線，無法寄送驗證碼。請改用環境變數 RESET_OWNER_PASSWORD 重設密碼。',
    });
    return;
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const sent = await session.sendToSelf(
    `🔐 WhatSchedule 密碼重設驗證碼：${otp}\n（5 分鐘內有效，若非本人操作請忽略此訊息）`
  );
  if (!sent) {
    res.status(500).json({ error: '無法傳送 WhatsApp 驗證碼，請稍後再試' });
    return;
  }

  history.push(now);
  passwordResetSendHistory.set(user.id, history);
  const nextCooldown = now + 60 * 1000;
  passwordResetCooldowns.set(user.id, nextCooldown);
  passwordResetOtps.set(user.id, {
    otpHash: hashPassword(otp),
    expiresAt: now + 5 * 60 * 1000,
    cooldownUntil: nextCooldown,
    attempts: 0,
  });

  res.json({
    ok: true,
    cooldownSec: 60,
    message: '已發送 6 位數驗證碼至你的 WhatsApp 聊天室（5 分鐘內有效）',
  });
});

app.post('/api/auth/forgot-password/reset', authRateLimit, (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if ((!SINGLE_OWNER_MODE && !username) || !otp || !newPassword) {
    res.status(400).json({
      error: SINGLE_OWNER_MODE ? '請填寫 6 位數驗證碼與新密碼' : '請填寫帳號、6 位數驗證碼與新密碼',
    });
    return;
  }

  // Validate password strength BEFORE consuming or invalidating the OTP
  const pwdErr = validateStrongPassword(newPassword);
  if (pwdErr) {
    res.status(400).json({ error: pwdErr });
    return;
  }

  const user = SINGLE_OWNER_MODE && !username ? getSingleOwnerUser() : getUserByUsername(username);
  if (!user) {
    res.status(400).json({ error: '驗證碼無效或已過期' });
    return;
  }

  const entry = passwordResetOtps.get(user.id);
  if (!entry || Date.now() > entry.expiresAt) {
    passwordResetOtps.delete(user.id);
    res.status(400).json({ error: '驗證碼已過期或不存在，請重新發送' });
    return;
  }

  if (entry.attempts >= 5) {
    // Keep passwordResetCooldowns intact so attacker cannot immediately request a new OTP
    passwordResetOtps.delete(user.id);
    res.status(400).json({ error: '錯誤次數過多，驗證碼已作廢，請稍候再重新發送' });
    return;
  }

  if (!verifyPassword(otp, entry.otpHash)) {
    entry.attempts += 1;
    const remain = Math.max(0, 5 - entry.attempts);
    if (remain === 0) {
      // Keep passwordResetCooldowns intact
      passwordResetOtps.delete(user.id);
      res.status(400).json({ error: '錯誤次數過多，驗證碼已作廢，請稍候再重新發送' });
      return;
    }
    res.status(400).json({ error: `驗證碼不正確（剩餘 ${remain} 次機會）` });
    return;
  }

  passwordResetOtps.delete(user.id);
  passwordResetCooldowns.delete(user.id);
  resetUserPasswordById(user.id, newPassword);
  const session = createSession(user.id);
  setSessionCookie(req, res, session.token);
  res.json({ ok: true, user });
});

// --- SSE Stream (authenticated per user) ---
app.get('/api/stream', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let set = sseClientsByUser.get(userId);
  if (!set) {
    set = new Set();
    sseClientsByUser.set(userId, set);
  }
  set.add(res);

  const waStatus = whatsappPool.getSession(userId).getStatus();
  res.write(`event: whatsapp_status\ndata: ${JSON.stringify(waStatus)}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      set?.delete(res);
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    set?.delete(res);
    if (set && set.size === 0) {
      sseClientsByUser.delete(userId);
    }
  });
});

// --- Events CRUD (per user) ---
app.get('/api/events', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const start = typeof req.query.start === 'string' ? req.query.start : undefined;
  const end = typeof req.query.end === 'string' ? req.query.end : undefined;
  res.json({ events: listEvents(userId, start, end) });
});

app.post('/api/events', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  try {
    const { title, description, location, startTime, endTime, allDay, color, reminderMinutes } =
      req.body ?? {};
    if (!title || typeof title !== 'string' || !startTime) {
      res.status(400).json({ error: 'title 和 startTime 為必填欄位' });
      return;
    }
    const event = createEvent(userId, {
      title,
      description,
      location,
      startTime,
      endTime,
      allDay: Boolean(allDay),
      color,
      reminderMinutes: reminderMinutes === undefined ? null : reminderMinutes,
      source: 'web',
    });
    broadcastSse(userId, 'events_updated', { ts: Date.now() });
    pushEventToICloud(userId, event).catch(() => {});
    res.status(201).json({ event });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '無法建立行程' });
  }
});

app.put('/api/events/:id', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  try {
    const updated = updateEvent(userId, String(req.params.id), req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: '找不到該行程' });
      return;
    }
    broadcastSse(userId, 'events_updated', { ts: Date.now() });
    pushEventToICloud(userId, updated).catch(() => {});
    res.json({ event: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '無法更新行程' });
  }
});

app.delete('/api/events/:id', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const id = String(req.params.id);
  const existing = getEventById(userId, id);
  const ok = deleteEvent(userId, id);
  if (!ok) {
    res.status(404).json({ error: '找不到該行程' });
    return;
  }
  broadcastSse(userId, 'events_updated', { ts: Date.now() });
  if (existing) {
    deleteEventFromICloud(userId, existing).catch(() => {});
  }
  res.json({ ok: true });
});

// --- Todos CRUD (per user) ---
app.get('/api/todos', requireAuth, (req: AuthedRequest, res) => {
  const includeCompleted = req.query.includeCompleted !== 'false';
  res.json({ todos: listTodos(req.user!.id, includeCompleted) });
});

app.post('/api/todos', requireAuth, (req: AuthedRequest, res) => {
  const { title, notes, priority, dueDate } = req.body ?? {};
  if (!title || typeof title !== 'string' || !title.trim()) {
    res.status(400).json({ error: '待辦事項標題為必填' });
    return;
  }
  const todo = createTodo(req.user!.id, {
    title,
    notes: typeof notes === 'string' ? notes : '',
    priority: priority === 'high' || priority === 'low' ? priority : 'normal',
    dueDate: typeof dueDate === 'string' && dueDate.trim() ? dueDate.trim() : null,
    source: 'web',
  });
  broadcastSse(req.user!.id, 'events_updated', { ts: Date.now() });
  res.status(201).json({ todo });
});

app.put('/api/todos/:id', requireAuth, (req: AuthedRequest, res) => {
  const updated = updateTodo(req.user!.id, String(req.params.id), req.body ?? {});
  if (!updated) {
    res.status(404).json({ error: '找不到該待辦事項' });
    return;
  }
  broadcastSse(req.user!.id, 'events_updated', { ts: Date.now() });
  res.json({ todo: updated });
});

app.delete('/api/todos/:id', requireAuth, (req: AuthedRequest, res) => {
  const ok = deleteTodo(req.user!.id, String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: '找不到該待辦事項' });
    return;
  }
  broadcastSse(req.user!.id, 'events_updated', { ts: Date.now() });
  res.json({ ok: true });
});

// --- Settings (per user, secrets always masked in responses) ---
app.get('/api/settings', requireAuth, (req: AuthedRequest, res) => {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  if (host) {
    setRawSettingValue(req.user!.id, 'publicBaseUrl', `${proto}://${host}`);
  }
  res.json({ settings: getMaskedSettings(req.user!.id) });
});

app.put('/api/settings', requireAuth, (req: AuthedRequest, res) => {
  const body = (req.body ?? {}) as Partial<AppSettings>;
  updateSettings(req.user!.id, body);
  res.json({ settings: getMaskedSettings(req.user!.id) });
});

app.post('/api/board/send-link', requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const origin = resolveCanonicalBaseUrl(userId);
  const boardUrl = `${origin}/board`;
  const session = whatsappPool.getSession(userId);
  const sent = await session.sendToSelf(
    `📌 你的專屬行事曆＆待辦看板（需登入 Session，長按此訊息可「釘選置頂」）：\n${boardUrl}`
  );
  if (!sent) {
    res.status(400).json({ ok: false, error: 'WhatsApp 尚未連線，無法傳送連結' });
    return;
  }
  res.json({ ok: true, boardUrl });
});

// --- Dedicated Session-Authenticated Board API (Calendar + Todos only) ---
app.get('/api/board/data', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const user = getUserById(userId);
  const settings = getSettings(userId);
  const waStatus = whatsappPool.getSession(userId).getStatus();
  res.json({
    displayName: user?.displayName || '我的',
    events: listEvents(userId),
    todos: listTodos(userId, true),
    canSync: Boolean(
      (settings.icloudEnabled && settings.icloudCalendarUrl) || settings.googleIcsUrl?.trim()
    ),
    whatsappState: waStatus.state,
    whatsappError: waStatus.lastError,
  });
});

app.post('/api/board/todos', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const { title, priority } = req.body ?? {};
  if (!title || typeof title !== 'string' || !title.trim()) {
    res.status(400).json({ error: '請輸入待辦事項' });
    return;
  }
  const todo = createTodo(userId, {
    title,
    priority: priority === 'high' || priority === 'low' ? priority : 'normal',
    source: 'web',
  });
  broadcastSse(userId, 'events_updated', { ts: Date.now() });
  res.status(201).json({ todo });
});

app.put('/api/board/todos/:id', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const updated = updateTodo(userId, String(req.params.id), req.body ?? {});
  if (!updated) {
    res.status(404).json({ error: '找不到該待辦事項' });
    return;
  }
  broadcastSse(userId, 'events_updated', { ts: Date.now() });
  res.json({ todo: updated });
});

app.delete('/api/board/todos/:id', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const ok = deleteTodo(userId, String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: '找不到該待辦事項' });
    return;
  }
  broadcastSse(userId, 'events_updated', { ts: Date.now() });
  res.json({ ok: true });
});

app.post('/api/board/sync', requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const settings = getSettings(userId);
  try {
    if (settings.icloudEnabled && settings.icloudCalendarUrl) {
      await syncUserICloud(userId);
    }
    if (settings.googleIcsUrl?.trim()) {
      await syncUserGoogleIcs(userId);
    }
    broadcastSse(userId, 'events_updated', { ts: Date.now() });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '同步失敗' });
  }
});

app.get('/api/system/info', requireAuth, (_req: AuthedRequest, res) => {
  res.json({
    version: APP_VERSION,
    mode: SINGLE_OWNER_MODE ? 'single-owner' : 'multi-user',
    dataDir: process.env.WHATSCHEDULE_DATA_DIR || process.env.WTSCHEDULER_DATA_DIR || 'data',
  });
});

app.get('/api/system/update-status', requireAuth, async (_req: AuthedRequest, res) => {
  const status = await checkUpdateStatus();
  res.json({ status });
});

app.post('/api/system/self-update', requireAuth, authRateLimit, (_req: AuthedRequest, res) => {
  const result = triggerSelfUpdate(() => {
    setTimeout(() => {
      gracefulShutdown('SELF_UPDATE').catch(() => process.exit(0));
    }, 400);
  });
  if (!result.started) {
    res.status(400).json({ ok: false, error: result.message });
    return;
  }
  res.json({ ok: true, message: result.message });
});

// --- WAL-Safe Backup Export & Restore (Owner-only) ---
app.get('/api/backup/export', requireAuth, async (_req: AuthedRequest, res) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-export-'));
  try {
    const stageDir = path.join(tmpDir, 'payload');
    fs.mkdirSync(stageDir, { recursive: true });
    await backupDatabase(path.join(stageDir, 'whatschedule.db'));

    const archivePath = path.join(tmpDir, 'backup.tar.gz');
    const dataDir = getDataDir();
    const waAuthSrc = path.join(dataDir, 'wa-auth');
    const tarArgs = ['-czf', archivePath, '-C', stageDir, 'whatschedule.db'];
    if (fs.existsSync(waAuthSrc)) {
      // Pack wa-auth directly via tar (non-blocking) and exclude transient Baileys message-* cache files
      tarArgs.push('--exclude=message-*', '--exclude=*.bak', '-C', dataDir, 'wa-auth');
    }
    await execFileAsync('tar', tarArgs);

    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="whatschedule-backup-${stamp}.tar.gz"`
    );
    const stream = fs.createReadStream(archivePath);
    stream.on('close', () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    stream.on('error', () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    stream.pipe(res);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    res.status(500).json({ error: err instanceof Error ? err.message : '匯出備份失敗' });
  }
});

const MAX_BACKUP_BYTES = 50 * 1024 * 1024; // 50 MB

app.post(
  '/api/backup/import',
  requireAuth,
  express.raw({ type: ['application/gzip', 'application/octet-stream'], limit: MAX_BACKUP_BYTES }),
  async (req: AuthedRequest, res) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-import-'));
    const stageDir = path.join(tmpDir, 'stage');
    const dataDir = getDataDir();
    const rollbackDir = path.join(dataDir, `rollback-${Date.now()}`);
    let dbClosed = false;
    let rollbackCreated = false;

    try {
      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length === 0) {
        res.status(400).json({ error: '請上傳有效的 .tar.gz 備份檔案' });
        return;
      }
      if (buf.length > MAX_BACKUP_BYTES) {
        res.status(413).json({ error: '備份檔案超過 50MB 上限' });
        return;
      }

      const archivePath = path.join(tmpDir, 'upload.tar.gz');
      fs.writeFileSync(archivePath, buf);

      // Anti-Zip-Slip & Anti-Symlink: inspect both entry types and names before extracting
      const { stdout: verboseOut } = await execFileAsync('tar', ['-tvzf', archivePath]);
      const verboseLines = verboseOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (verboseLines.length === 0) {
        res.status(400).json({ error: '備份檔案為空' });
        return;
      }

      for (const line of verboseLines) {
        const typeChar = line[0];
        if (typeChar !== '-' && typeChar !== 'd') {
          res.status(400).json({ error: `備份檔包含不允許的檔案類型（禁止符號連結／特殊節點）：${line.slice(0, 80)}` });
          return;
        }
      }

      const { stdout: listOut } = await execFileAsync('tar', ['-tzf', archivePath]);
      const entries = listOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const entry of entries) {
        const cleaned = entry.replace(/^\.\//, '');
        if (
          cleaned.startsWith('/') ||
          cleaned.includes('..') ||
          path.isAbsolute(cleaned)
        ) {
          res.status(400).json({ error: `備份檔包含不安全路徑：${entry}` });
          return;
        }
        if (
          cleaned !== '' &&
          cleaned !== '.' &&
          cleaned !== 'whatschedule.db' &&
          cleaned !== 'wtscheduler.db' &&
          cleaned !== 'wa-auth' &&
          !cleaned.startsWith('wa-auth/')
        ) {
          res.status(400).json({ error: `備份檔包含不允許的檔案：${entry}` });
          return;
        }
      }

      fs.mkdirSync(stageDir, { recursive: true });
      await execFileAsync('tar', ['-xzf', archivePath, '-C', stageDir, '--no-same-owner']);

      const stagedNewDb = path.join(stageDir, 'whatschedule.db');
      const stagedLegacyDb = path.join(stageDir, 'wtscheduler.db');
      const stagedDbPath = fs.existsSync(stagedNewDb) ? stagedNewDb : stagedLegacyDb;
      if (!fs.existsSync(stagedDbPath)) {
        res.status(400).json({ error: '備份檔內缺少 whatschedule.db（或 wtscheduler.db）' });
        return;
      }

      // Verify staged SQLite DB integrity (PRAGMA integrity_check + schema) and clear all old sessions
      const testDb = new Database(stagedDbPath);
      try {
        const integrity = testDb
          .prepare<unknown[], { integrity_check: string }>(`PRAGMA integrity_check`)
          .all();
        if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
          throw new Error('資料庫完整性檢查失敗（資料庫可能已損毀）');
        }
        const tables = testDb
          .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='users'`)
          .all();
        if (tables.length === 0) {
          throw new Error('資料庫結構不符（缺少 users 表）');
        }
        testDb.prepare(`DELETE FROM sessions`).run();
      } finally {
        testDb.close();
      }

      // Take persistent rollback snapshot inside DATA_DIR before closing live DB
      fs.mkdirSync(rollbackDir, { recursive: true });
      rollbackCreated = true;
      const liveDbPath = getDbPath();
      const liveWaAuth = path.join(dataDir, 'wa-auth');
      if (fs.existsSync(liveDbPath)) {
        await backupDatabase(path.join(rollbackDir, 'whatschedule.db'));
      }
      if (fs.existsSync(liveWaAuth)) {
        await fs.promises.cp(liveWaAuth, path.join(rollbackDir, 'wa-auth'), {
          recursive: true,
          filter: (src) => !path.basename(src).startsWith('message-'),
        });
      }

      // Gracefully stop scheduler, Baileys, and SQLite before swapping files
      stopReminderScheduler();
      await Promise.race([
        whatsappPool.disconnectAll(),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
      closeDatabase();
      dbClosed = true;

      try {
        for (const dbBase of [
          path.join(dataDir, 'whatschedule.db'),
          path.join(dataDir, 'wtscheduler.db'),
        ]) {
          for (const suffix of ['', '-wal', '-shm']) {
            const f = `${dbBase}${suffix}`;
            if (fs.existsSync(f)) fs.rmSync(f, { force: true });
          }
        }
        fs.copyFileSync(stagedDbPath, path.join(dataDir, 'whatschedule.db'));

        if (fs.existsSync(liveWaAuth)) {
          fs.rmSync(liveWaAuth, { recursive: true, force: true });
        }
        const stagedWaAuth = path.join(stageDir, 'wa-auth');
        if (fs.existsSync(stagedWaAuth)) {
          fs.cpSync(stagedWaAuth, liveWaAuth, { recursive: true });
        }
      } catch (swapErr) {
        console.error(`[Backup] 檔案替換失敗，嘗試從持久快照回滾：${rollbackDir}`, swapErr);
        try {
          const rbDb = path.join(rollbackDir, 'whatschedule.db');
          if (fs.existsSync(rbDb)) fs.copyFileSync(rbDb, liveDbPath);
          const rbWa = path.join(rollbackDir, 'wa-auth');
          if (fs.existsSync(rbWa)) {
            fs.rmSync(liveWaAuth, { recursive: true, force: true });
            fs.cpSync(rbWa, liveWaAuth, { recursive: true });
          }
          console.error('[Backup] 已完成回滾，即將重啟容器重新掛載資料庫。');
        } catch (rbErr) {
          console.error(`[Backup] 回滾失敗，已保留快照供人工救援：${rollbackDir}`, rbErr);
        }
        throw swapErr;
      }

      // Swap succeeded: remove sensitive rollback snapshot immediately
      fs.rmSync(rollbackDir, { recursive: true, force: true });
      rollbackCreated = false;

      clearSessionCookie(req, res);
      res.json({
        ok: true,
        message: '備份還原成功！系統正在自動重新啟動，請於 5 秒後使用匯入資料庫的帳號密碼重新登入。',
      });

      fs.rmSync(tmpDir, { recursive: true, force: true });
      setTimeout(() => process.exit(1), 400);
    } catch (err) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      res.status(400).json({ error: err instanceof Error ? err.message : '匯入備份失敗' });
      if (dbClosed) {
        // Never leave process running with a closed SQLite handle
        if (rollbackCreated) {
          console.error(`[Backup] 異常退出前保留回滾快照於：${rollbackDir}`);
        }
        setTimeout(() => process.exit(1), 400);
      }
    }
  }
);

interface CachedOpenRouterModel {
  id: string;
  name: string;
  tier: 'paid' | 'free';
  promptPerMillion: number;
  completionPerMillion: number;
}

let openRouterModelsCache: { fetchedAt: number; models: CachedOpenRouterModel[] } | null = null;
const OPENROUTER_MODELS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

app.get('/api/ai/openrouter-models', requireAuth, async (_req: AuthedRequest, res) => {
  const now = Date.now();
  if (openRouterModelsCache && now - openRouterModelsCache.fetchedAt < OPENROUTER_MODELS_CACHE_TTL_MS) {
    res.json({ models: openRouterModelsCache.models, live: true });
    return;
  }
  try {
    const resp = await fetch('https://openrouter.ai/api/v1/models', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        architecture?: { input_modalities?: string[] };
        pricing?: { prompt?: string | number; completion?: string | number };
      }>;
    };
    const rawList = Array.isArray(data.data) ? data.data : [];
    const visionModels = rawList.filter((m) =>
      Boolean(m.id && Array.isArray(m.architecture?.input_modalities) && m.architecture!.input_modalities!.includes('image'))
    );

    const freeModels: CachedOpenRouterModel[] = [];
    const paidModels: CachedOpenRouterModel[] = [];

    for (const m of visionModels) {
      if (!m.id) continue;
      const pInRaw = Number(m.pricing?.prompt ?? -1);
      const pOutRaw = Number(m.pricing?.completion ?? -1);
      if (!Number.isFinite(pInRaw) || !Number.isFinite(pOutRaw) || pInRaw < 0 || pOutRaw < 0) continue;
      const isFree = m.id.endsWith(':free') || (pInRaw === 0 && pOutRaw === 0);
      if (isFree) {
        freeModels.push({
          id: m.id,
          name: (m.name || m.id).replace(/\s*\(free\)\s*$/i, ''),
          tier: 'free',
          promptPerMillion: 0,
          completionPerMillion: 0,
        });
      } else {
        paidModels.push({
          id: m.id,
          name: m.name || m.id,
          tier: 'paid',
          promptPerMillion: Number((pInRaw * 1e6).toFixed(3)),
          completionPerMillion: Number((pOutRaw * 1e6).toFixed(3)),
        });
      }
    }

    freeModels.sort((a, b) => a.name.localeCompare(b.name));
    paidModels.sort(
      (a, b) =>
        a.promptPerMillion + a.completionPerMillion - (b.promptPerMillion + b.completionPerMillion)
    );

    const models = [...freeModels, ...paidModels];
    if (models.length > 0) {
      openRouterModelsCache = { fetchedAt: now, models };
    }
    res.json({ models, live: true });
  } catch {
    res.json({ models: openRouterModelsCache?.models || [], live: false });
  }
});

app.post('/api/settings/test-ai', requireAuth, async (req: AuthedRequest, res) => {
  const saved = getSettings(req.user!.id);
  const body = (req.body ?? {}) as Partial<AppSettings>;
  const provider = body.aiProvider ?? saved.aiProvider;
  const started = Date.now();

  try {
    if (provider === 'openai') {
      const rawKey = typeof body.openaiApiKey === 'string' ? body.openaiApiKey.trim() : '';
      const apiKey = rawKey && !isMaskedSecret(rawKey) ? rawKey : saved.openaiApiKey.trim();
      const baseUrl = (body.openaiBaseUrl ?? saved.openaiBaseUrl ?? 'https://openrouter.ai/api/v1')
        .replace(/\/+$/, '');
      const model = (
        body.openaiModel ??
        saved.openaiModel ??
        'qwen/qwen3-vl-235b-a22b-instruct'
      ).trim();
      if (!apiKey) {
        res.status(400).json({ ok: false, error: '請先輸入 API Key' });
        return;
      }
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 12,
          messages: [{ role: 'user', content: 'Reply with OK' }],
        }),
      });
      if (!resp.ok) {
        const text = await resp.text();
        res.status(400).json({ ok: false, error: `API 錯誤 (${resp.status})：${text.slice(0, 180)}` });
        return;
      }
      res.json({ ok: true, provider: 'openai', model, latencyMs: Date.now() - started });
      return;
    }

    const rawGeminiKey = typeof body.geminiApiKey === 'string' ? body.geminiApiKey.trim() : '';
    const apiKey =
      rawGeminiKey && !isMaskedSecret(rawGeminiKey) ? rawGeminiKey : saved.geminiApiKey.trim();
    const model = (body.geminiModel ?? saved.geminiModel ?? 'gemini-2.5-flash').trim();
    if (!apiKey) {
      res.status(400).json({ ok: false, error: '請先輸入 Gemini API Key' });
      return;
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
        generationConfig: { maxOutputTokens: 12 },
      }),
    });
    if (!resp.ok) {
      const text = await resp.text();
      res.status(400).json({ ok: false, error: `Gemini 錯誤 (${resp.status})：${text.slice(0, 180)}` });
      return;
    }
    res.json({ ok: true, provider: 'gemini', model, latencyMs: Date.now() - started });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : '連線測試失敗',
    });
  }
});

// --- Apple iCloud CalDAV Sync ---
app.post('/api/icloud/calendars', requireAuth, async (req: AuthedRequest, res) => {
  const saved = getSettings(req.user!.id);
  const appleId =
    typeof req.body?.icloudAppleId === 'string' && req.body.icloudAppleId.trim()
      ? req.body.icloudAppleId.trim()
      : saved.icloudAppleId;
  const rawPassword =
    typeof req.body?.icloudAppPassword === 'string' ? req.body.icloudAppPassword.trim() : '';
  const appPassword =
    rawPassword && !isMaskedSecret(rawPassword) ? rawPassword : saved.icloudAppPassword;

  if (!appleId || !appPassword) {
    res.status(400).json({ error: '請先輸入 Apple ID 與 App 專用密碼' });
    return;
  }

  try {
    const calendars = await listICloudCalendars(appleId, appPassword);
    res.json({ ok: true, calendars });
  } catch (err) {
    res.status(400).json({
      error: `無法連線至 Apple iCloud，請確認 Apple ID 與 App 專用密碼是否正確（${err instanceof Error ? err.message : String(err)}）`,
    });
  }
});

app.post('/api/icloud/sync', requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  try {
    const summary = await syncUserICloud(userId);
    if (summary.pulled + summary.updated + summary.deleted > 0) {
      broadcastSse(userId, 'events_updated', { ts: Date.now() });
    }
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'iCloud 同步失敗',
    });
  }
});

app.post('/api/google/sync', requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const overrideUrl =
    typeof req.body?.googleIcsUrl === 'string' ? req.body.googleIcsUrl : undefined;
  try {
    const summary = await syncUserGoogleIcs(userId, overrideUrl);
    if (summary.pulled + summary.updated + summary.deleted > 0) {
      broadcastSse(userId, 'events_updated', { ts: Date.now() });
    }
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Google 日曆同步失敗',
    });
  }
});

// --- WhatsApp Control (per user) ---
app.get('/api/whatsapp/status', requireAuth, (req: AuthedRequest, res) => {
  const session = whatsappPool.getSession(req.user!.id);
  res.json({ status: session.getStatus() });
});

app.get('/api/whatsapp/diagnostics', requireAuth, async (req: AuthedRequest, res) => {
  const session = whatsappPool.getSession(req.user!.id);
  let whatsappReachable = false;
  try {
    // Any HTTP answer proves the network path works
    await fetch('https://web.whatsapp.com/', { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    whatsappReachable = true;
  } catch {
    // unreachable or timed out
  }
  res.json({ diagnosis: session.getDiagnosis(), whatsappReachable, version: getCurrentCommit() });
});

app.get('/api/whatsapp/groups', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const session = whatsappPool.getSession(req.user!.id);
    const groups = await session.listGroups();
    res.json({ groups });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '無法讀取群組清單' });
  }
});

app.post('/api/whatsapp/connect', requireAuth, (req: AuthedRequest, res) => {
  const session = whatsappPool.getSession(req.user!.id);
  session.connect().catch((err) => {
    console.error(`[API] WhatsApp connect error (${req.user!.id}):`, err);
  });
  res.json({ status: session.getStatus() });
});

app.post('/api/whatsapp/pairing-code', requireAuth, authRateLimit, async (req: AuthedRequest, res) => {
  const phoneNumber = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '';
  const session = whatsappPool.getSession(req.user!.id);
  try {
    const status = await session.requestPairingCode(phoneNumber);
    res.json({ status, pairingCode: status.pairingCode });
  } catch (err) {
    const statusCode = err instanceof PairingError ? err.statusCode : 400;
    res.status(statusCode).json({
      error: err instanceof Error ? err.message : '無法產生配對碼',
      status: session.getStatus(),
    });
  }
});

app.post('/api/whatsapp/disconnect', requireAuth, async (req: AuthedRequest, res) => {
  const session = whatsappPool.getSession(req.user!.id);
  await session.disconnect();
  res.json({ status: session.getStatus() });
});

app.post('/api/whatsapp/logout', requireAuth, async (req: AuthedRequest, res) => {
  const session = whatsappPool.getSession(req.user!.id);
  await session.logout();
  res.json({ status: session.getStatus() });
});

app.post('/api/whatsapp/test', requireAuth, async (req: AuthedRequest, res) => {
  const session = whatsappPool.getSession(req.user!.id);
  const ok = await session.sendToSelf(
    '👋 WhatSchedule 測試訊息：你的 WhatsApp 個人行事曆已連線成功！直接在此聊天室打字就能安排或查詢行程。'
  );
  if (!ok) {
    res.status(400).json({ ok: false, error: 'WhatsApp 尚未連線，無法發送測試訊息' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/digest/test', requireAuth, async (req: AuthedRequest, res) => {
  const rawMode = req.body?.mode;
  const mode =
    rawMode === 'next_week' ? 'next_week' : rawMode === 'tomorrow' ? 'tomorrow' : 'today';
  const ok = await sendDigestNow(req.user!.id, mode);
  if (!ok) {
    res.status(400).json({ ok: false, error: 'WhatsApp 尚未連線且尚未開啟手機推播，無法發送摘要' });
    return;
  }
  res.json({ ok: true, mode });
});

// --- Web Push (PWA) Notifications ---
app.get('/api/push/status', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    publicKey: getVapidPublicKey(),
    subscriptionCount: countPushSubscriptions(req.user!.id),
  });
});

app.post('/api/push/subscribe', requireAuth, (req: AuthedRequest, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  const p256dh = typeof req.body?.keys?.p256dh === 'string' ? req.body.keys.p256dh.trim() : '';
  const auth = typeof req.body?.keys?.auth === 'string' ? req.body.keys.auth.trim() : '';

  if (!endpoint.startsWith('https://') || !p256dh || !auth) {
    res.status(400).json({ error: '無效的推播訂閱資料（僅接受 HTTPS endpoint）' });
    return;
  }

  upsertPushSubscription(req.user!.id, {
    endpoint,
    p256dh,
    auth,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
  });
  res.json({ ok: true, subscriptionCount: countPushSubscriptions(req.user!.id) });
});

app.post('/api/push/unsubscribe', requireAuth, (req: AuthedRequest, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : undefined;
  deletePushSubscription(req.user!.id, endpoint || undefined);
  res.json({ ok: true, subscriptionCount: countPushSubscriptions(req.user!.id) });
});

app.post('/api/push/test', requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  if (countPushSubscriptions(userId) === 0) {
    res.status(400).json({ ok: false, error: '尚未開啟任何裝置的推播通知' });
    return;
  }
  const result = await sendWebPushToUser(userId, {
    title: 'WhatSchedule 通知測試',
    body: '手機鎖屏通知已開啟！之後的行程提醒與每日摘要都會準時通知你。',
    url: '/board',
    tag: 'whatschedule-test',
  });
  if (result.sent === 0) {
    res.status(400).json({
      ok: false,
      error: result.lastError
        ? `推播發送失敗（${result.lastError}）`
        : '推播發送失敗，請重新開啟此裝置的通知權限後再試',
    });
    return;
  }
  res.json({ ok: true, sent: result.sent });
});

// --- Message Logs & Simulator Chat (per user) ---
app.get('/api/messages', requireAuth, (req: AuthedRequest, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
  res.json({ messages: listRecentMessages(req.user!.id, limit) });
});

app.post('/api/chat', requireAuth, async (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
  const imageMimeType =
    typeof req.body?.imageMimeType === 'string' ? req.body.imageMimeType : 'image/jpeg';

  if (!text && !imageBase64) {
    res.status(400).json({ error: '請輸入訊息或上傳圖片' });
    return;
  }

  const imageInput = imageBase64
    ? { base64: imageBase64, mimeType: imageMimeType }
    : undefined;

  const logDisplayText = imageInput
    ? text
      ? `🖼️ [圖片] ${text}`
      : '🖼️ [圖片]'
    : text;

  const inLog = logMessage(userId, {
    channel: 'simulator',
    senderJid: 'web-simulator',
    direction: 'in',
    text: logDisplayText,
  });
  broadcastSse(userId, 'new_message', inLog);

  const result = await processAssistantMessage(userId, text, 'simulator', imageInput);

  const outLog = logMessage(userId, {
    channel: 'simulator',
    senderJid: 'web-simulator',
    direction: 'out',
    text: result.reply,
  });
  broadcastSse(userId, 'new_message', outLog);

  if (result.mutated) {
    broadcastSse(userId, 'events_updated', { ts: Date.now() });
    // Also mirror schedule changes to the user's WhatsApp self-chat if connected
    const session = whatsappPool.getSession(userId);
    if (session.getStatus().state === 'connected') {
      session.sendToSelf(`📱 [網頁同步]\n${result.reply}`).catch((err) => {
        console.error(`[API] Failed to mirror reply to WhatsApp (${userId}):`, err);
      });
    }
  }

  res.json({
    reply: result.reply,
    mutated: result.mutated,
    actions: result.actions,
  });
});

// --- Serve built frontend in production ---
const clientDistDir = path.resolve(process.cwd(), 'dist', 'client');
if (fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/install/')) return next();
    res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

ensureOwnerFromEnv();

const server = app.listen(PORT, () => {
  console.log(
    `\n🚀 WhatSchedule v${APP_VERSION} (${SINGLE_OWNER_MODE ? 'Single-Owner' : 'Multi-User'}) 後端已啟動：http://localhost:${PORT}`
  );
  startReminderScheduler();
  whatsappPool.autoConnectSavedSessions();
});

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Process] 收到 ${signal}，正在優雅關閉 WhatsApp 與資料庫...`);
  stopReminderScheduler();
  try {
    await Promise.race([
      whatsappPool.disconnectAll(),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  } catch {
    // ignore
  }
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    setTimeout(resolve, 2000).unref();
  });
  closeDatabase();
  process.exit(0);
}

process.on('SIGTERM', () => {
  gracefulShutdown('SIGTERM').catch(() => process.exit(1));
});

process.on('SIGINT', () => {
  gracefulShutdown('SIGINT').catch(() => process.exit(1));
});

registerRestartHandler(() => {
  gracefulShutdown('SELF_UPDATE').catch(() => process.exit(1));
});
