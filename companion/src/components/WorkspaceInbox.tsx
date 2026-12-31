import { useContext, useEffect, useState } from "react";
import { connectDaemon, type Catalog, type Change, type Daemon, type Session } from "../lib/daemon";
import { identity, type TestTransport } from "../lib/relay";
import type { SavedHost } from "../lib/workspace-hosts";
import { WorkspaceUI } from "./WorkspaceFiles";

type Props = {
  host: SavedHost;
  current?: Session;
  name: string;
  development?: TestTransport;
  open: (owner: string, chat: string) => void;
};

// Observe a saved host only while the inbox is open. Never reconnect a
// manually disconnected host or use another host's session or receipts.
function InboxHost({ host, current, name, development, open }: Props) {
  const { mobile } = useContext(WorkspaceUI);
  const [catalog, setCatalog] = useState<Catalog>();
  const [status, setStatus] = useState("Connecting…");
  const { owner } = host.computer;
  useEffect(() => {
    let disposed = false, online = false, loading = false, dirty = false;
    let client: Daemon | undefined;
    let stop: (() => void) | undefined;
    async function update() {
      if (disposed || !online || !client) return;
      if (loading) { dirty = true; return; }
      loading = true;
      try {
        do {
          dirty = false;
          const next = await client.call("list", {});
          if (disposed || !online) break;
          setCatalog(next);
          setStatus("");
        } while (dirty);
      } catch {
        if (!disposed) setStatus("Workspace unavailable");
      } finally { loading = false; }
    }
    const refresh = (batch: Change[]) => {
      if (batch.some(c => c.list || c.reset)) void update();
    };
    if (current) {
      client = current.client;
      online = current.online;
      if (online) void update();
      else setStatus("Reconnecting…");
      current.listeners.add(refresh);
    } else {
      void identity((mobile ? "daemon-phone." : "daemon-controller.") + owner).then(self => {
        if (disposed) return;
        client = connectDaemon(host, self, name, {
          paired() {},
          status(label, connected) {
            if (disposed) return;
            if (connected && !online) { online = true; void update(); }
            if (!connected) { online = false; setStatus(label); setCatalog(undefined); }
          },
          changed: refresh,
        }, development);
        stop = client.start();
      }).catch(() => { if (!disposed) setStatus("Host unavailable"); });
    }
    return () => {
      disposed = true;
      current?.listeners.delete(refresh);
      stop?.();
    };
  }, [current, owner, mobile, name, development, host]);
  const rows = catalog?.chats.filter(row => row.waiting || row.outcome && row.outcome !== "cancelled") ?? [];
  const id = "workspace-inbox-" + owner;
  return <section id={id} className="grid min-w-0 gap-1">
    <h4 id={id+"-title"} className="truncate font-medium">{host.computer.name} · {owner.slice(0, 8)}</h4>
    {status ? <p id={id+"-status"} className="text-zinc-400">{status}</p> :
      rows.length === 0 ? <p id={id+"-empty"} className="text-zinc-400">No recent requests or results</p> :
      rows.map(row => <button id={id+"-"+row.id} type="button" key={row.id} onClick={() => open(owner, row.id)}
        className="grid min-w-0 gap-1 rounded px-1 py-1 text-left hover:bg-zinc-800 focus-visible:outline-sky-500">
        <span id={id+"-state-"+row.id} className="truncate text-zinc-400">
          {row.waiting ? "Needs a response" : row.outcome === "done" ? "Completed" : "Failed"}
          {" · "}{catalog?.workspaces?.[row.project]?.name}
        </span>
        <span id={id+"-name-"+row.id} className="truncate">{row.title}</span>
      </button>)}
  </section>;
}

export function WorkspaceInbox({ hosts, owner, ...props }: Omit<Props, "host"> & { hosts: SavedHost[]; owner: string }) {
  const [expanded, setExpanded] = useState(false);
  return <details id="workspace-inbox" className="min-w-0 border-y border-zinc-800 py-2" open={expanded}
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary id="workspace-inbox-title" className="cursor-pointer font-medium">Needs attention and recent results</summary>
    {expanded && <div id="workspace-inbox-hosts" className="grid min-w-0 gap-2 pt-2">
      {hosts.filter(host => host.auto || host.computer.owner === owner).map(host =>
        <InboxHost key={host.computer.owner} {...props} host={host} current={owner === host.computer.owner ? props.current : undefined}
          open={(target, chat) => { setExpanded(false); props.open(target, chat); }}/>)}
    </div>}
  </details>;
}
