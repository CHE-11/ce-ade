import type { Document } from "./daemon";

export type FileBuffer = { path: string; base: Document; draft: string; conflict?: Document };

export function refreshBuffer(tab: FileBuffer, remote: Document): FileBuffer {
  if (tab.draft === remote.text || tab.draft === tab.base.text) {
    return { path: tab.path, base: remote, draft: remote.text };
  }
  if (tab.base.revision === remote.revision) return { ...tab, conflict: undefined };
  return { ...tab, conflict: remote };
}

// Each dirty buffer has a separate entry. Never save clean tabs, transient
// host versions, or credentials. A second window must not erase our draft.
export function workspaceDrafts(host: string, device: string, workspace: string) {
  const prefix = "ce-ade.draft.v1." + JSON.stringify([host, device, workspace]) + ".";
  const known = new Map<string, string>();
  function load(storage: Storage) {
    const tabs: FileBuffer[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const { path, base, draft } = JSON.parse(raw);
        if (typeof path !== "string" || !path || key !== prefix + path || typeof draft !== "string"
          || typeof base?.text !== "string" || typeof base?.revision !== "string" || draft === base.text) continue;
        known.set(path, raw);
        tabs.push({ path, base: { text: base.text, revision: base.revision }, draft });
      } catch { /* A damaged record cannot prevent recovery of other files. */ }
    }
    return tabs;
  }
  function save(storage: Storage, tabs: FileBuffer[]) {
    const dirty = new Map(tabs.filter(t => t.base.text !== t.draft).map(t => [t.path, t]));
    for (const [path, previous] of known) {
      if (dirty.has(path)) continue;
      if (storage.getItem(prefix + path) === previous) storage.removeItem(prefix + path);
      known.delete(path);
    }
    let failure: unknown;
    for (const [path, { base, draft }] of dirty) {
      try {
        const next = JSON.stringify({ path, base, draft });
        const previous = known.get(path) ?? null;
        const stored = storage.getItem(prefix + path);
        if (stored !== previous && stored !== next) throw Error("This draft changed in another window.");
        if (stored !== next) storage.setItem(prefix + path, next);
        known.set(path, next);
      } catch (error) {
        // Other files can still fit in storage or belong to this window.
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }
  return { load, save };
}
