import { useEffect, useMemo, useState } from "react";
import type { MentionHit } from "../../../../types/workbench";
import { localScore, mediaHits, rankPaths, suggestFilters, type ParsedMention } from "@/lib/agent-mentions";
import type { SlashCommand } from "@/lib/agent-slash";
import { matchesSpacedQuery } from "@/lib/knowledge-mentions";
import { MENTION_LIMIT } from "@/lib/use-mention-search";
import { indexProject, mentionSearch } from "@/lib/workbench-client";
import type { MentionItem } from "../Agent/AgentComposerSuggestions";

function pathItem(hit: MentionHit): MentionItem {
  return { kind: "path", key: `${hit.folder ? "folder" : "file"}:${hit.path}`, hit };
}

function skillItem(command: SlashCommand): MentionItem {
  return { kind: "skill", key: `skill:${command.skillId ?? command.id}`, command };
}

const NO_HITS: MentionHit[] = [];

/** `@` choices for the vault chat. The vault can differ from the editor's project, so this searches the vault's own index. */
export function useKnowledgeMentionItems(
  root: string, mention: ParsedMention | null, visible: boolean, commands: SlashCommand[],
  openPaths: string[], onError: (message: string) => void, vaultSearch?: typeof mentionSearch,
) {
  const query = mention?.query ?? "";
  const filter = mention?.filter ?? null;
  const search = Boolean(root && visible && mention && filter !== "skill" && filter !== "open");
  const request = useMemo(() => search ? { root, query, filter } : null, [search, root, query, filter]);
  const [result, setResult] = useState<{ request: typeof request; hits: MentionHit[] } | null>(null);

  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    let current = true;
    const timer = window.setTimeout(() => {
      const media = request.filter === "image";
      const kind = request.filter === "dir" ? "folders" : request.filter ? "files" : "all";
      const searchPaths = vaultSearch ?? mentionSearch;
      // Returns at once when the vault is already indexed.
      void indexProject(request.root)
        .then(() => current ? searchPaths(request.root, request.query, kind, media ? 500 : MENTION_LIMIT, openPaths) : NO_HITS)
        .then(hits => { if (current) setResult({ request, hits: media ? mediaHits(hits, MENTION_LIMIT) : hits }); })
        .catch(reason => {
          if (!current) return;
          setResult({ request, hits: NO_HITS });
          onError("Could not search the vault. " + String(reason));
        });
    }, request.query ? (vaultSearch ? 140 : 40) : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [request, openPaths, onError, vaultSearch]);

  const settled = !request || result?.request === request;
  // Ignore old hits so Enter cannot pick a row from the previous query.
  const hits = result && result.request === request ? result.hits : NO_HITS;
  const items = useMemo<MentionItem[]>(() => {
    if (!mention) return [];
    const open = rankPaths(openPaths.filter(path => matchesSpacedQuery(path, query)), query, MENTION_LIMIT).map(pathItem);
    if (filter === "open") return open;
    const skills = !filter || filter === "skill"
      ? commands
        .filter(command => matchesSpacedQuery(command.label, query))
        .map(command => ({ command, score: Math.max(localScore(command.id, query) ?? -1, localScore(command.label, query) ?? -1) }))
        .filter(({ score }) => score >= 0)
        .sort((left, right) => right.score - left.score)
        .map(({ command }) => command)
      : [];
    if (filter === "skill") return skills.map(skillItem);
    const found = hits.filter(hit => matchesSpacedQuery(hit.path, query));
    // Vault matches keep their rank so an exact folder can precede files inside it.
    if (!vaultSearch) found.sort((a, b) => Number(a.folder) - Number(b.folder));
    if (filter) return found.map(pathItem);
    const opened = new Set(openPaths);
    const filters = suggestFilters(query).filter(item => item.id !== "recent")
      .map((item): MentionItem => ({ kind: "filter", key: `filter:${item.id}`, filter: item }));
    // Files and folders come first unless the query starts a skill's name, so a long skill list cannot hide them.
    const prefix = query.trim().toLowerCase();
    const starts = (command: SlashCommand) => Boolean(prefix) && (command.id.startsWith(prefix) || command.label.toLowerCase().startsWith(prefix));
    return [
      ...skills.filter(starts).map(skillItem),
      ...open,
      ...found.filter(hit => !opened.has(hit.path)).map(pathItem),
      ...skills.filter(command => !starts(command)).map(skillItem),
      ...filters,
    ];
  }, [mention, query, filter, commands, openPaths, hits, vaultSearch]);
  return { items, searching: !settled };
}
