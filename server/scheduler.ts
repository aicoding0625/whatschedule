import { formatDateTimeInTz } from './ai.js';
import {
  getPendingReminderEvents,
  getRawSettingValue,
  getSettings,
  listAllUserIds,
  listEvents,
  listTodos,
  listUsersWithGoogleIcs,
  listUsersWithICloudEnabled,
  logMessage,
  markReminderSent,
  setRawSettingValue,
} from './db.js';
import { syncUserGoogleIcs, syncUserICloud } from './icloud.js';
import type { CalendarEvent } from './types.js';
import { checkUpdateStatus } from './updater.js';
import { hasPushSubscriptions, sendWebPushToUser } from './webpush.js';
import { whatsappPool } from './whatsapp.js';

let timer: NodeJS.Timeout | null = null;
let icloudTimer: NodeJS.Timeout | null = null;

function getTzParts(date: Date, timeZone: string): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  dateStr: string;
  hhmm: string;
  offset: string;
  weekday: string;
  dayOfWeek: number; // 0=Sun, 1=Mon, ..., 6=Sat
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;

  const tzParts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  const tzName = tzParts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+08:00';
  const offset = tzName === 'GMT' ? '+00:00' : tzName.replace('GMT', '');
  const weekday = new Intl.DateTimeFormat('zh-TW', { timeZone, weekday: 'short' }).format(date);
  const weekdayEn = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(date);
  const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    dateStr: `${map.year}-${map.month}-${map.day}`,
    hhmm: `${hour}:${map.minute}`,
    offset,
    weekday,
    dayOfWeek: dayMap[weekdayEn] ?? 0,
  };
}

function formatEventLine(ev: CalendarEvent, tz: string): string {
  const startStr = ev.allDay
    ? '全天'
    : new Intl.DateTimeFormat('zh-TW', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(ev.startTime));
  const endStr = ev.allDay
    ? ''
    : '–' +
      new Intl.DateTimeFormat('zh-TW', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(ev.endTime));
  const loc = ev.location ? ` 📍${ev.location}` : '';
  return `• ${startStr}${endStr}｜${ev.title}${loc}`;
}

function formatGroupedByDay(events: CalendarEvent[], tz: string): string {
  const groups = new Map<string, { label: string; items: CalendarEvent[] }>();
  for (const ev of events) {
    const p = getTzParts(new Date(ev.startTime), tz);
    let g = groups.get(p.dateStr);
    if (!g) {
      g = { label: `📅 ${p.month}/${p.day}（${p.weekday}）`, items: [] };
      groups.set(p.dateStr, g);
    }
    g.items.push(ev);
  }
  return Array.from(groups.values())
    .map((g) => `${g.label}\n${g.items.map((e) => formatEventLine(e, tz)).join('\n')}`)
    .join('\n\n');
}

function formatTodoDigestLine(
  t: { title: string; priority: 'high' | 'normal' | 'low'; dueDate: string | null },
  todayDateStr: string
): string {
  let dueSuffix = '';
  if (t.dueDate) {
    const dueDay = t.dueDate.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dueDay)) {
      if (dueDay < todayDateStr) {
        dueSuffix = `（⚠️ 已逾期 ${t.dueDate}）`;
      } else if (dueDay === todayDateStr) {
        dueSuffix = `（⏰ 今天到期${t.dueDate.length > 10 ? ` ${t.dueDate.slice(11)}` : ''}）`;
      } else {
        dueSuffix = `（限期 ${t.dueDate}）`;
      }
    } else {
      dueSuffix = `（限期 ${t.dueDate}）`;
    }
  }
  return `• ${t.priority === 'high' ? '🔴 ' : ''}${t.title}${dueSuffix}`;
}

