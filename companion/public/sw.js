const messages = new Map([
  ["done", "Chat finished."],
  ["cancelled", "Chat stopped."],
  ["approval", "A chat needs your approval."],
  ["question", "A chat needs your answer."],
  ["permissionDenied", "A chat needs attention. Permission denied."],
  ["timeout", "A chat timed out."],
  ["usage", "A chat reached a usage limit."],
]);
self.addEventListener("push", event => {
  const owner = new URL(self.registration.scope).pathname.match(/^\/push\/([a-f0-9]{64})\/$/)?.[1];
  if (!owner) return;
  let kind;
  try { kind = event.data?.json()?.event; } catch {}
  event.waitUntil(self.registration.showNotification("CE-ADE", {
    body: messages.get(kind) ?? "A chat encountered an error.",
    icon: "/icons/192.png",
    data: { owner },
  }));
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
