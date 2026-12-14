import { projectKey } from "../paths";
import { statPath } from "../workbench-client";
import { reconcile } from "./background-jobs";

const paths = [".ce-ade", ".ce-ade/tasks.yml", ".ce-ade/tasks.yaml", ".ce-ade/mcp.json"];
export function taskConfigChanged(changes: string[]) {
  return changes.some(path => paths.includes(path.replaceAll("\\", "/").toLowerCase()));
}

type Failure = (error: unknown) => void;
type Watch = { listeners: Set<Failure>; stop: () => void };
const watches = new Map<string, Watch>();

// fs-changed and task-status drive normal updates. This shared fallback
// covers ignored paths, missed events and changes while a panel was closed.
export function watchTaskConfig(project: string, reload: () => Promise<void>, failed: Failure) {
  const key = projectKey(project);
  let watch = watches.get(key);
  if (!watch) {
    const listeners = new Set<Failure>();
    let stamp: string | undefined;
    let active = true;
    let busy = false;
    const check = async () => {
      if (!active || busy || document.hidden) return;
      busy = true;
      try {
        const stats = await Promise.all(paths.map(path => statPath(project, path)));
        const next = stats.map(s => [s.exists, s.folder, s.mtimeMs, s.size].join(":")).join("|");
        if (!active || stamp === next) return;
        await reload();
        stamp = next;
      } catch (error) {
        if (active) listeners.forEach(listener => listener(error));
      } finally {
        busy = false;
      }
    };
    const stop = reconcile(check, 120_000, "focus");
    watch = { listeners, stop: () => { active = false; stop(); } };
    watches.set(key, watch);
    void check();
  }
  const current = watch;
  current.listeners.add(failed);
  return () => {
    if (!current.listeners.delete(failed) || current.listeners.size) return;
    current.stop();
    watches.delete(key);
  };
}

// Serialize project loads and remember one trailing invalidation. A file
// event during a read must not disappear behind the older response.
export function coalesceRefresh() {
  const active = new Map<string, { again: boolean; promise: Promise<void> }>();
  return (key: string, read: () => Promise<void>) => {
    const existing = active.get(key);
    if (existing) {
      existing.again = true;
      return existing.promise;
    }
    const job = { again: false, promise: Promise.resolve() };
    active.set(key, job);
    job.promise = Promise.resolve().then(async () => {
      try {
        do {
          job.again = false;
          try { await read(); }
          catch (error) { if (!job.again) throw error; }
        } while (job.again);
      } finally {
        active.delete(key);
      }
    });
    return job.promise;
  };
}
