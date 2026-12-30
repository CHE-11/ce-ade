import { base64url, type Subscription } from "./web-push";
import type { NotificationResult } from "./relay";

type Link = { key: string; save: (subscription: Subscription | null) => Promise<void> };
const links = new Map<string, Link>();
const preference = (owner: string) => "relay.push." + owner;
const scope = (owner: string) => "/push/" + owner + "/";
const refresh = () => window.dispatchEvent(new Event("push-settings"));

export async function takeNotificationTarget(): Promise<{ owner: string; chat: string } | undefined> {
  try {
    const cache = await caches.open("companion-launch");
    const key = "/notification-target";
    const response = await cache.match(key);
    if (!response || !await cache.delete(key)) return;
    const { owner, chat, at } = await response.json();
    const age = Date.now() - at;
    if (age >= 0 && age < 60000 && typeof owner === "string" && typeof chat === "string")
      return { owner, chat };
  } catch { /* The launch URL and live messages work without Cache Storage. */ }
}

export async function updateAppBadge(count: number) {
  try {
    if (!count && typeof navigator.clearAppBadge === "function") await navigator.clearAppBadge();
    else await navigator.setAppBadge?.(count);
  } catch { /* Badge permission and availability depend on the platform. */ }
}

export function watchAppBadge(count: number) {
  const sync = () => {
    if (document.visibilityState === "visible") void updateAppBadge(count);
  };
  const onMessage = (event: MessageEvent) => {
    if (event.data?.kind === "sync-badge") sync();
  };
  // A read receipt can arrive just after the phone has gone to the Home Screen.
  void updateAppBadge(count);
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pageshow", sync);
  window.addEventListener("focus", sync);
  navigator.serviceWorker?.addEventListener("message", onMessage);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    window.removeEventListener("pageshow", sync);
    window.removeEventListener("focus", sync);
    navigator.serviceWorker?.removeEventListener("message", onMessage);
  };
}

export function pushSettings(owner: string) {
  return { enabled: localStorage.getItem(preference(owner)) === "on", connected: links.has(owner) };
}

export async function showChatNotification(owner: string, event: string, id: string, chat?: string): Promise<NotificationResult> {
  if (!pushSettings(owner).enabled || Notification.permission !== "granted") return "blocked";
  if (document.visibilityState !== "visible") return "unsupported";
  const reg = await navigator.serviceWorker.getRegistration(scope(owner));
  if (!reg?.active || new URL(reg.scope).pathname !== scope(owner)) return "failed";
  const worker = reg.active;
  const { port1, port2 } = new MessageChannel();
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 1500);
    function finish(ok: boolean) {
      clearTimeout(timer);
      port1.close();
      resolve(ok ? "accepted" : "failed");
    }
    port1.onmessage = reply => finish(reply.data === true);
    worker.postMessage({ kind: "chat-alert", event, id, chat }, [port2]);
  });
}

export function unlinkPush(owner: string) {
  links.delete(owner);
  refresh();
}

export function linkPush(owner: string, key: string, save: Link["save"]) {
  const link = { key, save };
  links.set(owner, link);
  refresh();
  if (!pushSettings(owner).enabled || typeof Notification === "undefined" || Notification.permission !== "granted") {
    localStorage.removeItem(preference(owner));
    void save(null).catch(() => {});
    refresh();
    return;
  }
  // Reconcile a rotated endpoint without requesting permission on reconnect.
  void setPush(owner, true, true).catch(() => {
    // Keep the user's preference on transient failures. Retry on reconnect.
    if (links.get(owner) === link) unlinkPush(owner);
  });
}

export async function setPush(owner: string, enabled: boolean, restoring = false) {
  const link = links.get(owner);
  if (!enabled) {
    // A root worker for test alerts may also match this URL.
    const reg = await navigator.serviceWorker?.getRegistration(scope(owner));
    if (reg && new URL(reg.scope).pathname === scope(owner)) {
      const sub = await reg.pushManager.getSubscription();
      await sub?.unsubscribe();
      await reg.unregister();
    }
    localStorage.removeItem(preference(owner));
    refresh();
    await links.get(owner)?.save(null);
    return;
  }
  if (!link) throw Error("Reconnect to an updated desktop.");
  if (Notification.permission !== "granted" && await Notification.requestPermission() !== "granted")
    throw Error("Allow notifications in your device settings.");
  // Each desktop keeps its own VAPID key and needs its own worker registration.
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: scope(owner) });
  if (!reg.active && reg.installing) {
    const worker = reg.installing;
    await new Promise<void>((resolve, reject) => {
      worker.onstatechange = () => {
        if (worker.state === "activated") resolve();
        if (worker.state === "redundant") reject(Error("Could not activate notifications."));
      };
    });
  }
  let sub = await reg.pushManager.getSubscription();
  const previousKey = sub?.options?.applicationServerKey;
  if (sub && previousKey && base64url(new Uint8Array(previousKey)) !== link.key) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:link.key});
  if (restoring && !pushSettings(owner).enabled) return;
  if (links.get(owner) !== link) throw Error("Reconnect and try again.");
  const auth = sub.getKey("auth"), p256dh = sub.getKey("p256dh");
  if (!auth || !p256dh) throw Error("Missing push subscription keys.");
  await link.save({ endpoint: sub.endpoint, keys: {
    auth: base64url(new Uint8Array(auth)), p256dh: base64url(new Uint8Array(p256dh)),
  } });
  localStorage.setItem(preference(owner), "on");
  refresh();
}
