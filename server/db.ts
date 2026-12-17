import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  AppSettings,
  CalendarEvent,
  ChatMessageLog,
  CreateEventInput,
  CreateTodoInput,
  MaskedAppSettings,
  TodoItem,
  UpdateEventInput,
  UpdateTodoInput,
  User,
} from './types.js';

const RAW_DATA_DIR = process.env.WHATSCHEDULE_DATA_DIR || process.env.WTSCHEDULER_DATA_DIR;
const DATA_DIR = RAW_DATA_DIR
  ? path.resolve(RAW_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const NEW_DB_PATH = path.join(DATA_DIR, 'whatschedule.db');
const LEGACY_DB_PATH = path.join(DATA_DIR, 'wtscheduler.db');
// Automatically reuse existing legacy wtscheduler.db if present and whatschedule.db does not exist yet
const DB_PATH = !fs.existsSync(NEW_DB_PATH) && fs.existsSync(LEGACY_DB_PATH) ? LEGACY_DB_PATH : NEW_DB_PATH;
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Migrate legacy single-tenant schema if present
function ensureMultiUserSchema() {
  const eventsInfo = db.prepare(`PRAGMA table_info(events)`).all() as Array<{ name: string }>;
  if (eventsInfo.length > 0 && !eventsInfo.some((c) => c.name === 'user_id')) {
    db.exec(`
      DROP TABLE IF EXISTS events;
      DROP TABLE IF EXISTS message_logs;
      DROP TABLE IF EXISTS settings;
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      all_day INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL DEFAULT '#2563eb',
      reminder_minutes INTEGER,
      reminder_sent INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'web',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_user_start ON events(user_id, start_time);

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );

    CREATE TABLE IF NOT EXISTS message_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      sender_jid TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_message_logs_user_created ON message_logs(user_id, created_at);

    CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'normal',
      completed INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'web',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_todos_user_completed ON todos(user_id, completed, created_at);

    CREATE TABLE IF NOT EXISTS sent_message_ids (
      msg_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sent_message_ids_created_at ON sent_message_ids(created_at);

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS undo_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      snapshot_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_undo_history_user_id ON undo_history(user_id, id DESC);

    CREATE TABLE IF NOT EXISTS pending_actions (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      actions_json TEXT NOT NULL,
      summary TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
  `);

  // Safe migration: add iCloud sync columns if not present yet
  const cols = db.prepare(`PRAGMA table_info(events)`).all() as Array<{ name: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  if (!colNames.has('icloud_uid')) {
    db.exec(`ALTER TABLE events ADD COLUMN icloud_uid TEXT`);
  }
  if (!colNames.has('icloud_url')) {
    db.exec(`ALTER TABLE events ADD COLUMN icloud_url TEXT`);
  }
  if (!colNames.has('icloud_etag')) {
    db.exec(`ALTER TABLE events ADD COLUMN icloud_etag TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_user_icloud_uid ON events(user_id, icloud_uid)`);

  // Safe migration: add due_date column to todos if not present yet
  const todoCols = db.prepare(`PRAGMA table_info(todos)`).all() as Array<{ name: string }>;
  const todoColNames = new Set(todoCols.map((c) => c.name));
  if (!todoColNames.has('due_date')) {
    db.exec(`ALTER TABLE todos ADD COLUMN due_date TEXT`);
  }
}

ensureMultiUserSchema();

// --- Users & Sessions ---
interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  display_name: string;
  created_at: string;
}

function mapUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function validateStrongPassword(password: string): string | null {
  if (
    password.length < 8 ||
    !/[A-Z]/.test(password) ||
    !/[a-z]/.test(password) ||
    !/[0-9]/.test(password) ||
    !/[^A-Za-z0-9]/.test(password)
  ) {
    return '密碼需至少 8 個字元，並同時包含大寫英文、小寫英文、數字與符號';
  }
  return null;
}

export function createUser(
  username: string,
  password: string,
  displayName?: string,
  requireStrongPassword = true
): User {
  const cleanUsername = username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,32}$/.test(cleanUsername)) {
    throw new Error('帳號需為 2~32 個英文字母、數字或 . _ -');
  }
  if (requireStrongPassword) {
    const pwdErr = validateStrongPassword(password);
    if (pwdErr) throw new Error(pwdErr);
  } else if (password.length < 8) {
    throw new Error('密碼長度至少需 8 個字元');
  }

  const existing = db
    .prepare<unknown[], { id: string }>(`SELECT id FROM users WHERE username = ?`)
    .get(cleanUsername);
  if (existing) {
    throw new Error('此帳號已被註冊，請換一個帳號名稱');
  }

  const id = uuidv4();
  const createdAt = new Date().toISOString();
  const name = (displayName ?? '').trim() || cleanUsername;
  const passwordHash = hashPassword(password);

  db.prepare(
    `INSERT INTO users (id, username, password_hash, display_name, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(id, cleanUsername, passwordHash, name, createdAt);

  return { id, username: cleanUsername, displayName: name, createdAt };
}

export function authenticateUser(username: string, password: string): User | null {
  const cleanUsername = username.trim().toLowerCase();
  const row = db
    .prepare<unknown[], UserRow>(`SELECT * FROM users WHERE username = ?`)
    .get(cleanUsername);
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return mapUser(row);
}

export function getUserById(userId: string): User | null {
  const row = db.prepare<unknown[], UserRow>(`SELECT * FROM users WHERE id = ?`).get(userId);
  return row ? mapUser(row) : null;
}

export function getUserByUsername(username: string): User | null {
  const cleanUsername = username.trim().toLowerCase();
  if (!cleanUsername) return null;
  const row = db
    .prepare<unknown[], UserRow>(`SELECT * FROM users WHERE username = ?`)
    .get(cleanUsername);
  return row ? mapUser(row) : null;
}

export function getSingleOwnerUser(): User | null {
  const row = db
    .prepare<unknown[], UserRow>(`SELECT * FROM users ORDER BY created_at ASC LIMIT 1`)
    .get();
  return row ? mapUser(row) : null;
}

export function authenticateSingleOwner(password: string): User | null {
  const row = db
    .prepare<unknown[], UserRow>(`SELECT * FROM users ORDER BY created_at ASC LIMIT 1`)
    .get();
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return mapUser(row);
}

export function countUsers(): number {
  const row = db.prepare<unknown[], { cnt: number }>(`SELECT COUNT(*) as cnt FROM users`).get();
  return row?.cnt ?? 0;
}

function formatIsoInTimezone(date: Date, tz: string, hour: number, minute: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  // Compute timezone offset for that date (e.g. +08:00)
  const tzParts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    timeZoneName: 'shortOffset',
  }).formatToParts(date);
  const rawOffset = tzParts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+8';
  const match = rawOffset.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
  let offsetStr = '+08:00';
  if (match) {
    offsetStr = `${match[1]}${match[2].padStart(2, '0')}:${(match[3] || '00').padStart(2, '0')}`;
  } else if (rawOffset === 'GMT' || rawOffset === 'UTC') {
    offsetStr = '+00:00';
  }
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}:00${offsetStr}`;
}

export function seedRailwayTrialReminderIfNeeded(userId: string): void {
  if (!process.env.RAILWAY_ENVIRONMENT && !process.env.RAILWAY_PROJECT_ID) return;
  const already = db
    .prepare<unknown[], { value: string }>(
      `SELECT value FROM app_meta WHERE key = 'railway_trial_reminder_seeded'`
    )
    .get();
  if (already) return;

  const tz = (process.env.TIMEZONE || 'Asia/Hong_Kong').trim() || 'Asia/Hong_Kong';
  const targetDate = new Date(Date.now() + 29 * 24 * 60 * 60 * 1000);
  try {
    createEvent(userId, {
      title: '提醒：切換 Railway 為 Free 方案並重新部署',
      description:
        'Railway 30 天免費試用即將到期。請登入 railway.com 確認切換至 Free 方案並對 WhatSchedule 服務按 Redeploy，即可繼續使用（資料與 WhatsApp 連線會完整保留）。',
      startTime: formatIsoInTimezone(targetDate, tz, 10, 0),
      endTime: formatIsoInTimezone(targetDate, tz, 10, 30),
      color: '#f59e0b',
      reminderMinutes: 60,
      source: 'web',
    });
    db.prepare(
      `INSERT OR REPLACE INTO app_meta (key, value) VALUES ('railway_trial_reminder_seeded', '1')`
    ).run();
    console.log('[Railway] 已自動建立第 29 天「切換 Railway 為 Free 方案」預設提醒行程');
  } catch (err) {
    console.error('[Railway] 無法建立預設提醒行程：', err);
  }
}

export function ensureOwnerFromEnv(): void {
  const ownerPassword = (process.env.OWNER_PASSWORD || '').trim();
  if (ownerPassword && countUsers() === 0) {
    const ownerUsername = (process.env.OWNER_USERNAME || 'ws').trim().toLowerCase();
    const ownerDisplay = (process.env.OWNER_DISPLAY_NAME || ownerUsername).trim();
    try {
      const created = createUser(ownerUsername, ownerPassword, ownerDisplay, false);
      console.log(`[Auth] 已透過 OWNER_PASSWORD 建立唯一擁有者帳號：${ownerUsername}`);
      seedRailwayTrialReminderIfNeeded(created.id);
    } catch (err) {
      console.error('[Auth] 無法透過 OWNER_PASSWORD 建立擁有者：', err);
    }
  }
  applyResetOwnerPasswordFromEnv();
}

export function applyResetOwnerPasswordFromEnv(): void {
  const resetPassword = (process.env.RESET_OWNER_PASSWORD || '').trim();
  if (!resetPassword) return;
  if (resetPassword.length < 8) {
    console.error('[Auth] RESET_OWNER_PASSWORD 長度不足 8 碼，已略過重設。');
    return;
  }

  const appliedRow = db
    .prepare<unknown[], { value: string }>(
      `SELECT value FROM app_meta WHERE key = 'reset_password_applied_hash'`
    )
    .get();
  if (appliedRow && verifyPassword(resetPassword, appliedRow.value)) {
    // Already applied this exact reset password previously; do not overwrite user's later changes.
    return;
  }

  const targetUsername = (process.env.OWNER_USERNAME || '').trim().toLowerCase();
  const ownerRow = targetUsername
    ? db
        .prepare<unknown[], UserRow>(`SELECT * FROM users WHERE username = ?`)
        .get(targetUsername)
    : db
        .prepare<unknown[], UserRow>(`SELECT * FROM users ORDER BY created_at ASC LIMIT 1`)
        .get();

  if (!ownerRow) return;

  const newHash = hashPassword(resetPassword);
  const appliedMarkerHash = hashPassword(resetPassword);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, ownerRow.id);
  db.prepare(
    `INSERT OR REPLACE INTO app_meta (key, value) VALUES ('reset_password_applied_hash', ?)`
  ).run(appliedMarkerHash);
  deleteSessionsByUserId(ownerRow.id);
  console.log(`[Auth] 已透過 RESET_OWNER_PASSWORD 重設擁有者密碼並清除所有舊登入狀態：${ownerRow.username}`);
}

export function changeUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): void {
  const pwdErr = validateStrongPassword(newPassword);
  if (pwdErr) {
    throw new Error(pwdErr);
  }
  const row = db.prepare<unknown[], UserRow>(`SELECT * FROM users WHERE id = ?`).get(userId);
  if (!row) {
    throw new Error('找不到帳號');
  }
  if (!verifyPassword(currentPassword, row.password_hash)) {
    throw new Error('目前密碼不正確');
  }
  const nextHash = hashPassword(newPassword);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(nextHash, userId);
  deleteSessionsByUserId(userId);
}

