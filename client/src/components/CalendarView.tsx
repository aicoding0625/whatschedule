import { ChevronLeft, ChevronRight, Clock, MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { CalendarEvent } from '../types';

type ViewMode = 'month' | 'week' | 'agenda';

interface Props {
  events: CalendarEvent[];
  onSelectDate: (date: Date) => void;
  onSelectEvent: (event: CalendarEvent) => void;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatFullDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
}

export function CalendarView({ events, onSelectDate, onSelectEvent }: Props) {
  const [view, setView] = useState<ViewMode>('month');
  const [cursor, setCursor] = useState<Date>(() => new Date());
  const today = useMemo(() => new Date(), []);

  const eventsByDayKey = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const d = new Date(ev.startTime);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const list = map.get(key) ?? [];
      list.push(ev);
      map.set(key, list);
    }
    return map;
  }, [events]);

  const getEventsForDay = (d: Date) =>
    eventsByDayKey.get(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`) ?? [];

  const monthDays = useMemo(() => {
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const first = new Date(year, month, 1);
    const startOffset = first.getDay();
    const startDate = new Date(year, month, 1 - startOffset);
    const days: Date[] = [];
    for (let i = 0; i < 42; i++) {
      days.push(new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i));
    }
    return days;
  }, [cursor]);

  const weekDays = useMemo(() => {
    const start = new Date(cursor);
    start.setDate(cursor.getDate() - cursor.getDay());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [cursor]);

  const navigate = (delta: number) => {
    const next = new Date(cursor);
    if (view === 'month') {
      next.setMonth(next.getMonth() + delta);
    } else if (view === 'week') {
      next.setDate(next.getDate() + delta * 7);
    } else {
      next.setMonth(next.getMonth() + delta);
    }
    setCursor(next);
  };

  const headerTitle =
    view === 'week'
      ? `${weekDays[0].getMonth() + 1}/${weekDays[0].getDate()} – ${weekDays[6].getMonth() + 1}/${weekDays[6].getDate()}`
      : `${cursor.getFullYear()} 年 ${cursor.getMonth() + 1} 月`;

  const upcomingEvents = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    return events.filter((e) => new Date(e.endTime).getTime() >= startOfToday.getTime());
  }, [events]);

  return (
    <div className="card calendar-card">
      <div className="calendar-header">
        <div className="calendar-nav">
          <button className="btn btn-sm" onClick={() => setCursor(new Date())}>
            今天
          </button>
          <button className="btn btn-sm" onClick={() => navigate(-1)} aria-label="上一個區間">
            <ChevronLeft size={16} />
          </button>
          <div className="calendar-title">{headerTitle}</div>
          <button className="btn btn-sm" onClick={() => navigate(1)} aria-label="下一個區間">
            <ChevronRight size={16} />
          </button>
        </div>

        <div className="view-tabs">
          <button
            className={`view-tab ${view === 'month' ? 'active' : ''}`}
            onClick={() => setView('month')}
          >
            月檢視
          </button>
          <button
            className={`view-tab ${view === 'week' ? 'active' : ''}`}
            onClick={() => setView('week')}
          >
            週檢視
          </button>
          <button
            className={`view-tab ${view === 'agenda' ? 'active' : ''}`}
            onClick={() => setView('agenda')}
          >
            行程清單
          </button>
        </div>
      </div>

      {view === 'month' && (
        <>
          <div className="weekday-row">
            {WEEKDAYS.map((w) => (
              <div key={w} className="weekday-cell">
                週{w}
              </div>
            ))}
          </div>
          <div className="month-grid">
            {monthDays.map((day) => {
              const isOther = day.getMonth() !== cursor.getMonth();
              const isToday = isSameDay(day, today);
              const dayEvents = getEventsForDay(day);
              return (
                <div
                  key={day.toISOString()}
                  className={`day-cell ${isOther ? 'other-month' : ''} ${isToday ? 'today' : ''}`}
                  onClick={() => onSelectDate(day)}
                >
                  <div className="day-number">{day.getDate()}</div>
                  {dayEvents.slice(0, 3).map((ev) => (
                    <div
                      key={ev.id}
                      className="event-pill"
                      style={{ backgroundColor: ev.color || '#2563eb' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectEvent(ev);
                      }}
                      title={`${formatTime(ev.startTime)} ${ev.title}`}
                    >
                      {ev.allDay ? '' : `${formatTime(ev.startTime)} `}
                      {ev.title}
                    </div>
                  ))}
                  {dayEvents.length > 3 && (
                    <div style={{ fontSize: 11, color: '#64748b', paddingLeft: 4 }}>
                      +{dayEvents.length - 3} 項行程
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {view === 'week' && (
        <div className="week-grid">
          {weekDays.map((day) => {
            const isToday = isSameDay(day, today);
            const dayEvents = getEventsForDay(day);
            return (
              <div
                key={day.toISOString()}
                className={`week-col ${isToday ? 'today' : ''}`}
                onClick={() => onSelectDate(day)}
              >
                <div className="week-col-header">
                  <div style={{ fontSize: 12, color: '#64748b' }}>週{WEEKDAYS[day.getDay()]}</div>
                  <div style={{ fontSize: 16, fontWeight: 700 }}>{day.getDate()}</div>
                </div>
                {dayEvents.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#94a3b8', textAlign: 'center', marginTop: 12 }}>
                    無行程
                  </div>
                ) : (
                  dayEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="week-event-card"
                      style={{ backgroundColor: ev.color || '#2563eb' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectEvent(ev);
                      }}
                    >
                      <div style={{ fontWeight: 700 }}>{ev.title}</div>
                      <div style={{ opacity: 0.9, marginTop: 2 }}>
                        {formatTime(ev.startTime)} – {formatTime(ev.endTime)}
                      </div>
                      {ev.location && (
                        <div style={{ opacity: 0.85, marginTop: 2 }}>📍 {ev.location}</div>
                      )}
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}

      {view === 'agenda' && (
        <div className="agenda-list">
          {upcomingEvents.length === 0 ? (
            <div className="empty-state">
              目前沒有即將到來的行程。試著點擊「新增行程」或在右側傳訊給助理安排行程！
            </div>
          ) : (
            upcomingEvents.map((ev) => (
              <div key={ev.id} className="agenda-item" onClick={() => onSelectEvent(ev)}>
                <div className="agenda-color" style={{ backgroundColor: ev.color || '#2563eb' }} />
                <div className="agenda-info">
                  <div className="agenda-title">
                    {ev.title}{' '}
                    {ev.source === 'whatsapp' && <span className="badge whatsapp">WhatsApp</span>}
                    {ev.source === 'icloud' && (
                      <span className="badge" style={{ background: '#e0f2fe', color: '#0369a1' }}>
                        iCloud
                      </span>
                    )}
                    {ev.source === 'google' && (
                      <span className="badge" style={{ background: '#dcfce7', color: '#15803d' }}>
                        Google
                      </span>
                    )}
                  </div>
                  <div className="agenda-meta">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Clock size={13} />
                      {formatFullDate(ev.startTime)} {formatTime(ev.startTime)} –{' '}
                      {formatTime(ev.endTime)}
                    </span>
                    {ev.location && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <MapPin size={13} />
                        {ev.location}
                      </span>
                    )}
                    {ev.reminderMinutes !== null && (
                      <span>🔔 提前 {ev.reminderMinutes} 分鐘</span>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
