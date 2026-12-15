import type { Project } from "../../../types/git";
import type { QuickOpenHit } from "../../../types/workbench";
import type { acquireProjectWatch } from "./project-watch";
import type { indexProject, quickOpen } from "./workbench-client";

const limit = 60;
export type DeepHit = QuickOpenHit & { owner: Project; folder?: boolean };

export function createDeepSearch(projects: readonly Project[], watch: typeof acquireProjectWatch, index: typeof indexProject, search: typeof quickOpen) {
  const roots = projects.filter((item) => item.localPath && item.path);
  const leases = new Map<string, ReturnType<typeof watch>>();
  // Share four workers across successive queries, including slow initial indexing.
  const workers = Array.from({ length: Math.min(4, roots.length) }, () => Promise.resolve());

  return {
    async find(query: string, signal: AbortSignal) {
      const hits: DeepHit[] = [];
      let next = 0;
      let failed = 0;
      async function worker() {
        while (!signal.aborted && next < roots.length) {
          const owner = roots[next++];
          try {
            const lease = leases.get(owner.path) ?? watch(owner.path);
            leases.set(owner.path, lease);
            await lease.ready;
            if (signal.aborted) return;
            if (!(await index(owner.path)).ready) {
              failed++;
              continue;
            }
            if (signal.aborted) return;
            const matches = await search(owner.path, query, limit, []);
            for (const match of matches) hits.push({ ...match, owner });
          } catch {
            failed++;
          }
        }
      }
      await Promise.all(workers.map((previous, i) => (workers[i] = previous.then(worker))));
      hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.owner.id.localeCompare(b.owner.id));
      return { hits: hits.slice(0, limit), failed, total: roots.length };
    },
    close() {
      for (const lease of leases.values()) lease.release();
      leases.clear();
    },
  };
}
