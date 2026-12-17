import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CalendarEvent, TodoItem } from '../types';

interface BoardData {
  displayName: string;
  events: CalendarEvent[];
  todos: TodoItem[];
  canSync: boolean;
  whatsappState?: 'disconnected' | 'connecting' | 'qr' | 'connected';
  whatsappError?: string | null;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function toDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDayHeading(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const key = toDayKey(d);
  const base = d.toLocaleDateString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  });
  if (key === toDayKey(today)) return `今天 · ${base}`;
  if (key === toDayKey(tomorrow)) return `明天 · ${base}`;
  return base;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('zh-TW', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function getEventDayKeys(ev: CalendarEvent): string[] {
  const s = new Date(ev.startTime);
  const e = new Date(ev.endTime);
  if (Number.isNaN(s.getTime())) return [];
  const startDay = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  let effectiveEnd = Number.isNaN(e.getTime()) || e.getTime() < s.getTime() ? s : e;
  if (
    effectiveEnd.getTime() > s.getTime() &&
    effectiveEnd.getHours() === 0 &&
    effectiveEnd.getMinutes() === 0 &&
    effectiveEnd.getSeconds() === 0 &&
    effectiveEnd.getMilliseconds() === 0
  ) {
    effectiveEnd = new Date(effectiveEnd.getTime() - 1);
  }
  const endDay = new Date(
    effectiveEnd.getFullYear(),
    effectiveEnd.getMonth(),
    effectiveEnd.getDate()
  );
  const keys: string[] = [];
  const cur = new Date(startDay);
  for (let i = 0; i < 62 && cur.getTime() <= endDay.getTime(); i++) {
    keys.push(toDayKey(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return keys;
}

function formatDayKeyHeading(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  return formatDayHeading(new Date(y, m - 1, d, 12, 0, 0).toISOString());
}

function formatEventTimeLabel(ev: CalendarEvent): string {
  const keys = getEventDayKeys(ev);
  const isMultiDay = keys.length > 1;
  if (ev.allDay) {
    if (!isMultiDay) return '全天';
    return `${keys[0].slice(5).replace('-', '/')} – ${keys[keys.length - 1].slice(5).replace('-', '/')}（跨日全天）`;
  }
  if (!isMultiDay) {
    return `${formatTime(ev.startTime)} – ${formatTime(ev.endTime)}`;
  }
  const s = new Date(ev.startTime);
  const e = new Date(ev.endTime);
  const sMd = `${String(s.getMonth() + 1).padStart(2, '0')}/${String(s.getDate()).padStart(2, '0')}`;
  const eMd = `${String(e.getMonth() + 1).padStart(2, '0')}/${String(e.getDate()).padStart(2, '0')}`;
  return `${sMd} ${formatTime(ev.startTime)} – ${eMd} ${formatTime(ev.endTime)}`;
}

function getTodoDueBadge(
  dueDate: string | null | undefined,
  todayKey: string
): { label: string; bg: string; color: string } | null {
  if (!dueDate || !dueDate.trim()) return null;
  const raw = dueDate.trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}:\d{2}))?/);
  if (!m) {
    return { label: `限期 ${raw}`, bg: '#f1f5f9', color: '#475569' };
  }
  const dayKey = `${m[1]}-${m[2]}-${m[3]}`;
  const md = `${m[2]}/${m[3]}`;
  const timePart = m[4] ? ` ${m[4]}` : '';
  if (dayKey < todayKey) {
    return { label: `⚠️ 逾期 ${md}${timePart}`, bg: '#fee2e2', color: '#b91c1c' };
  }
  if (dayKey === todayKey) {
    return { label: `⏰ 今天到期${timePart}`, bg: '#fef3c7', color: '#b45309' };
  }
  return { label: `限期 ${md}${timePart}`, bg: '#e0f2fe', color: '#0369a1' };
}

