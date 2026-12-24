import type { Subscription } from "./web-push";

type Link = { key: string; save: (subscription: Subscription | null) => Promise<void> };
const links = new Map<string, Link>();
const preference = (owner: string) => "relay.push." + owner;
const scope = (owner: string) => "/push/" + owner + "/";
const refresh = () => window.dispatchEvent(new Event("push-settings"));

export function pushSettings(owner: string) {
  return { enabled: localStorage.getItem(preference(owner)) === "on", connected: links.has(owner) };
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
  const sub = await reg.pushManager.getSubscription() ??
    await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:link.key});
  if (restoring && !pushSettings(owner).enabled) return;
  if (links.get(owner) !== link) throw Error("Reconnect and try again.");
  await link.save(sub.toJSON() as Subscription);
  localStorage.setItem(preference(owner), "on");
  refresh();
}