export function resetUserPasswordById(userId: string, newPassword: string): void {
  const pwdErr = validateStrongPassword(newPassword);
  if (pwdErr) {
    throw new Error(pwdErr);
  }
  const row = db.prepare<unknown[], UserRow>(`SELECT * FROM users WHERE id = ?`).get(userId);
  if (!row) {
    throw new Error('找不到帳號');
  }
  const nextHash = hashPassword(newPassword);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(nextHash, userId);
  deleteSessionsByUserId(userId);
}

export function deleteSessionsByUserId(userId: string): void {
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
}

export function clearAllSessions(): void {
  db.prepare(`DELETE FROM sessions`).run();
}

export function savePendingActions(
  userId: string,
  actionsJson: string,
  summary: string,
  ttlMs = 5 * 60 * 1000
): void {
  db.prepare(
    `INSERT OR REPLACE INTO pending_actions (user_id, actions_json, summary, expires_at) VALUES (?, ?, ?, ?)`
  ).run(userId, actionsJson, summary, Date.now() + ttlMs);
}

export function getPendingActions(
  userId: string
): { actionsJson: string; summary: string; expiresAt: number } | null {
  const row = db
    .prepare<unknown[], { actions_json: string; summary: string; expires_at: number }>(
      `SELECT actions_json, summary, expires_at FROM pending_actions WHERE user_id = ?`
    )
    .get(userId);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    clearPendingActions(userId);
    return null;
  }
  return {
    actionsJson: row.actions_json,
    summary: row.summary,
    expiresAt: row.expires_at,
  };
}

