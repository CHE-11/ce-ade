self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {}
  const { chat, eventId } = payload;
  if (
    typeof chat !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(chat) ||
    typeof eventId !== "string"
  )
    return;
  event.waitUntil(
    self.registration.showNotification("CE-ADE", {
      body: "Open the companion to review activity.",
      tag: eventId,
      data: { chat },
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.notification.data?.test) {
    event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true })
      .then(windows => windows.find(client => new URL(client.url).pathname === "/")?.focus()
        ?? self.clients.openWindow("/")));
    return;
  }
  const path = "/#chat=" + encodeURIComponent(event.notification.data.chat);
  event.waitUntil(self.clients.openWindow(path));
});
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    self.clients
      .matchAll({ type: "window" })
      .then((windows) =>
        Promise.all(
          windows.map((client) =>
            client.postMessage({ type: "reconcile-push" }),
          ),
        ),
      ),
  );
});
