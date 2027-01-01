import { useEffect, useMemo, useState } from "react";
import type { MentionHit, MentionKind } from "../../../types/workbench";
import { indexMentionLabels, mediaHits, mentionFilter, type ParsedMention } from "./agent-mentions";
import { fileName, projectKey } from "./paths";
import { activeTabOf, useEditor, type Tab } from "./stores/editor";
import { useProjectIndex } from "./stores/project-index";
import { useProjects } from "./stores/projects";
import { acquireProjectWatch } from "./project-watch";
import { indexProject, mentionSearch, mentionSearchProjects } from "./workbench-client";

export type OpenMention = { kind: "file"; key: string; path: string; focused: boolean };

export const MENTION_LIMIT = 12;

function openTabKey(tab: Tab) {
  if (tab.kind === "file" || tab.kind === "diff") return `file:${tab.path}`;
  if (tab.kind === "skill") return `skill:${tab.root}\0${tab.path}`;
  return null;
}

function collectOpenMentions(
  tabs: Record<string, Tab>,
  groups: { tabs: string[]; active: string | null }[],
  focused: Tab | null,
): OpenMention[] {
  const focusedKey = focused ? openTabKey(focused) : null;
  const seen = new Set<string>();
  const items: OpenMention[] = [];
  for (const group of groups) {
    for (const id of group.tabs) {
      const tab = tabs[id];
      if (!tab) continue;
      const key = openTabKey(tab);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const isFocused = key === focusedKey;
      if (tab.kind === "file" || tab.kind === "diff" || tab.kind === "skill") {
        items.push({ kind: "file", key, path: tab.path, focused: isFocused });
      }
    }
  }
  return items;
}

function rankOpenMentions(items: OpenMention[], scores: (number | null)[]) {
  const ranked: { item: OpenMention; score: number; order: number }[] = [];
  items.forEach((item, order) => {
    const score = scores[order];
    if (score == null) return;
    ranked.push({ item, score, order });
  });
  ranked.sort((left, right) => right.score - left.score || Number(right.item.focused) - Number(left.item.focused) || left.order - right.order);
  return ranked.map(({ item }) => item);
}

function mentionSearchKind(mention: ParsedMention): MentionKind | null {
  if (!mention.filter) return "all";
  if (mention.filter === "image") return "files";
  return mentionFilter(mention.filter).kind ?? null;
}

const empty: MentionHit[] = [];

// Chat roots have their own native indexes, independent of the active editor project.
function useChatIndex(root: string | null, searching: boolean) {
  const [result, setResult] = useState<{ root: string; ready: boolean } | null>(null);
  useEffect(() => {
    if (!root) {
      setResult(null);
      return;
    }
    // Releasing the last watcher invalidates the index. Keep it between mentions
    // while this composer is visible, but only build the index on demand.
    const watch = acquireProjectWatch(root);
    if (!searching) {
      setResult(null);
      return watch.release;
    }
    let current = true;
    void watch.ready.then(async () => {
      if (!current) return;
      const { ready } = await indexProject(root);
      if (current) setResult({ root, ready });
    }).catch(() => { if (current) setResult({ root, ready: false }); });
    return () => { current = false; watch.release(); };
  }, [root, searching]);
  return result?.root === root ? result : null;
}

export function useMentionSearch(project: string | null, mention: ParsedMention | null, visible: boolean,
  scope: "editor" | "chat" | "local" = "editor") {
  const active = visible ? mention : null;
  const kind = active ? mentionSearchKind(active) : null;
  const searchKind = scope === "chat" && kind ? "files" : kind;
  const raw = active?.query ?? "";
  const query = scope === "chat" ? raw.replace(/^files[\\/]/i, "") : raw;
  const media = active?.filter === "image";
  const includeOpen = Boolean(scope !== "chat" && active && (!active.filter || active.filter === "open"));
  const tabs = useEditor(state => includeOpen ? state.tabs : null);
  const groups = useEditor(state => includeOpen ? state.groups : null);
  const group = useEditor(state => includeOpen ? state.activeGroup : null);
  const open = useMemo(() => {
    if (!tabs || !groups || group === null) return [];
    return collectOpenMentions(tabs, groups, activeTabOf({ tabs, groups, activeGroup: group }));
  }, [tabs, groups, group]);
  const scoreOpen = useMemo(() => indexMentionLabels(open, item => [item.path, fileName(item.path)]), [open]);
  const openMentions = useMemo(() => rankOpenMentions(open, scoreOpen(query)), [open, scoreOpen, query]);
  const openFiles = useMemo(() => new Set(open.map(item => item.path)), [open]);

  const key = project && searchKind ? projectKey(project) : null;
  const indexForProject = useProjectIndex(state => key && state.status?.project === key ? state.status : null);
  const chatIndex = useChatIndex(scope !== "editor" && visible ? project : null, scope !== "editor" && Boolean(searchKind));
  const indexReady = scope === "editor" ? Boolean(indexForProject?.ready) : Boolean(chatIndex?.ready);
  const projectPath = project ? projectKey(project) : null;
  const multiProject = useProjects(state => Boolean(scope === "editor" && projectPath && (
    (state.allProjectsPath && projectKey(state.allProjectsPath) === projectPath) ||
    state.groups.some(group => state.groupPaths[group.id] && projectKey(state.groupPaths[group.id]) === projectPath)
  )));
  const request = useMemo(() => project && indexReady && searchKind
    ? { project, query, kind: searchKind, media, multi: multiProject, scope } : null,
    [project, indexReady, searchKind, query, media, multiProject, scope]);
  const [result, setResult] = useState<{ request: typeof request; hits: MentionHit[]; failed?: boolean } | null>(null);
  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const { project, query, kind, media, multi } = request;
      const limit = media ? 500 : MENTION_LIMIT;
      const search = multi ? mentionSearchProjects(project, query, kind, limit)
        : mentionSearch(project, query, kind, limit, scope === "editor" ? useEditor.getState().recent.slice(0, 20) : []);
      void search.then(hits => {
        if (cancelled) return;
        const matches = media ? mediaHits(hits, MENTION_LIMIT) : hits;
        const prefix = "files/";
        setResult({ request, hits: scope === "chat" ? matches.filter(hit => !hit.folder).map(hit => ({
          ...hit, path: prefix + hit.path, indices: hit.indices.map(i => i + prefix.length),
        })) : matches });
      }).catch(() => {
        if (!cancelled) setResult({ request, hits: empty, failed: true });
      });
    }, request.query ? 40 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request]);

  // Ignore old hits immediately, including the render before effect cleanup.
  const current = result?.request === request ? result : null;
  const failed = chatIndex?.ready === false || Boolean(current?.failed);
  const pending = Boolean(project && searchKind && !failed && !current);
  return { openMentions, openFiles, hits: current?.hits ?? empty, searchKind, indexReady, indexForProject, multiProject, pending, failed };
}
