export function notificationPermission() {
  return typeof Notification === "undefined" || !("serviceWorker" in navigator)
    ? "unsupported" as const
    : Notification.permission;
}
