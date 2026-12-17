import type {
  AppSettings,
  AuthConfig,
  CalendarEvent,
  ChatMessageLog,
  ICloudCalendarInfo,
  TodoItem,
  User,
  WhatsAppDiagnosticsReport,
  WhatsAppStatus,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `HTTP ${res.status}`, res.status);
  }
  return data as T;
}

export const api = {
  getAuthConfig: () => request<AuthConfig>('/api/auth/config'),
  getMe: () => request<{ user: User }>('/api/auth/me').then((r) => r.user),
  register: (payload: {
    username: string;
    password: string;
    displayName?: string;
    setupCode?: string;
  }) =>
    request<{ user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((r) => r.user),
  login: (payload: { username: string; password: string }) =>
    request<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((r) => r.user),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; message?: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  requestPasswordResetOtp: (username: string) =>
    request<{ ok: boolean; cooldownSec?: number; message?: string }>(
      '/api/auth/forgot-password/request',
      {
        method: 'POST',
        body: JSON.stringify({ username }),
      }
    ),
  resetPasswordWithOtp: (payload: { username: string; otp: string; newPassword: string }) =>
    request<{ ok: boolean; user: User }>('/api/auth/forgot-password/reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((r) => r.user),
  importBackup: async (file: File): Promise<{ ok: boolean; message?: string }> => {
    const res = await fetch('/api/backup/import', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/gzip' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || `HTTP ${res.status}`, res.status);
    }
    return data as { ok: boolean; message?: string };
  },

  listEvents: () => request<{ events: CalendarEvent[] }>('/api/events').then((r) => r.events),
  createEvent: (payload: Partial<CalendarEvent>) =>
    request<{ event: CalendarEvent }>('/api/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((r) => r.event),
  updateEvent: (id: string, payload: Partial<CalendarEvent>) =>
    request<{ event: CalendarEvent }>(`/api/events/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }).then((r) => r.event),
  deleteEvent: (id: string) =>
    request<{ ok: boolean }>(`/api/events/${id}`, { method: 'DELETE' }),

  listTodos: () => request<{ todos: TodoItem[] }>('/api/todos').then((r) => r.todos),
  createTodo: (payload: { title: string; notes?: string; priority?: 'high' | 'normal' | 'low' }) =>
    request<{ todo: TodoItem }>('/api/todos', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((r) => r.todo),
  updateTodo: (id: string, payload: Partial<TodoItem>) =>
    request<{ todo: TodoItem }>(`/api/todos/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }).then((r) => r.todo),
  deleteTodo: (id: string) =>
    request<{ ok: boolean }>(`/api/todos/${id}`, { method: 'DELETE' }),

  getSettings: () => request<{ settings: AppSettings }>('/api/settings').then((r) => r.settings),
  updateSettings: (payload: Partial<AppSettings>) =>
    request<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }).then((r) => r.settings),
  sendBoardLinkToWhatsApp: () =>
    request<{ ok: boolean; boardUrl?: string }>('/api/board/send-link', {
      method: 'POST',
    }),
  testAiConnection: (payload: Partial<AppSettings>) =>
    request<{ ok: boolean; provider?: string; model?: string; latencyMs?: number; error?: string }>(
      '/api/settings/test-ai',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  listICloudCalendars: (payload: { icloudAppleId: string; icloudAppPassword: string }) =>
    request<{ ok: boolean; calendars: ICloudCalendarInfo[] }>('/api/icloud/calendars', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((r) => r.calendars),
  syncICloud: () =>
    request<{
      ok: boolean;
      summary: { pulled: number; updated: number; deleted: number; pushed: number };
    }>('/api/icloud/sync', { method: 'POST' }).then((r) => r.summary),
  syncGoogleIcs: (googleIcsUrl?: string) =>
    request<{
      ok: boolean;
      summary: { pulled: number; updated: number; deleted: number };
    }>('/api/google/sync', {
      method: 'POST',
      body: JSON.stringify(googleIcsUrl !== undefined ? { googleIcsUrl } : {}),
    }).then((r) => r.summary),

  getWhatsAppStatus: () =>
    request<{ status: WhatsAppStatus }>('/api/whatsapp/status').then((r) => r.status),
  checkWhatsApp: () => request<WhatsAppDiagnosticsReport>('/api/whatsapp/diagnostics'),
  listWhatsAppGroups: () =>
    request<{ groups: Array<{ jid: string; subject: string }> }>('/api/whatsapp/groups').then(
      (r) => r.groups
    ),
  connectWhatsApp: () =>
    request<{ status: WhatsAppStatus }>('/api/whatsapp/connect', { method: 'POST' }).then(
      (r) => r.status
    ),
  requestWhatsAppPairingCode: (phoneNumber: string) =>
    request<{ status: WhatsAppStatus; pairingCode: string | null }>('/api/whatsapp/pairing-code', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }).then((r) => r.status),
  disconnectWhatsApp: () =>
    request<{ status: WhatsAppStatus }>('/api/whatsapp/disconnect', { method: 'POST' }).then(
      (r) => r.status
    ),
  logoutWhatsApp: () =>
    request<{ status: WhatsAppStatus }>('/api/whatsapp/logout', { method: 'POST' }).then(
      (r) => r.status
    ),
  testWhatsApp: () =>
    request<{ ok: boolean }>('/api/whatsapp/test', { method: 'POST' }),
  testDigest: (mode: 'today' | 'tomorrow' | 'next_week') =>
    request<{ ok: boolean }>('/api/digest/test', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  getPushStatus: () =>
    request<{ publicKey: string; subscriptionCount: number }>('/api/push/status'),
  subscribePush: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ ok: boolean; subscriptionCount: number }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub),
    }),
  unsubscribePush: (endpoint?: string) =>
    request<{ ok: boolean; subscriptionCount: number }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),
  testPush: () =>
    request<{ ok: boolean; sent: number }>('/api/push/test', {
      method: 'POST',
    }),
  getUpdateStatus: () =>
    request<{
      status: {
        currentCommit: string | null;
        latestCommit: string | null;
        latestMessage: string | null;
        latestDate: string | null;
        hasUpdate: boolean;
        isDocker: boolean;
        canSelfUpdate: boolean;
        updating: boolean;
        lastError: string | null;
      };
    }>('/api/system/update-status').then((r) => r.status),
  triggerSelfUpdate: () =>
    request<{ ok: boolean; message: string }>('/api/system/self-update', {
      method: 'POST',
    }),
  getOpenRouterModels: () =>
    request<{
      models: Array<{
        id: string;
        name: string;
        tier: 'paid' | 'free';
        promptPerMillion: number;
        completionPerMillion: number;
      }>;
      live: boolean;
    }>('/api/ai/openrouter-models'),

  listMessages: () =>
    request<{ messages: ChatMessageLog[] }>('/api/messages?limit=80').then((r) => r.messages),
  sendChat: (text: string, image?: { base64: string; mimeType: string }) =>
    request<{ reply: string; mutated: boolean; actions: string[] }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({
        text,
        ...(image ? { imageBase64: image.base64, imageMimeType: image.mimeType } : {}),
      }),
    }),
};
