import { useRef, useState } from "react";
import { workspaceHosts, type SavedHost } from "../lib/workspace-hosts";
import type { TestTransport } from "../lib/relay";

export function useWorkspaceHosts(mobile: boolean, development?: TestTransport, adding = false) {
  const [book] = useState(() => workspaceHosts(mobile, development));
  function load() {
    try { return book.load(localStorage); }
    catch { return { current: undefined, hosts: [] }; }
  }
  const [initial] = useState(load);
  const [hosts, setHosts] = useState(initial.hosts);
  const [saved, setSaved] = useState(adding ? undefined : initial.current);
  const [generation, reset] = useState(0);
  const messages = useRef(new Map<string, Map<string, string>>());
  function drafts(owner: string) {
    if (!messages.current.has(owner)) messages.current.set(owner, new Map());
    return messages.current.get(owner)!;
  }
  function refresh() {
    setHosts(load().hosts);
  }
  function remember(next?: SavedHost) {
    setSaved(next);
    if (next) book.save(localStorage, next);
    else if (saved) {
      messages.current.delete(saved.computer.owner);
      book.forget(localStorage, saved.computer.owner);
    }
    refresh();
  }
  function select(owner: string) {
    if (owner === (saved?.computer.owner ?? "add")) return;
    setSaved(hosts.find(host => host.computer.owner === owner));
    reset(n => n + 1);
  }
  return { saved, generation, hosts, refresh, select, remember, drafts };
}

export type HostSelection = ReturnType<typeof useWorkspaceHosts>;

export function HostOptions({ selection, prefix }: { selection: HostSelection; prefix: string }) {
  const { hosts, saved } = selection;
  const rows = saved && !hosts.some(host => host.computer.owner === saved.computer.owner) ? [saved, ...hosts] : hosts;
  return <>
    {rows.map(({ computer, origin }) => <option id={prefix + computer.owner} key={computer.owner}
      title={origin + " · " + computer.owner} value={computer.owner}>
      {computer.name} · {computer.owner.slice(0, 8)}
    </option>)}
    <option id={prefix + "add"} value="add">Add computer…</option>
  </>;
}
