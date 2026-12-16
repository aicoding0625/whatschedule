import { resolveCanonicalBaseUrl } from './ai.js';
import { getSettings } from './db.js';

export interface NtfyTarget {
  endpoint: string;
  topic: string;
}

const TOPIC_RE = /^[A-Za-z0-9_-]{3,64}$/;

/**
 * Accepts either a plain topic name (e.g. "ws-9f3k2a8b1c4d") -> https://ntfy.sh/<topic>
 * or a full URL (e.g. "https://ntfy.sh/my-topic" or self-hosted "https://ntfy.example.com/my-topic").
 */
export function parseNtfyTarget(raw: string): NtfyTarget | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (!trimmed.includes('://')) {
    const cleanTopic = trimmed.replace(/^\/+|\/+$/g, '');
    if (!TOPIC_RE.test(cleanTopic)) {
      throw new Error('ntfy 頻道名稱僅能包含英文字母、數字、底線與連字號（3～64 字元）');
    }
    return { endpoint: 'https://ntfy.sh', topic: cleanTopic };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('ntfy 網址格式不正確');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('ntfy 網址必須以 https:// 或 http:// 開頭');
  }
  if (parsed.hostname === '169.254.169.254' || parsed.hostname === 'metadata.google.internal') {
    throw new Error('不允許的 ntfy 主機位址');
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('ntfy 網址缺少頻道名稱（例如 https://ntfy.sh/你的私密頻道）');
  }
  const topic = segments[segments.length - 1];
  if (!TOPIC_RE.test(topic)) {
    throw new Error('ntfy 頻道名稱僅能包含英文字母、數字、底線與連字號（3～64 字元）');
  }
  const basePath = segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : '';
  return {
    endpoint: `${parsed.origin}${basePath}`,
    topic,
  };
}

export async function sendNtfyMessage(
  rawTarget: string,
  opts: {
    title: string;
    message: string;
    click?: string;
    priority?: number;
    tags?: string[];
  }
): Promise<boolean> {
  const target = parseNtfyTarget(rawTarget);
  if (!target) return false;

  const payload: Record<string, unknown> = {
    topic: target.topic,
    title: opts.title,
    message: opts.message,
  };
  if (opts.click) payload.click = opts.click;
  if (opts.priority) payload.priority = opts.priority;
  if (opts.tags && opts.tags.length > 0) payload.tags = opts.tags;

  const resp = await fetch(target.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`ntfy 推播失敗 (${resp.status})：${errText.slice(0, 120)}`);
  }
  return true;
}

export async function sendNtfyForUser(
  userId: string,
  title: string,
  message: string,
  opts?: { priority?: number; tags?: string[] }
): Promise<boolean> {
  const settings = getSettings(userId);
  if (!settings.ntfyUrl.trim()) return false;
  const click = `${resolveCanonicalBaseUrl(userId)}/board`;
  return sendNtfyMessage(settings.ntfyUrl, {
    title,
    message,
    click,
    priority: opts?.priority,
    tags: opts?.tags,
  });
}
