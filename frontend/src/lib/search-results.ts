import type { SearchHit } from "../../../types/workbench";

export type FileHits = {
  key: string;
  project: string;
  path: string;
  hits: SearchHit[];
  matches: number;
};

// Publish immutable snapshots once per frame. Only files touched in this
// frame need a new hits array. A later batch can continue the same file.
export function searchResults(publish: (files: FileHits[]) => void) {
  const files = new Map<string, FileHits>();
  const changed = new Set<string>();
  let frame: number | undefined;
  let previous: FileHits[] | undefined;

  function flush() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (previous) {
      // Parallel searches can return files in a different order on every save.
      const ordered: FileHits[] = [];
      for (const { key } of previous) {
        const file = files.get(key);
        if (file) ordered.push(file);
      }
      const known = new Set(previous.map(file => file.key));
      for (const file of files.values()) if (!known.has(file.key)) ordered.push(file);
      previous = undefined;
      changed.clear();
      publish(ordered);
      return;
    }
    if (!changed.size) return;
    changed.clear();
    publish([...files.values()]);
  }

  function append(hits: SearchHit[], project: string | null) {
    for (const hit of hits) {
      const key = hit.project ? hit.project + "\0" + hit.path : hit.path;
      let file = files.get(key);
      if (!file || !changed.has(key)) {
        file = file ? { ...file, hits: file.hits.slice() }
          : { key, project: hit.project ?? project ?? "", path: hit.path, hits: [], matches: 0 };
        files.set(key, file);
        changed.add(key);
      }
      file.hits.push(hit);
      file.matches += Math.max(1, hit.ranges.length);
    }
    if (!previous && changed.size && frame === undefined) frame = requestAnimationFrame(flush);
  }

  function reset(keepVisible?: FileHits[]) {
    previous = keepVisible;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    files.clear();
    changed.clear();
  }

  return { append, flush, reset };
}
