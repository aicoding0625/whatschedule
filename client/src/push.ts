import { api } from './api';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export function isIosDevice(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function isStandalonePwa(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as { standalone?: boolean }).standalone)
  );
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function getCurrentDevicePushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/sw.js');
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

export async function enableDeviceWebPush(): Promise<number> {
  if (!isWebPushSupported()) {
    throw new Error('此瀏覽器不支援手機推播通知（iPhone 請先「加入主畫面」再開啟）');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('未允許通知權限，請在手機系統設定開啟通知權限後再試');
  }

  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;

  const { publicKey } = await api.getPushStatus();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error('無法取得有效的推播訂閱金鑰');
  }
  const res = await api.subscribePush({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
  });
  return res.subscriptionCount;
}

export async function disableDeviceWebPush(): Promise<number> {
  const sub = await getCurrentDevicePushSubscription();
  const endpoint = sub?.endpoint;
  if (sub) {
    await sub.unsubscribe().catch(() => {});
  }
  const res = await api.unsubscribePush(endpoint);
  return res.subscriptionCount;
}
