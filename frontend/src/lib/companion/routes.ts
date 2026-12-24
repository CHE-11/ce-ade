import type { DesktopClient, Feed, Listener } from "../../../../companion/src/lib/hosted";

// The phone can also forget itself directly through the embedded HTTP server.
// A linked relay grant must disappear even when the panel wasn't open.
export function missingLinks(phones: { key: string; link?: string }[], devices: { id: string }[]) {
  const active = new Set(devices.map(device => device.id));
  return phones.filter(phone => phone.link && !active.has(phone.link)).map(phone => phone.key);
}

export function routes() {
  const clients = new Map<string, DesktopClient>();
  const feeds = new Map<string, Feed>();
  const stops = new Map<string, () => void>();
  const receipts = new Map<string, Promise<boolean>>();
  let listener: Listener | undefined;
  function refresh() {
    listener?.state({ kind: "desktop", me: "connect", threads: [], commands: [],
      online: [...feeds.values()].some(f => f.online),
      peers: [...feeds.values()].flatMap(f => f.peers) }, "");
  }
  function start(route: string, client: DesktopClient) {
    const events = listener;
    if (!events) return;
    stops.set(route, client.start({
      state(feed) { feeds.set(route, feed); refresh(); },
      fatal() { feeds.delete(route); refresh(); },
      command(thread, value, id, active) {
        const previous = receipts.get(id);
        if (previous) return previous;
        const result = Promise.resolve().then(() => events.command(thread, value, id, active));
        receipts.set(id, result);
        if (receipts.size > 4096) receipts.delete(receipts.keys().next().value!);
        return result;
      },
    }));
  }
  const client: DesktopClient = {
    start(events) {
      listener = events;
      for (const [route, transport] of clients) start(route, transport);
      return () => {
        listener = undefined;
        for (const stop of stops.values()) stop();
        stops.clear(); feeds.clear();
      };
    },
    async publish(peer, ...rest) {
      for (const [route, feed] of feeds)
        if (feed.peers.includes(peer)) return clients.get(route)?.publish(peer, ...rest);
    },
  };
  return { client, attach(route: string, transport: DesktopClient) {
    clients.set(route, transport);
    start(route, transport);
    return () => {
      stops.get(route)?.();
      stops.delete(route); clients.delete(route); feeds.delete(route); refresh();
    };
  }};
}
