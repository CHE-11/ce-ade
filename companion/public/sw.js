const messages = new Map([
  ["done", "Chat finished."],
  ["cancelled", "Chat stopped."],
  ["approval", "A chat needs your approval."],
  ["question", "A chat needs your answer."],
  ["permissionDenied", "A chat needs attention. Permission denied."],
  ["timeout", "A chat timed out."],
  ["usage", "A chat reached a usage limit."],
]);
async function showAlert(payload) {
  const owner = new URL(self.registration.scope).pathname.match(/^\/push\/([a-f0-9]{64})\/$/)?.[1];
  if (!owner) return false;
  await self.registration.showNotification("CE-ADE", {
    body: messages.get(payload?.event) ?? "A chat encountered an error.",
    tag: payload?.id,
    icon: "/icons/192.png",
    data: { owner },
  });
  return true;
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
  if (owner) {
    event.waitUntil(self.clients.openWindow("/?desktop=" + encodeURIComponent(owner)));
    return;
  }
  event.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true})
    .then(windows => windows.find(client => new URL(client.url).pathname === "/")?.focus()
      ?? self.clients.openWindow("/")));
});