export function clearPendingActions(userId: string): void {
  db.prepare(`DELETE FROM pending_actions WHERE user_id = ?`).run(userId);
}

export function getDataDir(): string {
  return DATA_DIR;
}

export function getDbPath(): string {
  return DB_PATH;
}

export function recordSentMessageId(userId: string, msgId: string): void {
  const now = Date.now();
  db.prepare(
    `INSERT OR REPLACE INTO sent_message_ids (msg_id, user_id, created_at) VALUES (?, ?, ?)`
  ).run(msgId, userId, now);
  // Prune entries older than 10 minutes
  db.prepare(`DELETE FROM sent_message_ids WHERE created_at < ?`).run(now - 10 * 60 * 1000);
}

export function hasSentMessageId(msgId: string): boolean {
  const row = db
    .prepare<unknown[], { msg_id: string }>(`SELECT msg_id FROM sent_message_ids WHERE msg_id = ?`)
    .get(msgId);
  return Boolean(row);
}

export async function backupDatabase(destPath: string): Promise<void> {
  await db.backup(destPath);
}

export function restoreEventSnapshot(userId: string, ev: CalendarEvent): CalendarEvent {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO events (
       id, user_id, title, description, location, start_time, end_time, all_day,
       color, reminder_minutes, reminder_sent, source, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ev.id,
    userId,
    ev.title,
    ev.description || '',
    ev.location || '',
    ev.startTime,
    ev.endTime,
    ev.allDay ? 1 : 0,
    ev.color || '#2563eb',
    ev.reminderMinutes ?? null,
    ev.reminderSent ? 1 : 0,
    ev.source || 'web',
    ev.createdAt || now,
    now
  );
  return getEventById(userId, ev.id) || ev;
}

