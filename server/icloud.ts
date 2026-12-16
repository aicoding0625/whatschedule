import { createDAVClient, type DAVCalendar } from 'tsdav';
import {
  createEvent,
  deleteEvent,
  findEventByICloudUid,
  getSettings,
  listEvents,
  setEventICloudMeta,
  updateEvent,
} from './db.js';
import type { CalendarEvent } from './types.js';

export interface ICloudCalendarInfo {
  url: string;
  displayName: string;
  color: string;
}

export interface ICloudSyncSummary {
  pulled: number;
  updated: number;
  deleted: number;
  pushed: number;
}

const ICLOUD_SERVER_URL = 'https://caldav.icloud.com';

async function createICloudClient(appleId: string, appPassword: string) {
  return createDAVClient({
    serverUrl: ICLOUD_SERVER_URL,
    credentials: {
      username: appleId.trim(),
      password: appPassword.trim(),
    },
    authMethod: 'Basic',
    defaultAccountType: 'caldav',
  });
}

export async function listICloudCalendars(
  appleId: string,
  appPassword: string
): Promise<ICloudCalendarInfo[]> {
  const client = await createICloudClient(appleId, appPassword);
  const calendars = await client.fetchCalendars();
  return calendars
    .filter((c) => {
      const comps = c.components ?? [];
      if (comps.length > 0 && !comps.includes('VEVENT')) return false;
      if (c.url.includes('/inbox') || c.url.includes('/outbox') || c.url.includes('/notification')) {
        return false;
      }
      return true;
    })
    .map((c) => ({
      url: c.url,
      displayName: typeof c.displayName === 'string' && c.displayName.trim() ? c.displayName : 'iCloud 日曆',
      color: c.calendarColor || '#2563eb',
    }));
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function unescapeIcsText(text: string): string {
  return text
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function formatUtcIcsDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function buildVEventIcs(event: CalendarEvent, uid: string): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//WhatSchedule//WhatsApp Calendar//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatUtcIcsDate(new Date().toISOString())}`,
    `DTSTART:${formatUtcIcsDate(event.startTime)}`,
    `DTEND:${formatUtcIcsDate(event.endTime)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
  ];

  if (event.location) {
    lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  }
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  }
  if (event.reminderMinutes !== null && event.reminderMinutes >= 0) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcsText(event.title)}`,
      `TRIGGER:-PT${event.reminderMinutes}M`,
      'END:VALARM'
    );
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

interface ParsedVEvent {
  uid: string;
  title: string;
  description: string;
  location: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
}

function parseIcsDateValue(rawVal: string, tzid?: string): { iso: string; allDay: boolean } | null {
  const val = rawVal.trim();

  // All-day date: YYYYMMDD
  const dateOnly = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return { iso: new Date(`${y}-${m}-${d}T00:00:00+08:00`).toISOString(), allDay: true };
  }

  // Date-time: YYYYMMDDTHHMMSS(Z)?
  const dt = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!dt) return null;
  const [, y, m, d, hh, mm, ss, z] = dt;

  if (z === 'Z') {
    return { iso: new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`).toISOString(), allDay: false };
  }

  // Convert local wall time in tzid (or Asia/Taipei default) to UTC ISO
  const tz = tzid || 'Asia/Taipei';
  try {
    const guessUtc = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    }).formatToParts(guessUtc);
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+08:00';
    const offset = tzName === 'GMT' ? '+00:00' : tzName.replace('GMT', '');
    const parsed = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}${offset}`);
    if (!Number.isNaN(parsed.getTime())) {
      return { iso: parsed.toISOString(), allDay: false };
    }
  } catch {
    // Fallback to +08:00
  }
  return { iso: new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`).toISOString(), allDay: false };
}

function parseSingleVEventBody(rawBody: string, defaultTz: string): ParsedVEvent | null {
  // Strip VALARM blocks so VALARM DESCRIPTION doesn't overwrite VEVENT DESCRIPTION
  const body = rawBody.replace(/BEGIN:VALARM[\s\S]*?END:VALARM/g, '');
  const lines = body.split(/\r?\n/).filter(Boolean);

  let uid = '';
  let title = '';
  let description = '';
  let location = '';
  let startParsed: { iso: string; allDay: boolean } | null = null;
  let endParsed: { iso: string; allDay: boolean } | null = null;

  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const left = line.slice(0, colonIdx);
    const val = line.slice(colonIdx + 1);
    const [propNameRaw, ...params] = left.split(';');
    const propName = propNameRaw.toUpperCase();

    const tzParam = params.find((p) => p.toUpperCase().startsWith('TZID='));
    const tzid = tzParam ? tzParam.slice(5).replace(/^"|"$/g, '') : defaultTz;

    if (propName === 'UID') uid = val.trim();
    else if (propName === 'SUMMARY') title = unescapeIcsText(val.trim());
    else if (propName === 'DESCRIPTION') description = unescapeIcsText(val.trim());
    else if (propName === 'LOCATION') location = unescapeIcsText(val.trim());
    else if (propName === 'DTSTART') startParsed = parseIcsDateValue(val, tzid);
    else if (propName === 'DTEND') endParsed = parseIcsDateValue(val, tzid);
  }

  if (!uid || !startParsed) return null;
  const endIso =
    endParsed?.iso ??
    new Date(new Date(startParsed.iso).getTime() + 60 * 60 * 1000).toISOString();

  return {
    uid,
    title: title || '（無標題行程）',
    description,
    location,
    startTime: startParsed.iso,
    endTime: endIso,
    allDay: startParsed.allDay,
  };
}

function parseVEventFromIcs(icsData: string, defaultTz: string): ParsedVEvent | null {
  const unfolded = icsData.replace(/\r?\n[ \t]/g, '');
  const veventMatch = unfolded.match(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/);
  if (!veventMatch) return null;
  return parseSingleVEventBody(veventMatch[1], defaultTz);
}

export function parseAllVEventsFromIcs(icsData: string, defaultTz: string): ParsedVEvent[] {
  const unfolded = icsData.replace(/\r?\n[ \t]/g, '');
  const results: ParsedVEvent[] = [];
  const regex = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(unfolded)) !== null) {
    const parsed = parseSingleVEventBody(match[1], defaultTz);
    if (parsed) results.push(parsed);
  }
  return results;
}

export async function pushEventToICloud(userId: string, event: CalendarEvent): Promise<boolean> {
  const settings = getSettings(userId);
  if (
    !settings.icloudEnabled ||
    !settings.icloudAppleId ||
    !settings.icloudAppPassword ||
    !settings.icloudCalendarUrl
  ) {
    return false;
  }

  try {
    const client = await createICloudClient(settings.icloudAppleId, settings.icloudAppPassword);
    const uid = event.icloudUid || `${event.id}@whatschedule`;
    const iCalString = buildVEventIcs(event, uid);
    const calendar: DAVCalendar = { url: settings.icloudCalendarUrl };

    if (event.icloudUrl) {
      const resp = await client.updateCalendarObject({
        calendarObject: {
          url: event.icloudUrl,
          data: iCalString,
          etag: event.icloudEtag || undefined,
        },
      });
      const newEtag = resp.headers?.get('etag') || event.icloudEtag;
      setEventICloudMeta(userId, event.id, {
        icloudUid: uid,
        icloudUrl: event.icloudUrl,
        icloudEtag: newEtag,
      });
    } else {
      const filename = `${uid.replace(/[^a-zA-Z0-9._@-]/g, '_')}.ics`;
      const resp = await client.createCalendarObject({
        calendar,
        filename,
        iCalString,
      });
      const base = settings.icloudCalendarUrl.replace(/\/+$/, '');
      const objectUrl = `${base}/${filename}`;
      const newEtag = resp.headers?.get('etag') || null;
      setEventICloudMeta(userId, event.id, {
        icloudUid: uid,
        icloudUrl: objectUrl,
        icloudEtag: newEtag,
      });
    }
    return true;
  } catch (err) {
    console.error(`[iCloud:${userId}] pushEventToICloud error:`, err);
    return false;
  }
}

export async function deleteEventFromICloud(userId: string, event: CalendarEvent): Promise<boolean> {
  const settings = getSettings(userId);
  if (
    !settings.icloudEnabled ||
    !settings.icloudAppleId ||
    !settings.icloudAppPassword ||
    !event.icloudUrl
  ) {
    return false;
  }

  try {
    const client = await createICloudClient(settings.icloudAppleId, settings.icloudAppPassword);
    await client.deleteCalendarObject({
      calendarObject: {
        url: event.icloudUrl,
        etag: event.icloudEtag || undefined,
      },
    });
    return true;
  } catch (err) {
    console.error(`[iCloud:${userId}] deleteEventFromICloud error:`, err);
    return false;
  }
}

export async function syncUserICloud(userId: string): Promise<ICloudSyncSummary> {
  const settings = getSettings(userId);
  if (
    !settings.icloudEnabled ||
    !settings.icloudAppleId ||
    !settings.icloudAppPassword ||
    !settings.icloudCalendarUrl
  ) {
    throw new Error('尚未完成 Apple iCloud 帳號與日曆設定');
  }

  const client = await createICloudClient(settings.icloudAppleId, settings.icloudAppPassword);
  const now = Date.now();
  const rangeStart = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
  const rangeEnd = new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString();

  const objects = await client.fetchCalendarObjects({
    calendar: { url: settings.icloudCalendarUrl },
    timeRange: { start: rangeStart, end: rangeEnd },
  });

  const remoteUids = new Set<string>();
  let pulled = 0;
  let updated = 0;
  let deleted = 0;
  let pushed = 0;

  for (const obj of objects) {
    if (!obj.data || typeof obj.data !== 'string') continue;
    const parsed = parseVEventFromIcs(obj.data, settings.timezone || 'Asia/Taipei');
    if (!parsed) continue;

    remoteUids.add(parsed.uid);
    const existing = findEventByICloudUid(userId, parsed.uid);

    if (!existing) {
      createEvent(userId, {
        title: parsed.title,
        description: parsed.description,
        location: parsed.location,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
        allDay: parsed.allDay,
        color: '#0ea5e9',
        reminderMinutes: settings.defaultReminderMinutes,
        source: 'icloud',
        icloudUid: parsed.uid,
        icloudUrl: obj.url,
        icloudEtag: obj.etag || null,
      });
      pulled++;
    } else if (
      existing.icloudEtag !== (obj.etag || null) ||
      existing.title !== parsed.title ||
      existing.startTime !== parsed.startTime ||
      existing.endTime !== parsed.endTime ||
      existing.location !== parsed.location ||
      existing.description !== parsed.description
    ) {
      updateEvent(userId, existing.id, {
        title: parsed.title,
        description: parsed.description,
        location: parsed.location,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
        allDay: parsed.allDay,
      });
      setEventICloudMeta(userId, existing.id, {
        icloudUid: parsed.uid,
        icloudUrl: obj.url,
        icloudEtag: obj.etag || null,
      });
      updated++;
    }
  }

  // Delete local iCloud events in the synced window that were removed from iCloud
  const localEvents = listEvents(userId, rangeStart, rangeEnd);
  for (const ev of localEvents) {
    if (ev.source === 'google') continue;
    if (ev.icloudUid && !remoteUids.has(ev.icloudUid)) {
      deleteEvent(userId, ev.id);
      deleted++;
    } else if (!ev.icloudUid) {
      // Push local-only events up to iCloud
      const ok = await pushEventToICloud(userId, ev);
      if (ok) pushed++;
    }
  }

  console.log(
    `[iCloud:${userId}] sync done: pulled=${pulled}, updated=${updated}, deleted=${deleted}, pushed=${pushed}`
  );
  return { pulled, updated, deleted, pushed };
}

export async function syncUserGoogleIcs(
  userId: string,
  overrideUrl?: string
): Promise<{ pulled: number; updated: number; deleted: number }> {
  const settings = getSettings(userId);
  const rawUrl = (overrideUrl ?? settings.googleIcsUrl ?? '').trim();
  if (!rawUrl) {
    throw new Error('請先填入 Google 日曆的 iCal 私密網址（.ics）');
  }

  const urls = rawUrl
    .split(/[\n,]+/)
    .map((u) => u.trim())
    .filter((u) => u.startsWith('http://') || u.startsWith('https://') || u.startsWith('webcal://'))
    .map((u) => u.replace(/^webcal:\/\//i, 'https://'));

  if (urls.length === 0) {
    throw new Error('網址格式不正確，請貼上 https://calendar.google.com/.../basic.ics');
  }

  const now = Date.now();
  const minMs = now - 30 * 24 * 60 * 60 * 1000;
  const maxMs = now + 180 * 24 * 60 * 60 * 1000;
  const tz = settings.timezone || 'Asia/Taipei';

  const remoteUids = new Set<string>();
  let pulled = 0;
  let updated = 0;
  let deleted = 0;

  for (const url of urls) {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`無法下載 Google 日曆（HTTP ${resp.status}），請確認私密網址是否完整`);
    }
    const icsText = await resp.text();
    const events = parseAllVEventsFromIcs(icsText, tz);

    for (const ev of events) {
      const startMs = new Date(ev.startTime).getTime();
      const endMs = new Date(ev.endTime).getTime();
      if (Number.isNaN(startMs) || endMs < minMs || startMs > maxMs) continue;

      const scopedUid = `gcal:${ev.uid}`;
      remoteUids.add(scopedUid);
      const existing = findEventByICloudUid(userId, scopedUid);

      if (!existing) {
        createEvent(userId, {
          title: ev.title,
          description: ev.description,
          location: ev.location,
          startTime: ev.startTime,
          endTime: ev.endTime,
          allDay: ev.allDay,
          color: '#10b981',
          reminderMinutes: null,
          source: 'google',
          icloudUid: scopedUid,
        });
        pulled++;
      } else if (
        existing.title !== ev.title ||
        existing.startTime !== ev.startTime ||
        existing.endTime !== ev.endTime ||
        existing.location !== ev.location ||
        existing.description !== ev.description
      ) {
        updateEvent(userId, existing.id, {
          title: ev.title,
          description: ev.description,
          location: ev.location,
          startTime: ev.startTime,
          endTime: ev.endTime,
          allDay: ev.allDay,
        });
        updated++;
      }
    }
  }

  const localGoogleEvents = listEvents(
    userId,
    new Date(minMs).toISOString(),
    new Date(maxMs).toISOString()
  ).filter((e) => e.source === 'google');

  for (const ev of localGoogleEvents) {
    if (ev.icloudUid && !remoteUids.has(ev.icloudUid)) {
      deleteEvent(userId, ev.id);
      deleted++;
    }
  }

  console.log(`[GoogleICS:${userId}] sync done: pulled=${pulled}, updated=${updated}, deleted=${deleted}`);
  return { pulled, updated, deleted };
}
