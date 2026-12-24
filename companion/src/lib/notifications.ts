import type { NotificationResult } from "./relay";

export function notificationPermission() {
  return typeof Notification === "undefined" || !("serviceWorker" in navigator)
    ? "unsupported" as const
    : Notification.permission;
}

export async function showTestNotification(desktop: string): Promise<NotificationResult> {
  const permission = notificationPermission();
  if (permission === "unsupported") return "unsupported";
  if (permission !== "granted") return "blocked";
  await navigator.serviceWorker.register("/sw.js");
  const worker = await navigator.serviceWorker.ready;
  await worker.showNotification("CE-ADE · Test notification", {
    body: desktop + " sent a test notification.",
    icon: "/icons/192.png",
    data: { test: true },
  });
  return "accepted";
}
