import { ImagePlus, MessageSquare, Send, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { ChatMessageLog } from '../types';

interface Props {
  messages: ChatMessageLog[];
  onRefreshEvents: () => void;
}

const EXAMPLES = [
  '明天下午三點跟設計團隊開會',
  '這週有什麼行程？',
  '星期五晚上七點吃飯，提前一小時提醒我',
];

export function ChatPanel({ messages, onRefreshEvents }: Props) {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingImage, setPendingImage] = useState<{
    dataUrl: string;
    base64: string;
    mimeType: string;
  } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        setPendingImage({ dataUrl, mimeType: match[1], base64: match[2] });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const sendText = async (text: string) => {
    const trimmed = text.trim();
    if ((!trimmed && !pendingImage) || sending) return;
    const imgToSend = pendingImage
      ? { base64: pendingImage.base64, mimeType: pendingImage.mimeType }
      : undefined;
    setSending(true);
    setInput('');
    setPendingImage(null);
    try {
      const res = await api.sendChat(trimmed, imgToSend);
      if (res.mutated) {
        onRefreshEvents();
      }
    } catch (err) {
      console.error('Chat error:', err);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="card chat-card">
      <div className="panel-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <MessageSquare size={17} color="#2563eb" />
          助理對話紀錄 & 模擬測試
        </span>
      </div>

      <div className="chat-messages">
        {messages.length === 0 ? (
          <div className="empty-state" style={{ background: 'rgba(255,255,255,0.75)', borderRadius: 10 }}>
            還沒有對話紀錄。你可以直接用下方輸入框打字或上傳行程截圖，或從手機 WhatsApp 傳訊！
          </div>
        ) : (
          messages.map((m) => {
            const cls =
              m.channel === 'reminder'
                ? 'reminder'
                : m.direction === 'in'
                  ? 'in'
                  : 'out';
            const time = new Date(m.createdAt).toLocaleTimeString('zh-TW', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
            const tag =
              m.channel === 'whatsapp'
                ? 'WhatsApp'
                : m.channel === 'reminder'
                  ? '自動提醒'
                  : '網頁模擬';
            return (
              <div key={m.id} className={`chat-bubble ${cls}`}>
                <div>{m.text}</div>
                <div className="chat-meta">
                  <span>{tag}</span>
                  <span>{time}</span>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div className="chat-examples">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            className="chip"
            disabled={sending}
            onClick={() => sendText(ex)}
          >
            {ex}
          </button>
        ))}
      </div>

      {pendingImage && (
        <div
          style={{
            padding: '6px 12px',
            borderTop: '1px solid var(--border)',
            background: '#f8fafc',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <img
            src={pendingImage.dataUrl}
            alt="預覽圖片"
            style={{ width: 42, height: 42, objectFit: 'cover', borderRadius: 6 }}
          />
          <span style={{ fontSize: 12, color: '#475569', flex: 1 }}>
            已選取圖片，可直接送出或加上文字說明
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setPendingImage(null)}
            aria-label="移除圖片"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <form
        className="chat-input-row"
        onSubmit={(e) => {
          e.preventDefault();
          sendText(input);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => fileInputRef.current?.click()}
          disabled={sending}
          title="上傳行程截圖"
        >
          <ImagePlus size={16} />
        </button>
        <input
          type="text"
          placeholder="輸入行程或上傳截圖..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={sending}
        />
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={sending || (!input.trim() && !pendingImage)}
        >
          <Send size={15} />
        </button>
      </form>
    </div>
  );
}
