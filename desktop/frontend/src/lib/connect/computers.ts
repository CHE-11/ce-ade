import { useEffect } from "react";
import { create } from "zustand";
import { connectDaemon, type Catalog, type Recovery, type Session } from "../../../../../companion/src/lib/daemon";
import { connectChannel } from "../git-client";
import { daemonLink } from "./link";

export type Computer = {
  status: string;
  session?: Session;
  recovery: Recovery[];
  waiting?: number;
  catalog?: Catalog;
  modelProbes: Record<string, { loading: boolean; error?: string }>;
  probeModels: (provider: string, force?: boolean) => void;
  error?: string;
  loading: boolean;
  offset: number;
  page: (offset: number) => void;
  refresh: () => void;
};

const initial: Computer = {
  status: "Connecting…", recovery: [], loading: false, offset: 0, page() {}, refresh() {},
  modelProbes: {}, probeModels() {},
};
export const useComputers = create<Record<string, Computer>>(() => ({}));

// A visible selector and the open workspace share one channel per Agent.
// The selector only requests the count, never a catalog or transcript.
const links = new Map<string, ReturnType<typeof follow>>();
const offsets = new Map<string, number>();

function follow(id: string) {
  let readers = 0;
  let revision = 0;
  let current: Computer = { ...initial, offset: offsets.get(id) ?? 0, page, refresh: readCatalog, probeModels };
  let stopped = false;
  let reading = false;
  let dirty = false;
  let retry: number | undefined;
  const listeners: Session["listeners"] = new Set();
  function publish(update: Partial<Computer>) {
    current = { ...current, ...update };
    useComputers.setState({ [id]: current });
  }

  // The editor and all visible project trees share one page per computer.
  // Invalidate outstanding reads on page changes, disconnects and unmount.
  function page(offset: number) {
    if (stopped || current.offset === offset) return;
    offsets.set(id, offset);
    publish({ offset });
    void readCatalog();
  }
  async function readCatalog() {
    const request = ++revision;
    if (!readers || stopped || !current.session?.online) return;
    const { session, offset } = current;
    publish({ loading: true });
    try {
      const catalog = await session.client.call("list", { offset });
      if (stopped || request !== revision) return;
      if (offset && !catalog.chats.length) return page(0);
      publish({ catalog, loading: false, error: undefined });
    } catch (error) {
      if (!stopped && request === revision) publish({
        loading: false, error: error instanceof Error ? error.message : "Could not load shared projects.",
      });
    }
  }

  // Discover only the provider of a remote composer. The same computer
  // can have multiple chats, but needs just one probe per provider per link.
  async function probeModels(provider: string, force = false) {
    const { session, catalog, modelProbes } = current;
    if (stopped || !session?.online || !catalog?.refreshModels || !catalog.providers.includes(provider)) return;
    const previous = modelProbes[provider];
    if (previous && (!force || previous.loading)) return;
    const update = (loading: boolean, error?: string) => {
      if (!stopped && current.session === session) {
        publish({ modelProbes: { ...current.modelProbes, [provider]: { loading, error } } });
      }
    };
    update(true);
    let problem: string | undefined;
    try {
      const { refreshed } = await session.client.call("models", { provider });
      if (!refreshed) problem = "No models reported. Check the provider on the Agent and refresh models.";
    } catch (error) {
      problem = error instanceof Error ? error.message : "Could not refresh models on the Agent.";
    }
    if (stopped || current.session !== session) return;
    // Even a rejected lookup can mean the Agent's provider list changed.
    await readCatalog();
    update(false, problem);
  }

  async function refresh() {
    dirty = true;
    if (reading) return;
    reading = true;
    while (dirty && !stopped && current.session?.online) {
      dirty = false;
      window.clearTimeout(retry);
      const session = current.session;
      try {
        const { count } = await session.client.call("attention", {});
        if (!stopped && current.session === session && count !== current.waiting) publish({ waiting: count });
      } catch {
        if (!stopped && current.session === session) {
          publish({ waiting: undefined });
          retry = window.setTimeout(refresh, 30_000);
        }
      }
    }
    reading = false;
  }

  const client = connectDaemon(daemonLink(connectChannel, id), "desktop." + id, {
    status(status, online) {
      if (stopped) return;
      const changed = online !== !!current.session?.online;
      if (!changed && status === current.status) return;
      const session = changed ? { client, listeners, online } : current.session;
      publish({ status, session, waiting: online ? current.waiting : undefined,
        modelProbes: changed ? {} : current.modelProbes });
      if (changed) {
        if (online) void refresh();
        else publish({ loading: false });
        void readCatalog();
      }
    },
    changed(changes) {
      if (stopped) return;
      if (changes.some(change => change.list || change.reset)) {
        void refresh();
        void readCatalog();
      }
      listeners.forEach(listener => listener(changes));
    },
    recovery(recovery) { if (!stopped) publish({ recovery }); },
  });
  const stop = client.start();
  function close() {
    stopped = true;
    window.clearTimeout(retry);
    stop();
    const remaining = { ...useComputers.getState() };
    delete remaining[id];
    useComputers.setState(remaining, true);
  }
  return {
    users: 0, stop: close,
    watch() { if (++readers === 1) void readCatalog(); },
    unwatch() {
      if (--readers) return;
      revision++;
      publish({ catalog: undefined, loading: false, error: undefined });
    },
  };
}

export function useComputerLink(id: string, catalog = false) {
  useEffect(() => {
    if (!id) return;
    const link = links.get(id) ?? follow(id);
    links.set(id, link);
    link.users++;
    if (catalog) link.watch();
    return () => {
      if (catalog) link.unwatch();
      if (--link.users) return;
      links.delete(id);
      link.stop();
    };
  }, [id, catalog]);
  return useComputers(state => state[id] ?? initial);
}
