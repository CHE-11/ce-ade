import { watchProject, unwatchProject } from "./workbench-client";
import { projectKey } from "./paths";

const watches = new Map<string, { users: number; operation: Promise<void> }>();

export function acquireProjectWatch(project: string) {
  const key = projectKey(project);
  let entry = watches.get(key);
  if (!entry) {
    entry = { users: 0, operation: Promise.resolve() };
    watches.set(key, entry);
  }
  const watch = entry;
  if (watch.users === 0) watch.operation = watch.operation.catch(() => undefined).then(() => watchProject(project));
  watch.users += 1;
  let released = false;
  return {
    ready: watch.operation,
    release() {
      if (released) return;
      released = true;
      watch.users -= 1;
      if (watch.users !== 0) return;
      watch.operation = watch.operation.catch(() => undefined).then(() => unwatchProject(project));
      const cleanup = watch.operation;
      void cleanup.catch(() => undefined).then(() => {
        if (watch.users === 0 && watch.operation === cleanup) watches.delete(key);
      });
    },
  };
}