export function restoreTodoSnapshot(userId: string, todo: TodoItem): TodoItem {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO todos (
       id, user_id, title, notes, priority, due_date, completed, source, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    todo.id,
    userId,
    todo.title,
    todo.notes || '',
    todo.priority || 'normal',
    todo.dueDate ?? null,
    todo.completed ? 1 : 0,
    todo.source || 'web',
    todo.createdAt || now,
    now
  );
  return getTodoById(userId, todo.id) || todo;
}

export function pushUndoBatch(userId: string, snapshotJson: string): void {
  db.prepare(
    `INSERT INTO undo_history (user_id, snapshot_json, created_at) VALUES (?, ?, ?)`
  ).run(userId, snapshotJson, Date.now());
  // Keep only the latest 15 undo batches per user
  db.prepare(
    `DELETE FROM undo_history
     WHERE user_id = ? AND id NOT IN (
       SELECT id FROM undo_history WHERE user_id = ? ORDER BY id DESC LIMIT 15
     )`
  ).run(userId, userId);
}

export function popUndoBatch(userId: string): string | null {
  const row = db
    .prepare<unknown[], { id: number; snapshot_json: string }>(
      `SELECT id, snapshot_json FROM undo_history WHERE user_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(userId);
  if (!row) return null;
  db.prepare(`DELETE FROM undo_history WHERE id = ?`).run(row.id);
  return row.snapshot_json;
}

export function closeDatabase(): void {
  try {
    db.close();
  } catch {
    // ignore
  }
}

export function createSession(userId: string): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  ).run(token, userId, expiresAt, now.toISOString());
  return { token, expiresAt };
}

export function getUserBySessionToken(token: string): User | null {
  if (!token) return null;
  const row = db
    .prepare<unknown[], UserRow & { expires_at: string }>(
      `SELECT u.*, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
    return null;
  }
  return mapUser(row);
}

export function deleteSession(token: string): void {
  db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
}

// --- Events ---
interface EventRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  location: string;
  start_time: string;
  end_time: string;
  all_day: number;
  color: string;
  reminder_minutes: number | null;
  reminder_sent: number;
  source: 'whatsapp' | 'web' | 'simulator' | 'icloud' | 'google';
  icloud_uid: string | null;
  icloud_url: string | null;
  icloud_etag: string | null;
  created_at: string;
  updated_at: string;
}

