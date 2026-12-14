import { useEffect, useMemo, useState } from "react";
import type { MentionHit, MentionKind } from "../../../types/workbench";
import { indexMentionLabels, mediaHits, mentionFilter, type ParsedMention } from "./agent-mentions";
import { chatLabel } from "./agent-summary";
import { fileName, projectKey } from "./paths";
import { useAgents } from "./stores/agents";
import { activeTabOf, useEditor, type Tab } from "./stores/editor";
import { useProjectIndex } from "./stores/project-index";
import { useProjects } from "./stores/projects";
import { mentionSearch, mentionSearchProjects } from "./workbench-client";

export type OpenMention =
  | { kind: "file"; key: string; path: string; focused: boolean }
  | { kind: "chat"; key: string; agent: string; session: string; title: string; detail: string; focused: boolean };

export const MENTION_LIMIT = 12;

function openTabKey(tab: Tab) {
  if (tab.kind === "file" || tab.kind === "diff") return `file:${tab.path}`;
  if (tab.kind === "skill") return `skill:${tab.root}\0${tab.path}`;
  if (tab.kind === "agent") return `chat:${tab.agent}\0${tab.session}`;
  return null;
}

function collectOpenMentions(
  tabs: Record<string, Tab>,
  groups: { tabs: string[]; active: string | null }[],
  focused: Tab | null,
  titleOf: (agent: string, session: string) => string,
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
      } else if (tab.kind === "agent") {
        const title = titleOf(tab.agent, tab.session);
        items.push({ kind: "chat", key, agent: tab.agent, session: tab.session, title, detail: tab.agent, focused: isFocused });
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

export function useMentionSearch(project: string | null, mention: ParsedMention | null, visible: boolean) {
  const active = visible ? mention : null;
  const searchKind = active ? mentionSearchKind(active) : null;
  const query = active?.query ?? "";
  const media = active?.filter === "image";
  const includeOpen = Boolean(active && (!active.filter || active.filter === "open"));
  const sessions = useAgents(state => includeOpen ? state.sessions : null);
  const provider = useAgents(state => includeOpen ? state.active.agent : null);
  const tabs = useEditor(state => includeOpen ? state.tabs : null);
  const groups = useEditor(state => includeOpen ? state.groups : null);
  const group = useEditor(state => includeOpen ? state.activeGroup : null);
  const open = useMemo(() => {
    if (!tabs || !groups || group === null || !sessions) return [];
    const byName = new Map(sessions.map(session => [session.name, session]));
    return collectOpenMentions(tabs, groups, activeTabOf({ tabs, groups, activeGroup: group }), (agent, name) => {
      const listed = agent === provider ? byName.get(name) : undefined;
      return listed ? chatLabel(listed) : name || "Chat";
    });
  }, [tabs, groups, group, provider, sessions]);
  const scoreOpen = useMemo(() => indexMentionLabels(open, item => item.kind === "file"
    ? [item.path, fileName(item.path)] : [item.title, item.session, item.agent]), [open]);
  const openMentions = useMemo(() => rankOpenMentions(open, scoreOpen(query)), [open, scoreOpen, query]);
  const openFiles = useMemo(() => new Set(open.flatMap(item => item.kind === "file" ? [item.path] : [])), [open]);

  const key = project && searchKind ? projectKey(project) : null;
  const indexForProject = useProjectIndex(state => key && state.status?.project === key ? state.status : null);
  const indexReady = Boolean(indexForProject?.ready);
  const projectPath = project ? projectKey(project) : null;
  const multiProject = useProjects(state => Boolean(projectPath && (
    (state.allProjectsPath && projectKey(state.allProjectsPath) === projectPath) ||
    state.groups.some(group => state.groupPaths[group.id] && projectKey(state.groupPaths[group.id]) === projectPath)
  )));
  const request = useMemo(() => project && indexReady && searchKind
    ? { project, query, kind: searchKind, media, multi: multiProject } : null,
    [project, indexReady, searchKind, query, media, multiProject]);
  const [result, setResult] = useState<{ request: typeof request; hits: MentionHit[] } | null>(null);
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
        : mentionSearch(project, query, kind, limit, useEditor.getState().recent.slice(0, 20));
      void search.then(hits => {
        if (!cancelled) setResult({ request, hits: media ? mediaHits(hits, MENTION_LIMIT) : hits });
      }).catch(() => {
        if (!cancelled) setResult(null);
      });
    }, request.query ? 40 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request]);

  // Ignore old hits immediately, including the render before effect cleanup.
  const hits = result && result.request === request ? result.hits : empty;
  return { openMentions, openFiles, hits, searchKind, indexReady, indexForProject, multiProject };
}
