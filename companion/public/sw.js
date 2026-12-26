const messages = new Map([
  ["done", "Chat finished."],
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
async function showAlert(payload) {
  const owner = new URL(self.registration.scope).pathname.match(/^\/push\/([a-f0-9]{64})\/$/)?.[1];
  if (!owner) return false;
  const chat = chatId(payload?.chat);
  await self.registration.showNotification("CE-ADE", {
    body: messages.get(payload?.event) ?? "A chat encountered an error.",
    tag: payload?.id,
    icon: "/icons/192.png",
    data: chat ? { owner, chat } : { owner },
  });
  return true;
}
async function openCompanion(owner, chat) {
  const url = owner ? companionUrl(owner, chat) : "/";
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
    if (owner) existing.postMessage({ kind: "open-chat", owner, chat: chat || undefined });
    try {
      if (owner && existing.navigate) await existing.navigate(url);
    } catch { /* The scoped worker may not control the Companion page. */ }
    if (existing.focus) await existing.focus();
    return;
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
