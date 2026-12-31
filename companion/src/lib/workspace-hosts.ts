import { validServer, type Server } from "./daemon";
import type { TestTransport } from "./relay";

export type SavedHost = Server & { auto: boolean };

// Retain the original single-host record as the last used computer. Only copy
// the public pairing data into the device's list of other computers.
export function workspaceHosts(mobile: boolean, development?: TestTransport) {
  const last = mobile ? "daemon.phone.v1" : "daemon.remote.v1";
  const prefix = last + ".host.";
  function read(storage: Storage, key: string): SavedHost | undefined {
    try {
      const row = JSON.parse(storage.getItem(key) ?? "null");
      if (!row || !validServer(row, development)) return;
      const { owner, name, key: publicKey } = row.computer;
      if (key !== last && key !== prefix + owner) return;
      return { origin: row.origin, computer: { owner, name, key: publicKey }, auto: row.auto === true };
    } catch { /* Ignore a damaged shortcut without losing the others. */ }
  }
  function load(storage: Storage) {
    const current = read(storage, last);
    const hosts: SavedHost[] = [];
    if (current) hosts.push(current);
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const host = read(storage, key);
      if (host && host.computer.owner !== current?.computer.owner) hosts.push(host);
    }
    return { current, hosts };
  }
  function save(storage: Storage, next: SavedHost) {
    const current = read(storage, last);
    if (current && current.computer.owner !== next.computer.owner) {
      storage.setItem(prefix + current.computer.owner, JSON.stringify(current));
    }
    const { name, key, owner } = next.computer;
    const data = JSON.stringify({ origin: next.origin, computer: { name, key, owner }, auto: next.auto });
    storage.setItem(last, data);
    storage.removeItem(prefix + owner);
  }
  function forget(storage: Storage, owner: string) {
    if (read(storage, last)?.computer.owner === owner) storage.removeItem(last);
    storage.removeItem(prefix + owner);
  }
  return { load, save, forget };
}