export function BoardView() {
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'events' | 'todos'>('events');
  const [syncing, setSyncing] = useState(false);

  const today = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => toDayKey(today), [today]);
  const [monthCursor, setMonthCursor] = useState<Date>(
    () => new Date(today.getFullYear(), today.getMonth(), 1)
  );
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);

  const loadBoard = useCallback(async () => {
    try {
      const res = await fetch('/api/board/data', { credentials: 'include' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json as BoardData);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法載入看板');
    }
  }, []);

  useEffect(() => {
    loadBoard();
    const interval = setInterval(loadBoard, 60_000);
    return () => clearInterval(interval);
  }, [loadBoard]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    if (!data) return map;
    for (const ev of data.events) {
      for (const key of getEventDayKeys(ev)) {
        const list = map.get(key) ?? [];
        list.push(ev);
        map.set(key, list);
      }
    }
    return map;
  }, [data]);

  const monthCells = useMemo(() => {
    const year = monthCursor.getFullYear();
    const month = monthCursor.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    return Array.from({ length: totalCells }, (_, i) => {
      const d = new Date(year, month, 1 - startOffset + i);
      return {
        date: d,
        key: toDayKey(d),
        inMonth: d.getMonth() === month,
      };
    });
  }, [monthCursor]);

  const displayedGroups = useMemo(() => {
    if (!data) return [];
    if (selectedDayKey) {
      const items = eventsByDay.get(selectedDayKey) ?? [];
      if (items.length === 0) return [];
      return [{ heading: formatDayKeyHeading(selectedDayKey), items }];
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const upcoming = data.events.filter(
      (e) => new Date(e.endTime).getTime() >= startOfToday.getTime()
    );
    const map = new Map<string, { heading: string; items: CalendarEvent[] }>();
    for (const ev of upcoming) {
      for (const key of getEventDayKeys(ev)) {
        if (key < todayKey) continue;
        let g = map.get(key);
        if (!g) {
          g = { heading: formatDayKeyHeading(key), items: [] };
          map.set(key, g);
        }
        if (!g.items.some((x) => x.id === ev.id)) {
          g.items.push(ev);
        }
      }
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, g]) => g);
  }, [data, selectedDayKey, eventsByDay, todayKey]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      await fetch('/api/board/sync', { method: 'POST', credentials: 'include' });
      await loadBoard();
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleTodo = async (todo: TodoItem) => {
    const nextCompleted = !todo.completed;
    setData((prev) =>
      prev
        ? {
            ...prev,
            todos: prev.todos.map((item) =>
              item.id === todo.id ? { ...item, completed: nextCompleted } : item
            ),
          }
        : prev
    );
    try {
      const resp = await fetch(`/api/board/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: nextCompleted }),
      });
      if (!resp.ok) {
        await loadBoard();
      }
    } catch {
      await loadBoard();
    }
  };

  if (error) {
    return (
      <div className="auth-shell">
        <div className="card auth-card" style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: '#b91c1c' }}>無法開啟看板</div>
          <div style={{ fontSize: 13.5, color: '#64748b' }}>{error}</div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="auth-shell">
        <div style={{ color: '#64748b', fontSize: 14 }}>載入行事曆與待辦中...</div>
      </div>
    );
  }

  const openTodos = data.todos.filter((t) => !t.completed);
  const completedTodos = data.todos.filter((t) => t.completed);
  const upcomingCount = data.events.filter((e) => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    return new Date(e.endTime).getTime() >= startOfToday.getTime();
  }).length;

  return (
    <div className="board-shell">
      <header className="board-topbar">
        <div className="board-brand">
          <div className="brand-icon" style={{ width: 32, height: 32, flexShrink: 0 }}>
            <CalendarDays size={18} />
          </div>
          <span className="board-brand-title">{data.displayName} 的行程與待辦</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            className="btn btn-sm"
            onClick={handleSync}
            disabled={syncing}
          >
            <RefreshCw size={14} className={syncing ? 'spin' : ''} />
            {syncing ? '同步中' : '同步'}
          </button>
          <a
            href="/"
            className="btn btn-sm"
            style={{ textDecoration: 'none' }}
            title="回到設定頁"
            aria-label="回到設定頁"
          >
            <Settings size={14} />
            設定
          </a>
        </div>
      </header>

      <main className="board-container">
        {data.whatsappState && data.whatsappState !== 'connected' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 12px',
              marginBottom: 12,
              borderRadius: 12,
              background: '#fef3c7',
              border: '1px solid #f59e0b',
              color: '#92400e',
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>
                {data.whatsappError ||
                  (data.whatsappState === 'qr'
                    ? 'WhatsApp 等待掃描 QR Code 連線'
                    : data.whatsappState === 'connecting'
                      ? 'WhatsApp 正在重新連線中...'
                      : 'WhatsApp 目前未連線，提醒與對話暫停')}
              </span>
            </div>
            <a
              href="/"
              className="btn btn-sm"
              style={{ flexShrink: 0, textDecoration: 'none', background: '#fff', color: '#92400e' }}
            >
              前往重連
            </a>
          </div>
        )}

        <div className="board-tabs">
          <button
            type="button"
            className={`board-tab ${tab === 'events' ? 'active' : ''}`}
            onClick={() => setTab('events')}
          >
            📅 日曆行程（{upcomingCount}）
          </button>
          <button
            type="button"
            className={`board-tab ${tab === 'todos' ? 'active' : ''}`}
            onClick={() => setTab('todos')}
          >
            📝 待辦事項（{openTodos.length}）
          </button>
        </div>

        {tab === 'events' && (
          <div className="board-stack">
            {/* Compact Mobile Month Calendar */}
            <div className="card board-cal-card">
              <div className="board-cal-header">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setMonthCursor(
                      new Date(monthCursor.getFullYear(), monthCursor.getMonth() - 1, 1)
                    )
                  }
                  aria-label="上個月"
                >
                  <ChevronLeft size={16} />
                </button>
                <div className="board-cal-month">
                  {monthCursor.getFullYear()} 年 {monthCursor.getMonth() + 1} 月
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setMonthCursor(new Date(today.getFullYear(), today.getMonth(), 1));
                      setSelectedDayKey(null);
                    }}
                  >
                    今天
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setMonthCursor(
                        new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 1)
                      )
                    }
                    aria-label="下個月"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>

              <div className="board-cal-weekdays">
                {WEEKDAYS.map((w) => (
                  <div key={w} className="board-cal-weekday">
                    {w}
                  </div>
                ))}
              </div>

              <div className="board-cal-grid">
                {monthCells.map((cell) => {
                  const dayEvents = eventsByDay.get(cell.key) ?? [];
                  const isToday = cell.key === todayKey;
                  const isSelected = cell.key === selectedDayKey;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      className={`board-cal-cell ${cell.inMonth ? '' : 'muted'} ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}`}
                      onClick={() =>
                        setSelectedDayKey((prev) => (prev === cell.key ? null : cell.key))
                      }
                    >
                      <span className="board-cal-num">{cell.date.getDate()}</span>
                      <span className="board-cal-dots">
                        {dayEvents.slice(0, 3).map((ev) => (
                          <span
                            key={ev.id}
                            className="board-cal-dot"
                            style={{ backgroundColor: ev.color || '#2563eb' }}
                          />
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedDayKey && (
                <div className="board-cal-filterbar">
                  <span>已篩選：{selectedDayKey}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ fontSize: 12, padding: '3px 8px' }}
                    onClick={() => setSelectedDayKey(null)}
                  >
                    顯示全部近期行程
                  </button>
                </div>
              )}
            </div>

            {/* Read-only Event List */}
            {displayedGroups.length === 0 ? (
              <div className="card empty-state">
                {selectedDayKey ? `${selectedDayKey} 沒有安排行程` : '目前沒有即將到來的行程 ✨'}
              </div>
            ) : (
              displayedGroups.map((group) => (
                <div key={group.heading} className="card board-group-card">
                  <div className="board-group-header">{group.heading}</div>
                  <div className="board-group-body">
                    {group.items.map((ev) => (
                      <div key={ev.id} className="board-event-row">
                        <div
                          className="board-event-bar"
                          style={{ backgroundColor: ev.color || '#2563eb' }}
                        />
                        <div className="board-event-content">
                          <div className="board-event-title">
                            <span>{ev.title}</span>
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
                          <div className="board-event-meta">
                            <span>
                              <Clock size={13} /> {formatEventTimeLabel(ev)}
                            </span>
                            {ev.location && (
                              <span>
                                <MapPin size={13} /> {ev.location}
                              </span>
                            )}
                          </div>
                          {ev.description && (
                            <div className="board-event-desc">{ev.description}</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'todos' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="card board-group-card">
              <div className="board-group-header">
                未完成待辦事項（共 {openTodos.length} 項）
              </div>
              <div className="board-group-body">
                {openTodos.length === 0 ? (
                  <div className="empty-state">目前沒有未完成的待辦事項 ✨</div>
                ) : (
                  openTodos.map((t) => {
                    const dueBadge = getTodoDueBadge(t.dueDate, todayKey);
                    return (
                      <label
                        key={t.id}
                        className="board-todo-row"
                        style={{ cursor: 'pointer', alignItems: 'flex-start' }}
                      >
                        <input
                          type="checkbox"
                          checked={false}
                          onChange={() => handleToggleTodo(t)}
                          style={{
                            width: 18,
                            height: 18,
                            marginTop: 2,
                            accentColor: '#16a34a',
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        />
                        <div className="board-event-content">
                          <div className="board-event-title">
                            <span>
                              {t.priority === 'high' ? '🔴 ' : ''}
                              {t.title}
                            </span>
                            {dueBadge && (
                              <span
                                className="badge"
                                style={{ background: dueBadge.bg, color: dueBadge.color }}
                              >
                                {dueBadge.label}
                              </span>
                            )}
                          </div>
                          {t.notes && <div className="board-event-desc">{t.notes}</div>}
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            {completedTodos.length > 0 && (
              <div className="card board-group-card">
                <div className="board-group-header">
                  已完成待辦事項（共 {completedTodos.length} 項）
                </div>
                <div className="board-group-body">
                  {completedTodos.map((t) => (
                    <label
                      key={t.id}
                      className="board-todo-row"
                      style={{ cursor: 'pointer', alignItems: 'flex-start', opacity: 0.65 }}
                    >
                      <input
                        type="checkbox"
                        checked={true}
                        onChange={() => handleToggleTodo(t)}
                        style={{
                          width: 18,
                          height: 18,
                          marginTop: 2,
                          accentColor: '#16a34a',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      />
                      <div className="board-event-content">
                        <div
                          className="board-event-title"
                          style={{ textDecoration: 'line-through', color: '#64748b' }}
                        >
                          <span>{t.title}</span>
                        </div>
                        {t.notes && <div className="board-event-desc">{t.notes}</div>}
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
