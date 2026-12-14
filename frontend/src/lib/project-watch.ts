import { watchProject, unwatchProject } from "./workbench-client";
import { projectKey } from "./paths";

type Watch = { users: number; generation: number; ready?: Promise<void>; closing?: Promise<void> };
const watches = new Map<string, Watch>();

export function acquireProjectWatch(project: string) {
  const key = projectKey(project);
  let entry = watches.get(key);
  if (!entry) {
    entry = { users: 0, generation: 0 };
    watches.set(key, entry);
  }
  const watch = entry;
  if (!watch.ready) {
    const ready = Promise.resolve(watch.closing).then(() => watchProject(project));
    watch.ready = ready;
    void ready.catch(() => {
      if (watch.ready === ready) watch.ready = undefined;
    });
  }
  watch.users += 1;
  watch.generation++;
  let released = false;
  return {
    ready: watch.ready,
    release() {
      if (released) return;
      released = true;
      watch.users -= 1;
      if (watch.users !== 0) return;
      const generation = watch.generation;
      // React replaces workspace effects synchronously. Keep surviving roots
      // attached across that handoff so their native indexes stay valid.
      void Promise.resolve().then(() => {
        if (watch.generation !== generation) return;
        if (!watch.ready) {
          if (!watch.closing) watches.delete(key);
          return;
        }
        const active = watch.ready;
        watch.ready = undefined;
        const closing = active.then(() => unwatchProject(project)).catch(() => undefined);
        watch.closing = closing;
        void closing.then(() => {
          if (watch.closing !== closing) return;
          watch.closing = undefined;
          if (!watch.users && !watch.ready) watches.delete(key);
        });
      });
    },
  };
}

/** Continue after individual root failures and stop claiming work on a switch. */
export async function indexWatchedRoots<T>(
  roots: readonly string[], current: () => boolean, index: (root: string) => Promise<T>,
) {
  const indexed: T[] = [];
  const errors: unknown[] = [];
  let cursor = 0;
  const worker = async () => {
    while (current() && cursor < roots.length) {
      const root = roots[cursor++];
      try { indexed.push(await index(root)); }
      catch (error) { errors.push(error); }
    }
  };
  await Promise.all([worker(), worker()]);
  return { indexed, errors };
}