export function buildDigestMessage(
  userId: string,
  mode: 'today' | 'tomorrow' | 'next_week'
): string {
  const settings = getSettings(userId);
  const tz = settings.timezone || 'Asia/Taipei';
  const now = new Date();
  const local = getTzParts(now, tz);
  const todayNoonMs = new Date(`${local.dateStr}T12:00:00${local.offset}`).getTime();

  if (mode === 'today') {
    const endOfTodayIso = new Date(`${local.dateStr}T23:59:59${local.offset}`).toISOString();
    const events = listEvents(userId, now.toISOString(), endOfTodayIso);
    const hourNum = Number(local.hour);
    const greeting =
      hourNum < 11 ? '☀️ 早安！' : hourNum < 17 ? '🌤️ 午間提醒！' : '🌇 傍晚提醒！';

    let body =
      events.length === 0
        ? `${greeting}今天（${local.month}/${local.day} ${local.weekday}）接下來沒有其他安排的行程。`
        : `${greeting}今天（${local.month}/${local.day} ${local.weekday}）接下來的行程（共 ${events.length} 項）：\n\n${events.map((e) => formatEventLine(e, tz)).join('\n')}`;

    const fiveDaysLater = getTzParts(new Date(todayNoonMs + 5 * 24 * 60 * 60 * 1000), tz).dateStr;
    const dueSoonTodos = listTodos(userId, false).filter((t) => {
      if (!t.dueDate) return false;
      const dueDay = t.dueDate.slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(dueDay) && dueDay <= fiveDaysLater;
    });
    if (dueSoonTodos.length > 0) {
      const todoText = dueSoonTodos
        .slice(0, 15)
        .map((t) => formatTodoDigestLine(t, local.dateStr))
        .join('\n');
      body += `\n\n📝 5 日內到期待辦（共 ${dueSoonTodos.length} 項）：\n${todoText}`;
    }
    return body;
  }

  const tomorrowDate = new Date(todayNoonMs + 24 * 60 * 60 * 1000);
  const tLocal = getTzParts(tomorrowDate, tz);

  // Nightly 23:00 digest: from tomorrow through the upcoming Sunday (on Sunday night -> Mon..next Sun) + open todos
  const daysToTargetSunday =
    mode === 'next_week' ? 7 : local.dayOfWeek === 0 ? 7 : 7 - local.dayOfWeek;
  const endDayDate = new Date(todayNoonMs + daysToTargetSunday * 24 * 60 * 60 * 1000);
  const endLocal = getTzParts(endDayDate, tz);
  const startIso = new Date(`${tLocal.dateStr}T00:00:00${tLocal.offset}`).toISOString();
  const endIso = new Date(`${endLocal.dateStr}T23:59:59${endLocal.offset}`).toISOString();
  const events = listEvents(userId, startIso, endIso);
  const openTodos = listTodos(userId, false);

  const rangeLabel =
    tLocal.dateStr === endLocal.dateStr
      ? `${tLocal.month}/${tLocal.day} ${tLocal.weekday}`
      : `${tLocal.month}/${tLocal.day} ${tLocal.weekday} ～ ${endLocal.month}/${endLocal.day} ${endLocal.weekday}`;

  const isNextWeek = mode === 'next_week' || local.dayOfWeek === 0;
  const headingTitle = isNextWeek ? '下週行程預告' : '本週行程預告';

  let body =
    events.length === 0
      ? `🌙 晚安！${isNextWeek ? '下週' : '本週'}（${rangeLabel}）目前沒有安排任何行程。`
      : `🌙 晚安！${headingTitle}（${rangeLabel}，共 ${events.length} 項）：\n\n${formatGroupedByDay(events, tz)}`;

  if (openTodos.length > 0) {
    const todoText = openTodos
      .slice(0, 15)
      .map((t) => formatTodoDigestLine(t, local.dateStr))
      .join('\n');
    body += `\n\n📝 未完成待辦事項（共 ${openTodos.length} 項）：\n${todoText}`;
  }
  return body;
}

