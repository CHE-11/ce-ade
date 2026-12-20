import { api } from "./api";
type PushState = { events: string[]; endpoint: string | null };
const pending = "ce-ade:unsubscribe";
export function notificationTarget() {
  return (
    new URLSearchParams(location.hash.slice(1)).get("chat") ??
    new URLSearchParams(location.search).get("chat")
  );
}
export async function reconcilePush(key: string) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return [];
  if (localStorage.getItem(pending)) {
    await push(key, []);
    return [];
  }
  const state = await api<PushState>("push/subscriptions");
  if (!state.events.length) return [];
  const worker = await navigator.serviceWorker.getRegistration("/");
  const subscription = await worker?.pushManager.getSubscription();
  if (Notification.permission !== "granted") {
    await push(key, []);
    return [];
  }
  if (!subscription || subscription.endpoint !== state.endpoint)
    await push(key, state.events);
  return state.events;
}
export async function updateBadge(count: number) {
  if ("setAppBadge" in navigator)
    await (
      count ? navigator.setAppBadge(count) : navigator.clearAppBadge()
    ).catch(() => {});
}
export async function push(key: string, events: string[]) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window))
    throw Error("Install this app on your Home Screen to receive alerts.");
  if (
    events.length &&
    Notification.permission !== "granted" &&
    (await Notification.requestPermission()) !== "granted"
  )
    throw Error("Notifications are disabled.");
  const worker = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const old = await worker.pushManager.getSubscription();
  const subscription = events.length
    ? (old ??
      (await worker.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      })))
    : old;
  if (!events.length) {
    localStorage.setItem(pending, "1");
    await old?.unsubscribe();
  }
  await api("push/subscriptions", { subscription, events });
  localStorage.removeItem(pending);
}
