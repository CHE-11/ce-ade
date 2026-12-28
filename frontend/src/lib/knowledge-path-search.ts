import type { MentionHit, MentionKind } from "../../../types/workbench";
import { agentPathBlocked } from "./agent-client";
import { listDirectory, searchDirectory } from "./git-client";
import { fileName } from "./paths";
import { mentionSearch } from "./workbench-client";

/** The project index infers folders from files, so it misses empty folders and unindexed vault entries. */
export async function vaultMentionSearch(root: string, query: string, kind: MentionKind, limit: number, recent: string[]) {
  const hits = await mentionSearch(root, query, kind, limit, recent);
  const path = query.trim().replaceAll("\\", "/");
  const slash = path.lastIndexOf("/");
  const parent = slash < 0 ? "" : path.slice(0, slash);
  const name = path.slice(slash + 1).toLowerCase();
  if (name && hits.some(hit => hit.path.toLowerCase() === path.toLowerCase())) return hits;
  // Avoid a recursive directory search while ordinary indexed suggestions match.
  if (slash < 0 && name && hits.some(hit => fileName(hit.path).toLowerCase().includes(name))) return hits;

  const entries = slash >= 0 || !name
    ? await listDirectory(root, parent).catch(() => [])
    : await searchDirectory(root, name).then(result => result.entries, () => []);
  const indexed = new Set(hits.map(hit => hit.path));
  const candidates = entries.filter(entry =>
    (kind === "all" || (entry.kind === "folder") === (kind === "folders")) &&
    entry.name.toLowerCase().includes(name) && !indexed.has(entry.relativePath) &&
    !entry.relativePath.split("/").includes(".git"),
  );
  candidates.sort((a, b) => Number(b.name.toLowerCase() === name) - Number(a.name.toLowerCase() === name));
  // Directory listings don't apply the agent's ignore rules. Check only a bounded page of matches.
  const extra: MentionHit[] = [];
  const page = candidates.slice(0, Math.min(limit, 12));
  const blocked = await Promise.all(page.map(entry => agentPathBlocked(root, entry.relativePath)));
  page.forEach((entry, i) => {
    if (!blocked[i]) extra.push({ path: entry.relativePath, folder: entry.kind === "folder", indices: [], score: 0 });
  });
  if (!path) return [...hits, ...extra];
  return [...extra, ...hits].slice(0, limit);
}
