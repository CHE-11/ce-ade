import type { Feed, MobileClient, View } from "./feed";

export type ComputerLink = { client: MobileClient; view?: View };
export const allComputers = "all"; // Not a public computer ID or the empty welcome screen.

export function computerItems(saved: { owner: string; name: string }[], links: Record<string, ComputerLink>) {
  const names = saved.map(pc => pc.name || "Desktop");
  const labels = new Set<string>();
  return saved.map(({ owner: id }, index) => {
    const link = links[id];
    const base = names[index];
    const label = names.indexOf(base) === names.lastIndexOf(base) ? base : `${base} · ${id.slice(0, 8)}`;
    // The catalog groups by display name. Even matching short IDs must stay distinct.
    let name = label;
    for (let n = 2; labels.has(name); n++) name = `${label} (${n})`;
    labels.add(name);
    return {
      id, name,
      status: !link ? "Connect" : link.view?.feed.online ? "Connected" : link.view?.status ?? "Connecting…",
    };
  });
}

/** A list scope, not another session. Each paired computer publishes one workspace thread.
 * Use its owner as the thread key here; names, workspace IDs and chat IDs can all coincide. */
export function combinedComputers(items: { id: string; name: string }[], links: Record<string, ComputerLink>) {
  const feed: Feed = { me: allComputers, online: false, threads: [], peers: [], commands: [] };
  const sources = new Map<string, { client: MobileClient; feed: Feed }>();
  for (const { id, name } of items) {
    const link = links[id];
    const source = link?.view?.feed;
    if (!source?.online || source.me !== id) continue;
    feed.online = true;
    sources.set(id, { client: link.client, feed: source });
    const workspace = source.threads[0];
    if (workspace) feed.threads.push({ ...workspace, device: name, thread: id });
    feed.commands.push(...source.commands);
  }
  const client: MobileClient = {
    async prepare({ thread }, request) {
      const source = sources.get(thread);
      const workspace = source?.feed.threads[0];
      if (!source || !workspace) throw Error("The computer is offline.");
      return source.client.prepare({ device: workspace.device, thread: workspace.thread }, request);
    },
  };
  return { feed, client, sources };
}
