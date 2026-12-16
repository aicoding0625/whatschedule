import { CalendarPlus, CheckSquare, Plus, Square, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { TodoItem } from '../types';

interface Props {
  todos: TodoItem[];
  onCreate: (title: string, priority: 'high' | 'normal' | 'low') => Promise<void>;
  onToggle: (todo: TodoItem) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onSchedule: (todo: TodoItem) => void;
}

export function TodoPanel({ todos, onCreate, onToggle, onDelete, onSchedule }: Props) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<'high' | 'normal' | 'low'>('normal');
  const [showCompleted, setShowCompleted] = useState(false);
  const [adding, setAdding] = useState(false);

  const openTodos = todos.filter((t) => !t.completed);
  const completedTodos = todos.filter((t) => t.completed);
  const visibleTodos = showCompleted ? todos : openTodos;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || adding) return;
    setAdding(true);
    try {
      await onCreate(title.trim(), priority);
      setTitle('');
      setPriority('normal');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="card">
      <div className="panel-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <CheckSquare size={17} color="#f59e0b" />
          待辦事項（時間未定）
          <span className="badge">{openTodos.length}</span>
        </span>
        {completedTodos.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 12, padding: '3px 8px' }}
            onClick={() => setShowCompleted((s) => !s)}
          >
            {showCompleted ? '隱藏已完成' : `已完成 (${completedTodos.length})`}
          </button>
        )}
      </div>

      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <form onSubmit={handleAdd} style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="新增待辦（例：買牛奶、聯絡設計師）..."
            style={{
              flex: 1,
              padding: '7px 10px',
              border: '1px solid var(--border)',
              borderRadius: 8,
              fontSize: 13.5,
            }}
            disabled={adding}
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as 'high' | 'normal' | 'low')}
            title="優先級"
            style={{
              padding: '6px 6px',
              border: '1px solid var(--border)',
              borderRadius: 8,
              fontSize: 12.5,
              background: '#fff',
            }}
          >
            <option value="normal">一般</option>
            <option value="high">重要</option>
            <option value="low">低</option>
          </select>
          <button type="submit" className="btn btn-primary btn-sm" disabled={adding || !title.trim()}>
            <Plus size={15} />
          </button>
        </form>

        {visibleTodos.length === 0 ? (
          <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: 13, padding: '12px 0' }}>
            目前沒有待辦事項。在 WhatsApp 說「記得買牛奶」也能直接記下來！
          </div>
        ) : (
          <div className="todo-list">
            {visibleTodos.map((t) => (
              <div key={t.id} className={`todo-item ${t.completed ? 'completed' : ''}`}>
                <button
                  type="button"
                  className="todo-check"
                  onClick={() => onToggle(t)}
                  aria-label="切換完成狀態"
                >
                  {t.completed ? (
                    <CheckSquare size={17} color="#16a34a" />
                  ) : (
                    <Square size={17} color={t.priority === 'high' ? '#ef4444' : '#94a3b8'} />
                  )}
                </button>
                <div className="todo-content">
                  <div className="todo-title">
                    {t.priority === 'high' && !t.completed && (
                      <span style={{ color: '#ef4444', marginRight: 4 }}>●</span>
                    )}
                    {t.title}
                  </div>
                  {t.notes && <div className="todo-notes">{t.notes}</div>}
                </div>
                <div className="todo-actions">
                  {!t.completed && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ padding: '4px 6px' }}
                      onClick={() => onSchedule(t)}
                      title="排進日曆（指定時間）"
                    >
                      <CalendarPlus size={14} color="#2563eb" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ padding: '4px 6px' }}
                    onClick={() => onDelete(t.id)}
                    title="刪除"
                  >
                    <Trash2 size={14} color="#dc2626" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
