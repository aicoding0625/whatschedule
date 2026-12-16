import { Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { CalendarEvent } from '../types';

interface Props {
  event: CalendarEvent | null;
  initialDate: Date | null;
  initialTitle?: string;
  initialDescription?: string;
  defaultReminderMinutes: number | null;
  onClose: () => void;
  onSave: (data: Partial<CalendarEvent>, existingId?: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

const COLORS = ['#2563eb', '#10b981', '#ef4444', '#f59e0b', '#8b5cf6', '#06b6d4'];

function toDateTimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function EventModal({
  event,
  initialDate,
  initialTitle,
  initialDescription,
  defaultReminderMinutes,
  onClose,
  onSave,
  onDelete,
}: Props) {
  const baseStart = (() => {
    if (event) return new Date(event.startTime);
    const d = initialDate ? new Date(initialDate) : new Date();
    d.setHours(9, 0, 0, 0);
    return d;
  })();

  const baseEnd = (() => {
    if (event) return new Date(event.endTime);
    return new Date(baseStart.getTime() + 60 * 60 * 1000);
  })();

  const [title, setTitle] = useState(event?.title ?? initialTitle ?? '');
  const [startLocal, setStartLocal] = useState(toDateTimeLocal(baseStart));
  const [endLocal, setEndLocal] = useState(toDateTimeLocal(baseEnd));
  const [location, setLocation] = useState(event?.location ?? '');
  const [description, setDescription] = useState(event?.description ?? initialDescription ?? '');
  const [color, setColor] = useState(event?.color ?? '#2563eb');
  const [reminder, setReminder] = useState<string>(
    event
      ? event.reminderMinutes === null
        ? 'none'
        : String(event.reminderMinutes)
      : defaultReminderMinutes === null
        ? 'none'
        : String(defaultReminderMinutes)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('請輸入行程標題');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(
        {
          title: title.trim(),
          startTime: new Date(startLocal).toISOString(),
          endTime: new Date(endLocal).toISOString(),
          location: location.trim(),
          description: description.trim(),
          color,
          reminderMinutes: reminder === 'none' ? null : Number(reminder),
        },
        event?.id
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!event) return;
    setSaving(true);
    try {
      await onDelete(event.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '刪除失敗');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>{event ? '編輯行程' : '新增行程'}</span>
          <button className="btn btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div>}
            <div className="field">
              <label>標題 *</label>
              <input
                type="text"
                placeholder="例如：與小明開會"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoFocus
              />
            </div>

            <div className="field-row">
              <div className="field">
                <label>開始時間 *</label>
                <input
                  type="datetime-local"
                  value={startLocal}
                  onChange={(e) => setStartLocal(e.target.value)}
                />
              </div>
              <div className="field">
                <label>結束時間 *</label>
                <input
                  type="datetime-local"
                  value={endLocal}
                  onChange={(e) => setEndLocal(e.target.value)}
                />
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label>地點</label>
                <input
                  type="text"
                  placeholder="選填"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
              </div>
              <div className="field">
                <label>WhatsApp 提醒</label>
                <select value={reminder} onChange={(e) => setReminder(e.target.value)}>
                  <option value="none">不提醒</option>
                  <option value="0">準時提醒</option>
                  <option value="5">提前 5 分鐘</option>
                  <option value="10">提前 10 分鐘</option>
                  <option value="15">提前 15 分鐘</option>
                  <option value="30">提前 30 分鐘</option>
                  <option value="60">提前 1 小時</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label>備註</label>
              <textarea
                rows={3}
                placeholder="行程細節..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="field">
              <label>標籤顏色</label>
              <div className="color-row">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`color-swatch ${color === c ? 'selected' : ''}`}
                    style={{ backgroundColor: c }}
                    onClick={() => setColor(c)}
                    aria-label={c}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <div>
              {event && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={handleDelete}
                  disabled={saving}
                >
                  <Trash2 size={14} /> 刪除
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn" onClick={onClose} disabled={saving}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? '儲存中...' : '儲存'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