export async function sendDigestNow(
  userId: string,
  mode: 'today' | 'tomorrow' | 'next_week'
): Promise<boolean> {
  const session = whatsappPool.getSession(userId);
  const waStatus = session.getStatus();
  const hasPush = hasPushSubscriptions(userId);
  if (waStatus.state !== 'connected' && !hasPush) return false;

  let text = buildDigestMessage(userId, mode);
  if (mode === 'tomorrow') {
    try {
      const upd = await checkUpdateStatus();
      if (upd.hasUpdate && upd.latestCommit) {
        const verInfo = `${upd.currentCommit || '舊版'} → ${upd.latestCommit}`;
        const summaryLine = upd.latestMessage ? `\n更新內容：${upd.latestMessage}` : '';
        const actionLine = upd.canSelfUpdate
          ? '\n回覆「更新系統」或「更新 App」即可立即自動更新！'
          : '\n前往 Railway 控制台按 Redeploy（或重跑部署指令）即可升級至最新版！';
        text += `\n\n🆕 偵測到 WhatSchedule 有新版本（${verInfo}）${summaryLine}${actionLine}`;
      }
    } catch {
      // ignore update check error during nightly digest
    }
  }
  let waSent = false;
  if (waStatus.state === 'connected') {
    waSent = await session.sendToSelf(text);
    if (waSent) {
      const log = logMessage(userId, {
        channel: 'reminder',
        senderJid: waStatus.selfJid || 'self',
        direction: 'out',
        text,
      });
      whatsappPool.emit('message', userId, log);
    }
  }

  let pushSent = false;
  if (hasPush) {
    const title = mode === 'today' ? 'WhatSchedule 今日行程提醒' : 'WhatSchedule 本週行程預告';
    try {
      const res = await sendWebPushToUser(userId, {
        title,
        body: text,
        url: '/board',
        tag: `digest-${mode}`,
      });
      pushSent = res.sent > 0;
    } catch (err) {
      console.error(`[WebPush:${userId}] digest push failed:`, err);
    }
  }

  return waSent || pushSent;
}

