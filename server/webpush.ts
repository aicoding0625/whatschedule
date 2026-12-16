import { generateVAPIDKeys, sendNotification, setVapidDetails } from 'web-push';
import {
  countPushSubscriptions,
  deletePushSubscriptionByEndpoint,
  getAppMeta,
  listPushSubscriptions,
  setAppMeta,
} from './db.js';

let cachedKeys: { publicKey: string; privateKey: string } | null = null;
let vapidConfigured = false;

export function getOrCreateVapidKeys(): { publicKey: string; privateKey: string } {
  if (cachedKeys) return cachedKeys;

  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPub && envPriv) {
    cachedKeys = { publicKey: envPub, privateKey: envPriv };
  } else {
    let publicKey = getAppMeta('vapid_public_key');
    let privateKey = getAppMeta('vapid_private_key');
    if (!publicKey || !privateKey) {
      const generated = generateVAPIDKeys();
      publicKey = generated.publicKey;
      privateKey = generated.privateKey;
      setAppMeta('vapid_public_key', publicKey);
      setAppMeta('vapid_private_key', privateKey);
    }
    cachedKeys = { publicKey, privateKey };
  }

  if (!vapidConfigured) {
    const subject =
      process.env.VAPID_SUBJECT?.trim() || 'https://whatschedule.aicoding0625.com';
    setVapidDetails(subject, cachedKeys.publicKey, cachedKeys.privateKey);
    vapidConfigured = true;
  }

  return cachedKeys;
}

export function getVapidPublicKey(): string {
  return getOrCreateVapidKeys().publicKey;
}

export function hasPushSubscriptions(userId: string): boolean {
  return countPushSubscriptions(userId) > 0;
}

export async function sendWebPushToUser(
  userId: string,
  payload: { title: string; body: string; url?: string; tag?: string }
): Promise<{ sent: number; failed: number; lastError?: string }> {
  const subs = listPushSubscriptions(userId);
  if (subs.length === 0) return { sent: 0, failed: 0 };

  getOrCreateVapidKeys();
  const bodyStr = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || '/board',
    tag: payload.tag || 'whatschedule',
  });

  let sent = 0;
  let failed = 0;
  let lastError: string | undefined;

  for (const sub of subs) {
    try {
      await sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        bodyStr,
        { TTL: 3600 }
      );
      sent += 1;
    } catch (err) {
      failed += 1;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      const errBody = (err as { body?: string })?.body;
      const errMsg = err instanceof Error ? err.message : String(err);
      lastError = statusCode
        ? `HTTP ${statusCode}${errBody ? `: ${String(errBody).slice(0, 120)}` : ''}`
        : errMsg.slice(0, 120);
      if (statusCode === 404 || statusCode === 410) {
        deletePushSubscriptionByEndpoint(sub.endpoint);
      } else {
        console.error(`[WebPush:${userId}] push failed (${lastError})`);
      }
    }
  }

  return { sent, failed, lastError };
}
