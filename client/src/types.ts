export interface User {
  id: string;
  username: string;
  displayName: string;
  createdAt: string;
}

export interface CalendarEvent {
  id: string;
  userId: string;
  title: string;
  description: string;
  location: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  color: string;
  reminderMinutes: number | null;
  reminderSent: boolean;
  source: 'whatsapp' | 'web' | 'simulator' | 'icloud' | 'google';
  createdAt: string;
  updatedAt: string;
}

export interface TodoItem {
  id: string;
  userId: string;
  title: string;
  notes: string;
  priority: 'high' | 'normal' | 'low';
  dueDate: string | null;
  completed: boolean;
  source: 'whatsapp' | 'web' | 'simulator';
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageLog {
  id: string;
  userId: string;
  channel: 'whatsapp' | 'simulator' | 'reminder';
  senderJid: string;
  direction: 'in' | 'out';
  text: string;
  createdAt: string;
}

export interface AuthConfig {
  singleOwnerMode: boolean;
  registrationOpen: boolean;
  requiresSetupCode: boolean;
  setupRequired?: boolean;
  firstTimeSetup?: boolean;
  defaultUsername?: string;
  version: string;
}

export interface AppSettings {
  timezone: string;
  aiProvider: 'gemini' | 'openai';
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  waListenMode: 'self' | 'whitelist' | 'whitelist_only';
  waAllowedJids: string;
  waNotifyJid: string;
  waTriggerPrefix: string;
  defaultReminderMinutes: number | null;
  icloudEnabled: boolean;
  icloudAppleId: string;
  icloudAppPassword: string;
  icloudCalendarUrl: string;
  icloudCalendarName: string;
  googleIcsUrl: string;
  dailyDigestEnabled: boolean;
  dailyTodayTimes: string;
  dailyTomorrowTimes: string;
  hasGeminiApiKey?: boolean;
  hasOpenaiApiKey?: boolean;
  hasIcloudAppPassword?: boolean;
}

export interface ICloudCalendarInfo {
  url: string;
  displayName: string;
  color: string;
}

export type WhatsAppConnectionState = 'disconnected' | 'connecting' | 'qr' | 'connected';

export interface WhatsAppStatus {
  state: WhatsAppConnectionState;
  qrDataUrl: string | null;
  pairingCode: string | null;
  pairingCooldownUntil: number | null;
  /** Full international number (digits only) the active pairingCode was issued for */
  pairingPhone: string | null;
  /** Estimated time the active pairingCode stops working */
  pairingExpiresAt: number | null;
  phoneNumber: string | null;
  userName: string | null;
  selfJid: string | null;
  lastError: string | null;
}

export interface WhatsAppDiagnosis {
  level: 'ok' | 'info' | 'problem';
  title: string;
  advice: string;
  /** Recent pairing/connection events, oldest first; phone numbers are masked */
  events: Array<{ at: number; text: string }>;
}

export interface WhatsAppDiagnosticsReport {
  diagnosis: WhatsAppDiagnosis;
  /** Whether the server can reach WhatsApp at all */
  whatsappReachable: boolean;
  version: string | null;
}