function parseTimeList(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .map((s) => {
      const m = s.match(/^(\d{1,2}):(\d{2})$/);
      if (!m) return '';
      return `${m[1].padStart(2, '0')}:${m[2]}`;
    })
    .filter(Boolean);
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

const DIGEST_CATCHUP_WINDOW_MIN = 15;

async function checkDailyDigests(): Promise<void> {
  const userIds = listAllUserIds();
  const now = new Date();

  for (const userId of userIds) {
    const settings = getSettings(userId);
    if (!settings.dailyDigestEnabled) continue;

    const session = whatsappPool.getSession(userId);
    if (session.getStatus().state !== 'connected' && !hasPushSubscriptions(userId)) continue;

    const tz = settings.timezone || 'Asia/Taipei';
    const local = getTzParts(now, tz);
    const nowMin = hhmmToMinutes(local.hhmm);

    const todayTimes = parseTimeList(settings.dailyTodayTimes);
    for (const t of todayTimes) {
      const targetMin = hhmmToMinutes(t);
      if (nowMin >= targetMin && nowMin <= targetMin + DIGEST_CATCHUP_WINDOW_MIN) {
        const key = `digestSent_today_${t}`;
        if (getRawSettingValue(userId, key) !== local.dateStr) {
          try {
            const sent = await sendDigestNow(userId, 'today');
            if (sent) {
              setRawSettingValue(userId, key, local.dateStr);
            }
          } catch (err) {
            console.error(`[Digest:${userId}] today(${t}) failed:`, err);
          }
        }
      }
    }

    const tomorrowTimes = parseTimeList(settings.dailyTomorrowTimes);
    for (const t of tomorrowTimes) {
      const targetMin = hhmmToMinutes(t);
      if (nowMin >= targetMin && nowMin <= targetMin + DIGEST_CATCHUP_WINDOW_MIN) {
        const key = `digestSent_tomorrow_${t}`;
        if (getRawSettingValue(userId, key) !== local.dateStr) {
          try {
            const sent = await sendDigestNow(userId, 'tomorrow');
            if (sent) {
              setRawSettingValue(userId, key, local.dateStr);
            }
          } catch (err) {
            console.error(`[Digest:${userId}] tomorrow(${t}) failed:`, err);
          }
        }
      }
    }
  }
}

async function checkReminders(): Promise<void> {
  const now = Date.now();
  const events = getPendingReminderEvents();
  if (events.length === 0) return;

  for (const event of events) {
    if (event.reminderMinutes === null) continue;
    const startMs = new Date(event.startTime).getTime();
    if (Number.isNaN(startMs)) continue;

    const triggerMs = startMs - event.reminderMinutes * 60 * 1000;

    if (startMs < now - 30 * 60 * 1000) {
      markReminderSent(event.id);
      continue;
    }

    if (now >= triggerMs) {
      const settings = getSettings(event.userId);
      const tz = settings.timezone || 'Asia/Taipei';
      const session = whatsappPool.getSession(event.userId);
      const waStatus = session.getStatus();

      const minutesLeft = Math.max(0, Math.round((startMs - now) / 60000));
      const whenText = minutesLeft === 0 ? '即將開始' : `將在 ${minutesLeft} 分鐘後開始`;
      const lines = [
        `⏰ 行程提醒：${event.title}（${whenText}）`,
        `🕒 時間：${formatDateTimeInTz(event.startTime, tz)}`,
      ];
      if (event.location) lines.push(`📍 地點：${event.location}`);
      if (event.description) lines.push(`📝 備註：${event.description}`);

      const reminderText = lines.join('\n');

      let waSent = false;
      if (waStatus.state === 'connected') {
        try {
          waSent = await session.sendToSelf(reminderText);
          if (waSent) {
            const log = logMessage(event.userId, {
              channel: 'reminder',
              senderJid: waStatus.selfJid || 'self',
              direction: 'out',
              text: reminderText,
            });
            whatsappPool.emit('message', event.userId, log);
          }
        } catch (err) {
          console.error(`[Scheduler:${event.userId}] Failed to send WhatsApp reminder:`, err);
        }
      }

      let pushSent = false;
      if (hasPushSubscriptions(event.userId)) {
        try {
          const res = await sendWebPushToUser(event.userId, {
            title: `⏰ ${event.title}`,
            body: reminderText,
            url: '/board',
            tag: `event-${event.id}`,
          });
          pushSent = res.sent > 0;
        } catch (err) {
          console.error(`[Scheduler:${event.userId}] Failed to send Web Push reminder:`, err);
        }
      }

      if (waSent || pushSent) {
        markReminderSent(event.id);
        whatsappPool.emit('events_updated', event.userId);
      }
    }
  }
}

async function syncAllICloudUsers(): Promise<void> {
  const userIds = listUsersWithICloudEnabled();
  for (const userId of userIds) {
    try {
      const summary = await syncUserICloud(userId);
      if (summary.pulled + summary.updated + summary.deleted > 0) {
        whatsappPool.emit('events_updated', userId);
      }
    } catch (err) {
      console.error(`[Scheduler:iCloud:${userId}] sync error:`, err);
    }
  }

  const googleUsers = listUsersWithGoogleIcs();
  for (const userId of googleUsers) {
    try {
      const summary = await syncUserGoogleIcs(userId);
      if (summary.pulled + summary.updated + summary.deleted > 0) {
        whatsappPool.emit('events_updated', userId);
      }
    } catch (err) {
      console.error(`[Scheduler:GoogleICS:${userId}] sync error:`, err);
    }
  }
}

export function startReminderScheduler(): void {
  if (!timer) {
    timer = setInterval(() => {
      checkReminders().catch((err) => console.error('[Scheduler] Error:', err));
      checkDailyDigests().catch((err) => console.error('[Digest] Error:', err));
    }, 30_000);
    setTimeout(() => {
      checkReminders().catch((err) => console.error('[Scheduler] Error:', err));
      checkDailyDigests().catch((err) => console.error('[Digest] Error:', err));
    }, 5_000);
  }
  if (!icloudTimer) {
    icloudTimer = setInterval(() => {
      syncAllICloudUsers().catch((err) => console.error('[Scheduler:iCloud] Error:', err));
    }, 3 * 60 * 1000);
    setTimeout(() => {
      syncAllICloudUsers().catch((err) => console.error('[Scheduler:iCloud] Error:', err));
    }, 15_000);
  }
}

export function stopReminderScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (icloudTimer) {
    clearInterval(icloudTimer);
    icloudTimer = null;
  }
}
