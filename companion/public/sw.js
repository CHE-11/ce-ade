const messages = new Map([
  ["done", "Chat finished."],
  ["failed", "A chat failed. Open the workspace for details."],
  ["cancelled", "Chat stopped."],
  ["approval", "A chat needs your approval."],
  ["question", "A chat needs your answer."],
  ["permissionDenied", "A chat needs attention. Permission denied."],
  ["timeout", "A chat timed out."],
  ["usage", "A chat reached a usage limit."],
]);
function chatId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128 ? value : "";
}
function companionUrl(owner, chat) {
  let url = "/?desktop=" + encodeURIComponent(owner);
  if (chat) url += "&chat=" + encodeURIComponent(chat);
  return url;
}
async function updateBadge(count) {
  if (!Number.isSafeInteger(count) || count < 0) return;
  try {
    if (!count && self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
    else await self.navigator.setAppBadge?.(count);
    // A delayed push may have just overwritten a newer live count. The app at
    // "/" is outside the per-desktop worker scope, so include uncontrolled windows.
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.visibilityState === "visible" && new URL(client.url).pathname === "/")
        client.postMessage({ kind: "sync-badge" });
    }
  } catch { /* Badging is optional, even when notifications are enabled. */ }
}
async function showAlert(payload) {
  const owner = new URL(self.registration.scope).pathname.match(/^\/push\/([a-f0-9]{64})\/$/)?.[1];
  if (!owner) return false;
  const chat = chatId(payload?.chat);
  const notification = self.registration.showNotification("CE-ADE", {
    body: messages.get(payload?.event) ?? "A chat encountered an error.",
    tag: payload?.id,
    icon: "/icons/192.png",
    data: chat ? { owner, chat } : { owner },
  });
  await Promise.all([notification, updateBadge(payload?.badge)]);
  return true;
}
async function openCompanion(owner, chat) {
  const url = owner ? companionUrl(owner, chat) : "/";
  // A Home Screen launch can start at "/" or race the page's message listener.
  // Keep just the latest click until the page consumes it.
  if (owner) {
    try {
      const cache = await self.caches.open("companion-launch");
      await cache.put("/notification-target", Response.json({ owner, chat, at: Date.now() }));
    } catch { /* URL and live message delivery still work without storage. */ }
  }
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const existing = windows.find(client => {
    try {
      const parsed = new URL(client.url);
      return parsed.origin === self.location.origin && parsed.pathname === "/";
    } catch {
      return false;
    }
  });
  if (existing) {
    try {
      if (existing.focus) await existing.focus();
      if (owner) existing.postMessage({ kind: "open-chat", owner, chat: chat || undefined });
      return;
    } catch { /* The matched window may have closed. */ }
  }
  await self.clients.openWindow(url);
}

self.addEventListener("push", event => {
  let payload;
  try { payload = event.data?.json(); } catch {}
  event.waitUntil(showAlert(payload));
});

self.addEventListener("message", event => {
  const port = event.ports[0];
  if (!port || event.data?.kind !== "chat-alert") return;
  event.waitUntil(showAlert(event.data).then(ok => port.postMessage(ok), () => port.postMessage(false)));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const owner = event.notification.data?.owner;
  const chat = chatId(event.notification.data?.chat);
  event.waitUntil(openCompanion(owner, chat));
});