function mapEventRow(row: EventRow): CalendarEvent {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    location: row.location,
    startTime: row.start_time,
    endTime: row.end_time,
    allDay: Boolean(row.all_day),
    color: row.color,
    reminderMinutes: row.reminder_minutes,
    reminderSent: Boolean(row.reminder_sent),
    source: row.source,
    icloudUid: row.icloud_uid ?? null,
    icloudUrl: row.icloud_url ?? null,
    icloudEtag: row.icloud_etag ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listEvents(userId: string, startIso?: string, endIso?: string): CalendarEvent[] {
  if (startIso && endIso) {
    const stmt = db.prepare<unknown[], EventRow>(
      `SELECT * FROM events
       WHERE user_id = ? AND end_time >= ? AND start_time <= ?
       ORDER BY start_time ASC`
    );
    return stmt.all(userId, startIso, endIso).map(mapEventRow);
  }
  const stmt = db.prepare<unknown[], EventRow>(
    `SELECT * FROM events WHERE user_id = ? ORDER BY start_time ASC`
  );
  return stmt.all(userId).map(mapEventRow);
}

export function getEventById(userId: string, id: string): CalendarEvent | null {
  const stmt = db.prepare<unknown[], EventRow>(
    `SELECT * FROM events WHERE id = ? AND user_id = ?`
  );
  const row = stmt.get(id, userId);
  return row ? mapEventRow(row) : null;
}

export function createEvent(userId: string, input: CreateEventInput): CalendarEvent {
  const now = new Date().toISOString();
  const startDate = new Date(input.startTime);
  if (Number.isNaN(startDate.getTime())) {
    throw new Error(`Invalid startTime: ${input.startTime}`);
  }
  const endDate = input.endTime
    ? new Date(input.endTime)
    : new Date(startDate.getTime() + 60 * 60 * 1000);
  if (Number.isNaN(endDate.getTime())) {
    throw new Error(`Invalid endTime: ${input.endTime}`);
  }

  const id = uuidv4();
  const stmt = db.prepare(`
    INSERT INTO events (
      id, user_id, title, description, location, start_time, end_time,
      all_day, color, reminder_minutes, reminder_sent, source,
      icloud_uid, icloud_url, icloud_etag, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    id,
    userId,
    input.title.trim(),
    (input.description ?? '').trim(),
    (input.location ?? '').trim(),
    startDate.toISOString(),
    endDate.toISOString(),
    input.allDay ? 1 : 0,
    input.color || '#2563eb',
    input.reminderMinutes === undefined ? null : input.reminderMinutes,
    input.source || 'web',
    input.icloudUid ?? null,
    input.icloudUrl ?? null,
    input.icloudEtag ?? null,
    now,
    now
  );

  return getEventById(userId, id)!;
}

export function findEventByICloudUid(userId: string, icloudUid: string): CalendarEvent | null {
  const row = db
    .prepare<unknown[], EventRow>(`SELECT * FROM events WHERE user_id = ? AND icloud_uid = ?`)
    .get(userId, icloudUid);
  return row ? mapEventRow(row) : null;
}

export function setEventICloudMeta(
  userId: string,
  id: string,
  meta: { icloudUid: string | null; icloudUrl: string | null; icloudEtag: string | null }
): void {
  db.prepare(
    `UPDATE events SET icloud_uid = ?, icloud_url = ?, icloud_etag = ?, updated_at = ? WHERE id = ? AND user_id = ?`
  ).run(meta.icloudUid, meta.icloudUrl, meta.icloudEtag, new Date().toISOString(), id, userId);
}

export function listUsersWithICloudEnabled(): string[] {
  const rows = db
    .prepare<unknown[], { user_id: string }>(
      `SELECT user_id FROM user_settings WHERE key = 'icloudEnabled' AND value = 'true'`
    )
    .all();
  return rows.map((r) => r.user_id);
}

export function listUsersWithGoogleIcs(): string[] {
  const rows = db
    .prepare<unknown[], { user_id: string }>(
      `SELECT user_id FROM user_settings WHERE key = 'googleIcsUrl' AND trim(value) != ''`
    )
    .all();
  return rows.map((r) => r.user_id);
}

export function listAllUserIds(): string[] {
  const rows = db.prepare<unknown[], { id: string }>(`SELECT id FROM users`).all();
  return rows.map((r) => r.id);
}

export function getRawSettingValue(userId: string, key: string): string | null {
  const row = db
    .prepare<unknown[], { value: string }>(
      `SELECT value FROM user_settings WHERE user_id = ? AND key = ?`
    )
    .get(userId, key);
  return row ? row.value : null;
}

export function setRawSettingValue(userId: string, key: string, value: string): void {
  db.prepare(
    `INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?)
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value`
  ).run(userId, key, value);
}

export function updateEvent(
  userId: string,
  id: string,
  input: UpdateEventInput
): CalendarEvent | null {
  const existing = getEventById(userId, id);
  if (!existing) return null;

  const startIso = input.startTime ? new Date(input.startTime).toISOString() : existing.startTime;
  const endIso = input.endTime ? new Date(input.endTime).toISOString() : existing.endTime;
  const startChanged = input.startTime !== undefined && startIso !== existing.startTime;
  const reminderChanged =
    input.reminderMinutes !== undefined && input.reminderMinutes !== existing.reminderMinutes;

  const reminderSent =
    input.reminderSent !== undefined
      ? input.reminderSent
      : startChanged || reminderChanged
        ? false
        : existing.reminderSent;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE events SET
      title = ?,
      description = ?,
      location = ?,
      start_time = ?,
      end_time = ?,
      all_day = ?,
      color = ?,
      reminder_minutes = ?,
      reminder_sent = ?,
      updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    input.title !== undefined ? input.title.trim() : existing.title,
    input.description !== undefined ? input.description.trim() : existing.description,
    input.location !== undefined ? input.location.trim() : existing.location,
    startIso,
    endIso,
    input.allDay !== undefined ? (input.allDay ? 1 : 0) : existing.allDay ? 1 : 0,
    input.color !== undefined ? input.color : existing.color,
    input.reminderMinutes !== undefined ? input.reminderMinutes : existing.reminderMinutes,
    reminderSent ? 1 : 0,
    now,
    id,
    userId
  );

  return getEventById(userId, id);
}

export function deleteEvent(userId: string, id: string): boolean {
  const result = db.prepare(`DELETE FROM events WHERE id = ? AND user_id = ?`).run(id, userId);
  return result.changes > 0;
}

// --- Todos (Unscheduled Tasks) ---
interface TodoRow {
  id: string;
  user_id: string;
  title: string;
  notes: string;
  priority: 'high' | 'normal' | 'low';
  due_date: string | null;
  completed: number;
  source: 'whatsapp' | 'web' | 'simulator';
  created_at: string;
  updated_at: string;
}

function mapTodoRow(row: TodoRow): TodoItem {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    notes: row.notes,
    priority: row.priority === 'high' || row.priority === 'low' ? row.priority : 'normal',
    dueDate: row.due_date || null,
    completed: Boolean(row.completed),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listTodos(userId: string, includeCompleted = true): TodoItem[] {
  if (includeCompleted) {
    return db
      .prepare<unknown[], TodoRow>(
        `SELECT * FROM todos WHERE user_id = ?
         ORDER BY completed ASC,
           CASE WHEN due_date IS NOT NULL AND due_date != '' THEN 0 ELSE 1 END ASC,
           due_date ASC,
           CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END ASC,
           created_at DESC`
      )
      .all(userId)
      .map(mapTodoRow);
  }
  return db
    .prepare<unknown[], TodoRow>(
      `SELECT * FROM todos WHERE user_id = ? AND completed = 0
       ORDER BY
         CASE WHEN due_date IS NOT NULL AND due_date != '' THEN 0 ELSE 1 END ASC,
         due_date ASC,
         CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END ASC,
         created_at DESC`
    )
    .all(userId)
    .map(mapTodoRow);
}

export function getTodoById(userId: string, id: string): TodoItem | null {
  const row = db
    .prepare<unknown[], TodoRow>(`SELECT * FROM todos WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  return row ? mapTodoRow(row) : null;
}

export function createTodo(userId: string, input: CreateTodoInput): TodoItem {
  const id = uuidv4();
  const now = new Date().toISOString();
  const priority =
    input.priority === 'high' || input.priority === 'low' ? input.priority : 'normal';
  const dueDate =
    typeof input.dueDate === 'string' && input.dueDate.trim() ? input.dueDate.trim() : null;
  db.prepare(`
    INSERT INTO todos (id, user_id, title, notes, priority, due_date, completed, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).run(
    id,
    userId,
    input.title.trim(),
    (input.notes ?? '').trim(),
    priority,
    dueDate,
    input.source || 'web',
    now,
    now
  );
  return getTodoById(userId, id)!;
}

export function updateTodo(userId: string, id: string, input: UpdateTodoInput): TodoItem | null {
  const existing = getTodoById(userId, id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const priority =
    input.priority === 'high' || input.priority === 'low' || input.priority === 'normal'
      ? input.priority
      : existing.priority;
  const nextDueDate =
    input.dueDate === undefined
      ? existing.dueDate
      : typeof input.dueDate === 'string' && input.dueDate.trim()
        ? input.dueDate.trim()
        : null;
  db.prepare(`
    UPDATE todos SET title = ?, notes = ?, priority = ?, due_date = ?, completed = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    input.title !== undefined ? input.title.trim() : existing.title,
    input.notes !== undefined ? input.notes.trim() : existing.notes,
    priority,
    nextDueDate,
    input.completed !== undefined ? (input.completed ? 1 : 0) : existing.completed ? 1 : 0,
    now,
    id,
    userId
  );
  return getTodoById(userId, id);
}

export function deleteTodo(userId: string, id: string): boolean {
  const result = db.prepare(`DELETE FROM todos WHERE id = ? AND user_id = ?`).run(id, userId);
  return result.changes > 0;
}

export function getPendingReminderEvents(): CalendarEvent[] {
  const stmt = db.prepare<unknown[], EventRow>(
    `SELECT * FROM events
     WHERE reminder_minutes IS NOT NULL
       AND reminder_sent = 0
     ORDER BY start_time ASC`
  );
  return stmt.all().map(mapEventRow);
}

export function markReminderSent(id: string): void {
  db.prepare(`UPDATE events SET reminder_sent = 1, updated_at = ? WHERE id = ?`).run(
    new Date().toISOString(),
    id
  );
}

// --- Message Logs ---
export function logMessage(
  userId: string,
  entry: Omit<ChatMessageLog, 'id' | 'userId' | 'createdAt'>
): ChatMessageLog {
  const id = uuidv4();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO message_logs (id, user_id, channel, sender_jid, direction, text, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, entry.channel, entry.senderJid, entry.direction, entry.text, createdAt);

  return { id, userId, ...entry, createdAt };
}

export function listRecentMessages(userId: string, limit = 50): ChatMessageLog[] {
  const stmt = db.prepare<
    unknown[],
    {
      id: string;
      user_id: string;
      channel: 'whatsapp' | 'simulator' | 'reminder';
      sender_jid: string;
      direction: 'in' | 'out';
      text: string;
      created_at: string;
    }
  >(`SELECT * FROM message_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`);
  return stmt
    .all(userId, limit)
    .reverse()
    .map((r) => ({
      id: r.id,
      userId: r.user_id,
      channel: r.channel,
      senderJid: r.sender_jid,
      direction: r.direction,
      text: r.text,
      createdAt: r.created_at,
    }));
}

// --- Per-user Settings ---
function getRawUserSettingsMap(userId: string): Record<string, string> {
  const rows = db
    .prepare<unknown[], { key: string; value: string }>(
      `SELECT key, value FROM user_settings WHERE user_id = ?`
    )
    .all(userId);
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

export function getSettings(userId: string): AppSettings {
  const saved = getRawUserSettingsMap(userId);
  const pick = (key: string, envKey: string, fallback: string) =>
    saved[key] !== undefined ? saved[key] : process.env[envKey] || fallback;

  const defaultRemStr = saved.defaultReminderMinutes ?? '15';
  const defaultReminderMinutes =
    defaultRemStr === '' || defaultRemStr === 'null' ? null : Number(defaultRemStr);

  return {
    timezone: pick('timezone', 'TIMEZONE', 'Asia/Hong_Kong'),
    aiProvider: (pick('aiProvider', 'AI_PROVIDER', 'openai') === 'gemini'
      ? 'gemini'
      : 'openai') as 'gemini' | 'openai',
    geminiApiKey: pick('geminiApiKey', 'GEMINI_API_KEY', ''),
    geminiModel: pick('geminiModel', 'GEMINI_MODEL', 'gemini-2.5-flash'),
    openaiApiKey: pick('openaiApiKey', 'OPENAI_API_KEY', ''),
    openaiBaseUrl: pick('openaiBaseUrl', 'OPENAI_BASE_URL', 'https://openrouter.ai/api/v1'),
    openaiModel: pick('openaiModel', 'OPENAI_MODEL', 'qwen/qwen3-vl-235b-a22b-instruct'),
    waListenMode: (() => {
      const m = pick('waListenMode', 'WA_LISTEN_MODE', 'self');
      return m === 'whitelist' || m === 'whitelist_only' ? m : 'self';
    })() as 'self' | 'whitelist' | 'whitelist_only',
    waAllowedJids: pick('waAllowedJids', 'WA_ALLOWED_JIDS', ''),
    waNotifyJid: saved.waNotifyJid ?? '',
    waTriggerPrefix: pick('waTriggerPrefix', 'WA_TRIGGER_PREFIX', ''),
    defaultReminderMinutes: Number.isNaN(defaultReminderMinutes) ? 15 : defaultReminderMinutes,
    icloudEnabled: saved.icloudEnabled === 'true',
    icloudAppleId: saved.icloudAppleId ?? '',
    icloudAppPassword: saved.icloudAppPassword ?? '',
    icloudCalendarUrl: saved.icloudCalendarUrl ?? '',
    icloudCalendarName: saved.icloudCalendarName ?? '',
    googleIcsUrl: saved.googleIcsUrl ?? '',
    dailyDigestEnabled: saved.dailyDigestEnabled !== 'false',
    dailyTodayTimes: saved.dailyTodayTimes ?? '07:30,11:30,17:30',
    dailyTomorrowTimes: saved.dailyTomorrowTimes ?? '23:00',
  };
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '****';
  return `****${trimmed.slice(-4)}`;
}

export function isMaskedSecret(value: unknown): boolean {
  return typeof value === 'string' && value.trim().startsWith('****');
}

export function getMaskedSettings(userId: string): MaskedAppSettings {
  const raw = getSettings(userId);
  return {
    ...raw,
    geminiApiKey: maskSecret(raw.geminiApiKey),
    openaiApiKey: maskSecret(raw.openaiApiKey),
    icloudAppPassword: maskSecret(raw.icloudAppPassword),
    hasGeminiApiKey: Boolean(raw.geminiApiKey.trim()),
    hasOpenaiApiKey: Boolean(raw.openaiApiKey.trim()),
    hasIcloudAppPassword: Boolean(raw.icloudAppPassword.trim()),
  };
}

const SECRET_SETTING_KEYS = new Set(['geminiApiKey', 'openaiApiKey', 'icloudAppPassword']);

export function updateSettings(userId: string, partial: Partial<AppSettings>): AppSettings {
  const upsert = db.prepare(`
    INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value
  `);
  const tx = db.transaction((entries: [string, string][]) => {
    for (const [k, v] of entries) {
      upsert.run(userId, k, v);
    }
  });

  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(partial)) {
    if (value === undefined) continue;
    // Ignore non-persisted computed flags
    if (key.startsWith('has')) continue;
    // Protect secret keys: never overwrite with masked placeholders or empty strings
    if (SECRET_SETTING_KEYS.has(key)) {
      if (typeof value !== 'string' || !value.trim() || isMaskedSecret(value)) {
        continue;
      }
    }
    entries.push([key, value === null ? 'null' : String(value)]);
  }
  if (entries.length > 0) {
    tx(entries);
  }
  return getSettings(userId);
}

// --- App Meta & Web Push Subscriptions ---
export function getAppMeta(key: string): string | null {
  const row = db
    .prepare<unknown[], { value: string }>(`SELECT value FROM app_meta WHERE key = ?`)
    .get(key);
  return row ? row.value : null;
}

export function setAppMeta(key: string, value: string): void {
  db.prepare(`INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)`).run(key, value);
}

export interface StoredPushSubscription {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string;
  createdAt: string;
}

export function upsertPushSubscription(
  userId: string,
  input: { endpoint: string; p256dh: string; auth: string; userAgent?: string }
): void {
  const id = uuidv4();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET
      user_id = excluded.user_id,
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      user_agent = excluded.user_agent
  `).run(id, userId, input.endpoint, input.p256dh, input.auth, (input.userAgent || '').slice(0, 200), now);
}

export function listPushSubscriptions(userId: string): StoredPushSubscription[] {
  const rows = db
    .prepare<
      unknown[],
      {
        id: string;
        user_id: string;
        endpoint: string;
        p256dh: string;
        auth: string;
        user_agent: string;
        created_at: string;
      }
    >(`SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC`)
    .all(userId);
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    userAgent: r.user_agent,
    createdAt: r.created_at,
  }));
}

export function countPushSubscriptions(userId: string): number {
  const row = db
    .prepare<unknown[], { cnt: number }>(
      `SELECT COUNT(*) as cnt FROM push_subscriptions WHERE user_id = ?`
    )
    .get(userId);
  return row?.cnt ?? 0;
}

export function deletePushSubscription(userId: string, endpoint?: string): number {
  if (endpoint) {
    return db
      .prepare(`DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?`)
      .run(userId, endpoint).changes;
  }
  return db.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?`).run(userId).changes;
}

export function deletePushSubscriptionByEndpoint(endpoint: string): void {
  db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(endpoint);
}
