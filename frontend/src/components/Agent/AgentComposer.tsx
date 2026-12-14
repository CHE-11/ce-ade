import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ArrowUp, AtSign, Bot, Brain, Bug, Check, CheckSquare, Film, GripVertical, Library, List, ListOrdered, ListPlus, ListTree, Loader2, MessageCircle, MousePointerClick, Paperclip, Pencil, Shield, Square, Users, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AgentModelGroup, AgentModelQuote, AgentPermissionMode, SessionModelCatalog, ThinkingMode } from "../../../../types/git";
import type { MentionHit, MentionKind } from "../../../../types/workbench";
import { clipboardMediaFiles, mediaFromFile, mediaFromPath, mediaInfo, pickMediaPaths, releasePreview, type AgentMedia } from "../../lib/agent-media";
import type { AgentContext } from "../../lib/agent-context";
import { chatMentionToken, contextMentionToken, displayMentions, formatChatTranscript, localScore, mediaHits, mentionFilter, mentionSpans, openMentionScore, parseMention, rankPaths, suggestFilters, type MentionFilter, type ParsedMention } from "../../lib/agent-mentions";
import { chatLabel } from "../../lib/agent-summary";
import { advertisedModelsFor, defaultThinking, quotesForAdvertised, THINKING_LEVELS } from "../../lib/agent-models";
import { AGENT_PERMISSIONS } from "../../lib/agent-security";
import { filterSlashCommands, slashCommands, type SlashCommand } from "../../lib/agent-slash";
import { nextWorkMode, WORK_MODES, type WorkModeId } from "../../lib/agent-work-modes";
import { backspaceEmptyListMarker, continueListOnEnter, indentListOnTab, toggleListOnLine } from "../../lib/composer-lists";
import { cn } from "../../lib/cn";
import { agentAdvertisedModels, listAgentModels } from "../../lib/git-client";
import { useOnline } from "../../lib/use-online";
import { fileName, joinPath, projectKey } from "../../lib/paths";
import { useShallow } from "zustand/react/shallow";
import { sessionKey, useAgents, type SessionState } from "../../lib/stores/agents";
import { useLayout } from "../../lib/stores/layout";
import { useSentSkillCount, useSkills } from "../../lib/stores/skills";
import { activeTabOf, useEditor, type Tab } from "../../lib/stores/editor";
import { workspaceProjects } from "../../lib/stores/projects";
import { indexingLabel, useProjectIndex } from "../../lib/stores/project-index";
import { usePathDragComposer } from "../../lib/path-drag";
import { useTabComposerOver } from "../../lib/tab-drag";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";
import { mentionSearch, mentionSearchProjects } from "../../lib/workbench-client";
import { readState, writeState } from "../../lib/workspace-state";
import { dragHas, isPathDrag, readPathDrag } from "../../lib/workbench-drag";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { ComposerInput, type ComposerInputHandle } from "./ComposerInput";
import { FileIcon } from "../Editor/FileIcon";
import { planFileName } from "../../lib/agent-plan";
import { AgentPlan } from "./AgentPlan";
import { ModelCombobox } from "../Settings/ModelCombobox";

const WORK_MODE_COLORS: Record<WorkModeId, string> = {
  plan: "text-yellow-400",
  ask: "text-green-400",
  agent: "text-purple-400",
  debug: "text-orange-400",
  swarm: "text-red-400",
};

const EMPTY_CONTEXT: AgentContext[] = [];
const EMPTY_MEDIA: AgentMedia[] = [];

const MODEL_CACHE_TTL_MS = 60_000;
let cachedModelGroups: { at: number; groups: AgentModelGroup[] } | null = null;
let cachedAdvertised: { at: number; sessions: SessionModelCatalog[] } | null = null;
let inflightModelGroups: Promise<AgentModelGroup[] | null> | null = null;
let inflightAdvertised: Promise<SessionModelCatalog[] | null> | null = null;

function readModelCatalogCached(agent: string): AgentModelQuote[] | null {
  const storeCatalog = useAgentCatalog.getState().catalog;
  if (storeCatalog[agent]) return storeCatalog[agent];
  if (cachedModelGroups && Date.now() - cachedModelGroups.at < MODEL_CACHE_TTL_MS) {
    return cachedModelGroups.groups.find((group) => group.agent === agent)?.models ?? [];
  }
  return null;
}

function readAdvertisedCached(): SessionModelCatalog[] | null {
  const storeAdvertised = useAgentCatalog.getState().advertised;
  if (storeAdvertised) return storeAdvertised;
  if (cachedAdvertised && Date.now() - cachedAdvertised.at < MODEL_CACHE_TTL_MS) {
    return cachedAdvertised.sessions;
  }
  return null;
}

function loadModelGroupsShared() {
  if (cachedModelGroups && Date.now() - cachedModelGroups.at < MODEL_CACHE_TTL_MS) {
    return Promise.resolve(cachedModelGroups.groups);
  }
  if (!inflightModelGroups) {
    inflightModelGroups = listAgentModels(false)
      .then((groups) => {
        cachedModelGroups = { at: Date.now(), groups };
        return groups;
      })
      .finally(() => {
        inflightModelGroups = null;
      });
  }
  return inflightModelGroups;
}

function loadAdvertisedShared() {
  if (cachedAdvertised && Date.now() - cachedAdvertised.at < MODEL_CACHE_TTL_MS) {
    return Promise.resolve(cachedAdvertised.sessions);
  }
  if (!inflightAdvertised) {
    inflightAdvertised = agentAdvertisedModels()
      .then((sessions) => {
        cachedAdvertised = { at: Date.now(), sessions };
        return sessions;
      })
      .catch(() => null)
      .finally(() => {
        inflightAdvertised = null;
      });
  }
  return inflightAdvertised;
}

const MemoModelCombobox = memo(ModelCombobox);

type Props = {
  project: string | null;
  session: SessionState | null;
  disabled: boolean;
  focusNonce: number;
  visible?: boolean;
  /** Prefix so a docked chat and an editor chat can be mounted together. */
  /** Prefix so a docked chat and an editor chat can be mounted together. */
  scope?: string;
};

type Slash = { start: number; query: string };

type MentionItem =
  | { kind: "filter"; key: string; filter: MentionFilter }
  | { kind: "path"; key: string; hit: MentionHit }
  | { kind: "skill"; key: string; command: SlashCommand }
  | { kind: "chat"; key: string; agent: string; session: string; title: string; detail: string };

type OpenMention =
  | { kind: "file"; key: string; path: string; focused: boolean }
  | { kind: "chat"; key: string; agent: string; session: string; title: string; detail: string; focused: boolean };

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
      if (tab.kind === "file" || tab.kind === "diff") {
        items.push({ kind: "file", key, path: tab.path, focused: isFocused });
      } else if (tab.kind === "skill") {
        items.push({ kind: "file", key, path: tab.path, focused: isFocused });
      } else if (tab.kind === "agent") {
        const title = titleOf(tab.agent, tab.session);
        items.push({ kind: "chat", key, agent: tab.agent, session: tab.session, title, detail: tab.agent, focused: isFocused });
      }
    }
  }
  return items;
}

function rankOpenMentions(items: OpenMention[], query: string) {
  const ranked: { item: OpenMention; score: number; order: number }[] = [];
  items.forEach((item, order) => {
    const labels = item.kind === "file" ? [item.path, fileName(item.path)] : [item.title, item.session, item.agent];
    const score = openMentionScore(labels, query);
    if (score == null) return;
    ranked.push({ item, score, order });
  });
  if (!query.trim()) {
    ranked.sort((left, right) => Number(right.item.focused) - Number(left.item.focused) || left.order - right.order);
  } else {
    ranked.sort((left, right) => right.score - left.score || Number(right.item.focused) - Number(left.item.focused) || left.order - right.order);
  }
  return ranked.map(({ item }) => item);
}

function openMentionItem(item: OpenMention): MentionItem {
  if (item.kind === "chat") return { kind: "chat", key: item.key, agent: item.agent, session: item.session, title: item.title, detail: item.detail };
  return pathItem({ path: item.path, score: 0, indices: [], folder: false });
}

const MENTION_LIMIT = 12;

function pathItem(hit: MentionHit): MentionItem {
  return { kind: "path", key: `${hit.folder ? "folder" : "file"}:${hit.path}`, hit };
}

/** Index kind for a mention, or null when the list comes from editor or skill state. */
function mentionSearchKind(mention: ParsedMention): MentionKind | null {
  if (!mention.filter) return "all";
  if (mention.filter === "image") return "files";
  return mentionFilter(mention.filter).kind ?? null;
}

function composerDraftKey(project: string, agent: string, name: string) {
  return `agent-draft:${project}\0${agent}\0${name}`;
}

function readDraft(key: string) {
  const value = readState<unknown>(key, "");
  return typeof value === "string" ? value : "";
}

function dropRemovedMentionContext(previous: string, next: string, target?: { agent: string; session: string }) {
  if (!previous.includes("@") || previous === next) return;
  const leftover = mentionSpans(next).map((span) => span.token);
  const removed: string[] = [];
  for (const span of mentionSpans(previous)) {
    const index = leftover.indexOf(span.token);
    if (index >= 0) {
      leftover.splice(index, 1);
      continue;
    }
    removed.push(span.token);
  }
  if (removed.length === 0) return;
  const key = target ? sessionKey(target.agent, target.session) : sessionKey(useAgents.getState().active.agent, useAgents.getState().active.name);
  const context = useAgents.getState().attachments[key]?.context ?? [];
  for (const token of removed) {
    const item = context.find((entry) => contextMentionToken(entry) === token);
    if (item) useAgents.getState().removeContext(item.id, target);
  }
}

export const AgentComposer = memo(function AgentComposer({ project, session: sessionProp, disabled, focusNonce, scope = "", visible = true }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const sessionView = useAgents(
    useShallow((state) => {
      if (!sessionProp) return null;
      const current = state.states[sessionKey(sessionProp.agent, sessionProp.name)];
      if (!current) return null;
      return {
        key: current.key,
        agent: current.agent,
        name: current.name,
        recordId: current.recordId,
        running: current.running,
        queue: current.queue,
        model: current.model,
        thinking: current.thinking,
        workMode: current.workMode,
        plan: current.plan,
      };
    }),
  );
  const session = sessionView
    ? ({
        ...(sessionProp as SessionState),
        ...sessionView,
        items: sessionProp?.items ?? [],
        historyLoaded: sessionProp?.historyLoaded ?? false,
        error: sessionProp?.error ?? null,
        mode: sessionProp?.mode ?? null,
        changed: sessionProp?.changed ?? {},
      } satisfies SessionState)
    : sessionProp;
  const draftId = project && session ? composerDraftKey(project, session.agent, session.name) : null;
  const [text, setTextState] = useState(() => (draftId ? readDraft(draftId) : ""));
  const textRef = useRef(text);
  const draftIdRef = useRef(draftId);
  const draftSaveTimer = useRef<number | null>(null);
  if (draftIdRef.current === draftId) textRef.current = text;
  const flushDraft = () => {
    if (draftSaveTimer.current !== null) {
      window.clearTimeout(draftSaveTimer.current);
      draftSaveTimer.current = null;
    }
    if (draftIdRef.current) writeState(draftIdRef.current, textRef.current);
  };
  const setDraftText = (value: string) => {
    textRef.current = value;
    if (draftSaveTimer.current !== null) window.clearTimeout(draftSaveTimer.current);
    draftSaveTimer.current = window.setTimeout(flushDraft, 400);
    setTextState(value);
  };
  const [mention, setMention] = useState<ParsedMention | null>(null);
  const [slash, setSlash] = useState<Slash | null>(null);
  const [pathOver, setPathOver] = useState(false);
  const [hits, setHits] = useState<MentionHit[]>([]);
  const [selected, setSelected] = useState(0);
  const [menu, setMenu] = useState<{ kind: "permission" | "work" | "thinking" | "list"; x: number; y: number; right: number } | null>(null);
  const [quotes, setQuotes] = useState<AgentModelQuote[]>(() => readModelCatalogCached(session?.agent ?? useAgents.getState().active.agent) ?? []);
  const [advertised, setAdvertised] = useState<SessionModelCatalog[] | null>(() => readAdvertisedCached());
  const [modelsLoading, setModelsLoading] = useState(() => readModelCatalogCached(session?.agent ?? useAgents.getState().active.agent) === null && readAdvertisedCached() === null);
  // initialized above
  // initialized above
  const online = useOnline();
  const [modelsError, setModelsError] = useState<string | null>(null);
  const inputRef = useRef<ComposerInputHandle>(null);
  const mentionRef = useRef<ParsedMention | null>(null);
  const osDropAt = useRef(0);
  const projectRef = useRef(project);
  const rememberPathsRef = useRef<(paths: string[], loose: boolean) => void | Promise<void>>(() => undefined);
  projectRef.current = project;
  const target = useMemo(() => (session ? { agent: session.agent, session: session.name } : undefined), [session?.agent, session?.name]);
  const attachments = useAgents((state) => session ? state.attachments[session.key] : undefined);
  const context = attachments?.context ?? EMPTY_CONTEXT;
  const mentionedTokens = useMemo(() => new Set(mentionSpans(text).map((span) => span.token)), [text]);
  const visibleContext = useMemo(
    () => context.filter((item) => {
      const token = contextMentionToken(item);
      return token == null || !mentionedTokens.has(token);
    }),
    [context, mentionedTokens],
  );
  const media = attachments?.media ?? EMPTY_MEDIA;
  const notice = useAgents((state) => state.notice);
  const activeAgent = useAgents((state) => state.active.agent);
  const agent = session?.agent ?? activeAgent;
  const setModel = useCallback((next: string) => {
    void useAgents.getState().setModel(next, target);
  }, [target]);
  const agentSettings = useSettings((state) => state.agents);
  const chatSettings = useSettings((state) => state.chat);
  const submitHint = chatSettings.sendKey === "ctrl-enter" ? "Ctrl+Enter" : "Enter";
  // Read editor tab state lazily when mention is open rather than re-rendering on every tab switch.



  const agentSessions = useAgents((state) => state.sessions);
  const agentActiveName = useAgents((state) => state.active.agent);
  const indexStatus = useProjectIndex((state) => state.status);
  const multiProject = Boolean(project && workspaceProjects(project));
  const indexForProject = project && indexStatus?.project === projectKey(project) ? indexStatus : null;
  const indexReady = Boolean(indexForProject?.ready);
  const running = Boolean(session?.running);
  const permission = AGENT_PERMISSIONS.find((item) => item.mode === agentSettings.permissionMode) ?? AGENT_PERMISSIONS[1];
  const model = session?.model ?? agentSettings.models[agent] ?? "";
  const accessible = useMemo(
    () => (advertised == null ? null : advertisedModelsFor(advertised, agent, session ? { name: session.name, cwd: project } : undefined)),
    [advertised, agent, session?.name, project],
  );
  const hiddenModels = agentSettings.hiddenModels?.[agent];
  const catalog = useMemo(() => {
    if (modelsLoading) return [];
    const offered = quotesForAdvertised(quotes, accessible);
    if (!hiddenModels?.length) return offered;
    const hidden = new Set(hiddenModels);
    return offered.filter((item) => item.id === model || !hidden.has(item.id));
  }, [modelsLoading, quotes, accessible, hiddenModels, model]);
  const modelUnavailable = Boolean(model && accessible && !accessible.some((item) => item.id === model));
  const savedThinking = defaultThinking(agentSettings, agent, model);
  const savedThinkingLevel = savedThinking ? THINKING_LEVELS.find((level) => level.id === savedThinking) : undefined;
  const thinkingOverride = session?.thinking ?? null;
  const thinkingValue = thinkingOverride ?? savedThinking;
  const thinking = thinkingValue ? THINKING_LEVELS.find((level) => level.id === thinkingValue) : undefined;
  const workMode = session?.workMode ?? "agent";
  const sentSkills = useSentSkillCount();
  const skills = useSkills((state) => state.skills);
  const allSlashCommands = useMemo(() => slashCommands(skills), [skills]);
  const slashQuery = slash?.query ?? null;
  const slashHits = useMemo(() => (slashQuery == null ? [] : filterSlashCommands(allSlashCommands, slashQuery)), [allSlashCommands, slashQuery]);
  const openMentions = useMemo(() => {
    if (!mention) return [];
    const ed = useEditor.getState();
    const focused = activeTabOf({ groups: ed.groups, activeGroup: ed.activeGroup, tabs: ed.tabs });
    return collectOpenMentions(ed.tabs, ed.groups, focused, (agentName, sessionName) => {
      if (agentName === agentActiveName) {
        const listed = agentSessions.find((item) => item.name === sessionName);
        if (listed) return chatLabel(listed);
      }
      return sessionName || "Chat";
    });
  }, [mention, agentSessions, agentActiveName]);
  const searchKind = mention ? mentionSearchKind(mention) : null;
  const mentionItems = useMemo<MentionItem[]>(() => {
    if (!mention) return [];
    const filters: MentionItem[] = mention.filter ? [] : suggestFilters(mention.query).map((filter) => ({ kind: "filter", key: `filter:${filter.id}`, filter }));
    if (mention.filter === "open") return rankOpenMentions(openMentions, mention.query).map(openMentionItem);
    if (mention.filter === "recent") return rankPaths(useEditor.getState().recent, mention.query, MENTION_LIMIT).map(pathItem);
    if (mention.filter === "skill") {
      const ranked: { command: SlashCommand; score: number }[] = [];
      for (const command of allSlashCommands) {
        if (command.kind !== "skill") continue;
        const score = Math.max(localScore(command.id, mention.query) ?? -1, localScore(command.label, mention.query) ?? -1);
        if (score >= 0) ranked.push({ command, score });
      }
      ranked.sort((left, right) => right.score - left.score);
      return ranked.slice(0, MENTION_LIMIT).map(({ command }) => ({ kind: "skill", key: `skill:${command.skillId ?? command.id}`, command }));
    }
    if (mention.filter) {
      const files = hits.filter((hit) => !hit.folder).map(pathItem);
      const folders = hits.filter((hit) => hit.folder).map(pathItem);
      return [...files, ...folders, ...filters];
    }
    const openItems = rankOpenMentions(openMentions, mention.query).map(openMentionItem);
    const openFiles = new Set(openMentions.flatMap((item) => (item.kind === "file" ? [item.path] : [])));
    const files = hits.filter((hit) => !hit.folder && !openFiles.has(hit.path)).map(pathItem);
    const folders = hits.filter((hit) => hit.folder).map(pathItem);
    const openFilesFirst = openItems.filter((item) => item.kind === "path");
    const chats = openItems.filter((item) => item.kind === "chat");
    return [...openFilesFirst, ...files, ...folders, ...chats, ...filters];
  }, [mention, hits, openMentions, allSlashCommands]);
  const mentionIndexing = Boolean(mention && searchKind && !indexReady);
  const mentionLocal = Boolean(mention && !searchKind);
  const work = WORK_MODES.find((item) => item.id === workMode) ?? WORK_MODES[1];
  const tabOver = useTabComposerOver(sid("agent-composer"));
  const pointerOver = usePathDragComposer() === sid("agent-composer");

  useLayoutEffect(() => {
    if (draftIdRef.current !== draftId) {
      const next = draftId ? readDraft(draftId) : "";
      draftIdRef.current = draftId;
      textRef.current = next;
      setTextState(next);
      mentionRef.current = null;
      setMention(null);
      setSlash(null);
    }
    return () => {
      flushDraft();
    };
  }, [draftId]);

  useEffect(() => {
    let cancelled = false;
    const cachedQuotes = readModelCatalogCached(agent);
    const cachedAdv = readAdvertisedCached();
    if (cachedQuotes && cachedAdv) {
      setQuotes(cachedQuotes);
      setAdvertised(cachedAdv);
      setModelsLoading(false);
      setModelsError(null);
      return;
    }
    setModelsLoading(true);
    setModelsError(null);
    const catalogPromise: Promise<AgentModelGroup[] | null> = cachedQuotes ? Promise.resolve(null) : online ? loadModelGroupsShared() : Promise.resolve(null);
    void Promise.all([
      catalogPromise.then(
        (groups) => groups,
        (caught: unknown) => {
          if (!cancelled) {
            setQuotes([]);
            setModelsError(caught instanceof Error ? caught.message : String(caught));
          }
          return null;
        },
      ),
      cachedAdv ? Promise.resolve(cachedAdv) : loadAdvertisedShared(),
    ]).then(([groups, sessions]) => {
      if (cancelled) return;
      if (cachedQuotes) setQuotes(cachedQuotes);
      else if (groups) setQuotes(groups.find((group) => group.agent === agent)?.models ?? []);
      setAdvertised(sessions);
      setModelsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [agent, session?.name, session?.recordId, online]);

  useEffect(() => {
    if (running || !visible) return;
    if (cachedAdvertised && Date.now() - cachedAdvertised.at < MODEL_CACHE_TTL_MS) return;
    let cancelled = false;
    void loadAdvertisedShared().then((sessions) => {
      if (!cancelled && sessions) setAdvertised(sessions);
    });
    return () => {
      cancelled = true;
    };
  }, [running, visible, agent, session?.name]);

  useEffect(() => {
    if (focusNonce > 0) inputRef.current?.focus();
  }, [focusNonce]);

  const composerDraft = useAgents((state) => state.composerDraft);
  const appliedDraft = useRef(0);
  useEffect(() => {
    if (!composerDraft || !session || composerDraft.key !== session.key || composerDraft.nonce === appliedDraft.current) return;
    appliedDraft.current = composerDraft.nonce;
    setDraftText(composerDraft.text);
    inputRef.current?.focus();
  }, [composerDraft, session]);

  useEffect(() => {
    if (!visible) return;
    const rootId = sid("agent-composer");
    let unlisten: (() => void) | null = null;
    let cancel = false;
    const inside = (position: { x: number; y: number }) => {
      const node = document.getElementById(rootId);
      if (!node || node.getClientRects().length === 0) return false;
      const rect = node.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const x = position.x / scale;
      const y = position.y / scale;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "leave") {
          setPathOver(false);
          return;
        }
        const over = inside(payload.position);
        if (payload.type === "drop") {
          setPathOver(false);
          if (!over) return;
          osDropAt.current = Date.now();
          void rememberPathsRef.current(payload.paths, true);
          return;
        }
        setPathOver(over);
      })
      .then((stop) => {
        if (cancel) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [scope, visible]);

  useEffect(() => {
    if (!mention) return;
    for (const tab of Object.values(useEditor.getState().tabs)) {
      if (tab.kind === "agent") useAgents.getState().prepareSession(tab.agent, tab.session);
    }
  }, [mention]);

  useEffect(() => {
    const kind = mention ? mentionSearchKind(mention) : null;
    if (!mention || !kind || !project || !indexReady) {
      setHits([]);
      return;
    }
    const media = mention.filter === "image";
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (multiProject ? mentionSearchProjects(project, mention.query, kind, media ? 500 : MENTION_LIMIT) : mentionSearch(project, mention.query, kind, media ? 500 : MENTION_LIMIT, useEditor.getState().recent.slice(0, 20)))
        .then((result) => {
          if (!cancelled) {
            setHits(media ? mediaHits(result, MENTION_LIMIT) : result);
            setSelected(0);
          }
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        });
    }, mention.query ? 40 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mention, project, indexReady, multiProject]);

  const updateMention = (value: string, caret: number) => {
    let next = parseMention(value.slice(0, caret));
    if (next && inputRef.current?.ownsMention(next.start, next.start + next.query.length + 1)) next = null;
    const current = mentionRef.current;
    if (current?.start === next?.start && current?.query === next?.query && current?.filter === next?.filter) return;
    if (next) setSelected(0);
    mentionRef.current = next;
    setMention(next);
  };

  const updateSlash = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(^|\s)\/([^\s/]*)$/.exec(before);
    if (!match) {
      setSlash(null);
      return;
    }
    setSlash({ start: caret - match[2].length - 1, query: match[2] });
    setSelected(0);
  };

  const pickSlash = (command: SlashCommand) => {
    if (!slash) return;
    const value = textRef.current;
    const caret = inputRef.current?.caret() ?? value.length;
    const next = `${value.slice(0, slash.start)}/${command.id} ${value.slice(caret)}`;
    inputRef.current?.placeCaret(slash.start + command.id.length + 2);
    setDraftText(next);
    setSlash(null);
  };

  /** Tab or click on a folder keeps `@path/` open so the next keys search inside it. Enter selects the folder. */
  const pickMention = (item: MentionItem, descendFolder = false) => {
    if (!mention) return;
    const value = textRef.current;
    const caret = inputRef.current?.caret() ?? value.length;
    if (item.kind === "filter") {
      const token = `@${item.filter.aliases[0]}:`;
      inputRef.current?.placeCaret(mention.start + token.length);
      setDraftText(`${value.slice(0, mention.start)}${token}${value.slice(caret)}`);
      const nextMention = { start: mention.start, query: "", filter: item.filter.id };
      mentionRef.current = nextMention;
      setMention(nextMention);
      setSelected(0);
      return;
    }
    if (item.kind === "skill") {
      const token = `@skill:${item.command.id}`;
      inputRef.current?.placeCaret(mention.start + token.length + 1);
      setDraftText(`${value.slice(0, mention.start)}${token} ${value.slice(caret)}`);
      mentionRef.current = null;
      setMention(null);
      return;
    }
    if (item.kind === "chat") {
      const token = chatMentionToken(item.agent, item.session);
      const next = `${value.slice(0, mention.start)}@${token} ${value.slice(caret)}`;
      inputRef.current?.placeCaret(mention.start + token.length + 2);
      setDraftText(next);
      mentionRef.current = null;
      setMention(null);
      const items = useAgents.getState().states[sessionKey(item.agent, item.session)]?.items ?? [];
      const transcript = formatChatTranscript(items) || item.title;
      useAgents.getState().addContext(
        {
          path: token,
          startLine: null,
          endLine: null,
          text: transcript,
          language: "",
          chat: { agent: item.agent, session: item.session, title: item.title },
        },
        () => mentionSpans(textRef.current).some((span) => span.token === token),
        target,
      );
      return;
    }
    const hit = item.hit;
    if (hit.folder && descendFolder) {
      const token = `@${hit.path}/`;
      inputRef.current?.placeCaret(mention.start + token.length);
      setDraftText(`${value.slice(0, mention.start)}${token}${value.slice(caret)}`);
      // Drop filters like `@dir:` so files inside the folder are listed too.
      const nextMention = { start: mention.start, query: `${hit.path}/`, filter: null };
      mentionRef.current = nextMention;
      setMention(nextMention);
      setSelected(0);
      return;
    }
    const label = hit.folder ? `${hit.path}/` : hit.path;
    const next = `${value.slice(0, mention.start)}@${label} ${value.slice(caret)}`;
    inputRef.current?.placeCaret(mention.start + label.length + 2);
    setDraftText(next);
    mentionRef.current = null;
    setMention(null);
    useAgents.getState().addContext({ path: hit.path, startLine: null, endLine: null, text: null, language: "", folder: hit.folder }, () =>
      mentionSpans(textRef.current).some((span) => span.token === label),
      target,
    );
    if (!hit.folder && mediaInfo(hit.path)) void rememberPaths([hit.path], false);
  };

  const send = () => {
    if (disabled || (!text.trim() && media.length === 0)) return;
    useAgents.getState().send(text, target);
    setDraftText("");
    flushDraft();
    mentionRef.current = null;
    setMention(null);
    setSlash(null);
  };

  const applyComposerEdit = (edit: { text: string; caret: number }) => {
    inputRef.current?.placeCaret(edit.caret);
    setDraftText(edit.text);
    updateMention(edit.text, edit.caret);
    updateSlash(edit.text, edit.caret);
  };

  const toggleList = (kind: "bullet" | "number" | "checklist") => {
    const caret = inputRef.current?.caret() ?? textRef.current.length;
    const edit = toggleListOnLine(textRef.current, caret, kind);
    applyComposerEdit(edit);
    setMenu(null);
    inputRef.current?.focus();
  };

  const rememberPaths = async (paths: string[], loose: boolean) => {
    let error: string | null = null;
    const sourceProject = projectRef.current;
    for (const path of paths) {
      const result = await mediaFromPath(sourceProject, path);
      if (useAgents.getState().project !== sourceProject) {
        if ("media" in result) releasePreview(result.media.previewUrl);
        return;
      }
      if ("media" in result) useAgents.getState().addMedia(result.media, target);
      else if (!loose || mediaInfo(path)) error = result.error;
    }
    if (error) useAgents.getState().showNotice(error);
  };
  rememberPathsRef.current = rememberPaths;

  const attachFiles = async (files: File[]) => {
    let error: string | null = null;
    const sourceProject = projectRef.current;
    for (const file of files) {
      const result = await mediaFromFile(sourceProject, file);
      if (useAgents.getState().project !== sourceProject) {
        if ("media" in result) releasePreview(result.media.previewUrl);
        return;
      }
      if ("media" in result) useAgents.getState().addMedia(result.media, target);
      else error = result.error;
    }
    if (error) useAgents.getState().showNotice(error);
  };

  const pickMedia = () => {
    void pickMediaPaths().then((paths) => rememberPaths(paths, false));
  };

  const attachDroppedPath = (event: DragEvent) => {
    if (isPathDrag(event.dataTransfer.types)) {
      event.preventDefault();
      const dragged = readPathDrag(event.dataTransfer);
      setPathOver(false);
      if (!dragged?.path) return;
      const sourceProject = dragged.project;
      const crossProject = Boolean(sourceProject && (!project || projectKey(sourceProject) !== projectKey(project)));
      const contextPath = crossProject ? joinPath(sourceProject!, dragged.path) : dragged.path;
      useAgents.getState().addContext({ path: contextPath, startLine: null, endLine: null, text: null, language: "", folder: dragged.folder }, undefined, target);
      if (!dragged.folder && mediaInfo(dragged.path)) {
        const mediaPath = sourceProject ? joinPath(sourceProject, dragged.path) : multiProject ? dragged.path : project ? joinPath(project, dragged.path) : dragged.path;
        void rememberPaths([mediaPath], true);
      }
      return;
    }
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    setPathOver(false);
    const paths = files.map((file) => (file as File & { path?: string }).path?.trim()).filter((path): path is string => Boolean(path));
    if (paths.length > 0) {
      void rememberPaths(paths, true);
      return;
    }
    window.setTimeout(() => {
      if (Date.now() - osDropAt.current < 500) return;
      void attachFiles(files);
    }, 40);
  };

  useEffect(() => {
    const node = document.getElementById(sid("agent-composer"));
    if (!node) return;
    const attach = (event: Event) => {
      const detail = (event as CustomEvent<{ path: string; folder: boolean; project: string }>).detail;
      if (!detail?.path) return;
      const crossProject = Boolean(detail.project && (!project || projectKey(detail.project) !== projectKey(project)));
      const contextPath = crossProject ? joinPath(detail.project, detail.path) : detail.path;
      useAgents.getState().addContext({ path: contextPath, startLine: null, endLine: null, text: null, language: "", folder: detail.folder }, undefined, target);
      if (!detail.folder && mediaInfo(detail.path)) {
        const mediaPath = detail.project ? joinPath(detail.project, detail.path) : multiProject ? detail.path : project ? joinPath(project, detail.path) : detail.path;
        void rememberPathsRef.current([mediaPath], true);
      }
    };
    node.addEventListener("ce-ade-attach-path", attach);
    return () => node.removeEventListener("ce-ade-attach-path", attach);
  }, [scope, project, multiProject, target]);

  const setPermission = (mode: AgentPermissionMode) => {
    void useSettings.getState().saveAgents({ ...useSettings.getState().agents, permissionMode: mode });
    setMenu(null);
  };

  const setThinking = (level: ThinkingMode | null) => {
    useAgents.getState().setThinking(level, target);
    setMenu(null);
  };

  const queue = session?.queue ?? [];

  return (
    <div
      id={sid("agent-composer")}
      data-agent-composer=""
      className="relative z-20 shrink-0 border-t border-zinc-800 p-2"
      onDragOver={(event) => {
        if (!isPathDrag(event.dataTransfer.types) && !dragHas(event.dataTransfer.types, "Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setPathOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPathOver(false);
      }}
      onDrop={attachDroppedPath}
    >
      {session?.plan && target && (
        <AgentPlan
          key={session.plan.turnId}
          id={sid("agent-plan")}
          project={project}
          markdown={session.plan.markdown}
          busy={running || queue.length > 0}
          disabled={disabled || !project}
          filename={planFileName(session.name)}
          onEdit={() => useEditor.getState().openPlan(session.agent, session.name)}
          onDiscard={() => {
            useAgents.getState().editPlan(session.key, null);
            const editor = useEditor.getState();
            const tab = Object.values(editor.tabs).find((item) => item.kind === "plan" && item.agent === session.agent && item.session === session.name);
            if (tab) editor.closeTabs([tab.id]);
          }}
          onBuild={() => {
            const store = useAgents.getState();
            const current = store.states[session.key];
            if (!current?.plan?.markdown.trim() || current.running || current.queue.length) return;
            store.setWorkMode("agent", target);
            store.send(`Implement this approved plan and run the relevant checks. Use this version as the source of truth.\n\n${current.plan.markdown}`, {
              ...target, workMode: "agent", buildPlan: true, context: [], media: [],
            });
          }}
        />
      )}
      {queue.length > 0 ? <AgentQueue id={sid("agent-queue")} queue={queue} target={target} /> : null}
      <div id={sid("agent-composer-box")} className={cn("relative rounded-lg border border-zinc-700 focus-within:border-zinc-500", (pathOver || tabOver || pointerOver) && "border-sky-500 bg-sky-500/5")}>
        {notice ? (
          <p id={sid("agent-ignore-notice")} className="px-2.5 pt-2 text-[11px] text-amber-200/90">
            {notice}
          </p>
        ) : null}
        {visibleContext.length > 0 || media.length > 0 ? (
          <div id={sid("agent-context")} className="flex flex-wrap gap-1 px-2 pt-2">
            {visibleContext.map((item) => (
              <span id={domId("agent-context-chip", item.id)} key={item.id} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[11px] text-zinc-300">
                {item.chat ? (
                  <MessageCircle id={domId("agent-context-icon", item.id)} size={11} className="shrink-0 text-sky-300" />
                ) : item.page ? (
                  <MousePointerClick id={domId("agent-context-icon", item.id)} size={11} className="shrink-0 text-sky-300" />
                ) : (
                  <FileIcon id={domId("agent-context-icon", item.id)} path={item.path} folder={item.folder} size={11} />
                )}
                <span
                  id={domId("agent-context-label", item.id)}
                  className="truncate font-mono"
                  title={item.chat ? `${item.chat.agent} · ${item.chat.session}` : item.page ? `${item.page.name}\n${item.page.selector}\n${item.page.url}` : item.folder ? `${item.path}/` : item.path}
                >
                  {item.chat ? item.chat.title.trim() || item.chat.session : item.page ? item.page.name : fileName(item.path)}
                  {item.folder ? "/" : ""}
                  {item.startLine ? `:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}` : ""}
                </span>
                <button
                  id={domId("agent-context-remove", item.id)}
                  type="button"
                  aria-label={`Remove ${item.chat ? item.chat.title.trim() || item.chat.session : item.page ? item.page.name : item.path}`}
                  onClick={() => useAgents.getState().removeContext(item.id, target)}
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
                >
                  <X id={domId("agent-context-remove-icon", item.id)} size={10} />
                </button>
              </span>
            ))}
            {media.map((item) => (
              <span id={domId(sid("agent-media"), item.id)} key={item.id} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[11px] text-zinc-300">
                {item.previewUrl ? (
                  <img id={domId(sid("agent-media-preview"), item.id)} src={item.previewUrl} alt="" className="size-4 rounded-sm object-cover" />
                ) : item.kind === "video" ? (
                  <Film id={domId(sid("agent-media-icon"), item.id)} size={11} className="shrink-0 text-sky-300" />
                ) : (
                  <FileIcon id={domId(sid("agent-media-icon"), item.id)} path={item.name} size={11} />
                )}
                <span id={domId(sid("agent-media-label"), item.id)} className="truncate font-mono" title={item.path}>
                  {item.name}
                </span>
                <button
                  id={domId(sid("agent-media-remove"), item.id)}
                  type="button"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => useAgents.getState().removeMedia(item.id, target)}
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
                >
                  <X id={domId(sid("agent-media-remove-icon"), item.id)} size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <ComposerInput
          id={sid("agent-input")}
          ref={inputRef}
          value={text}
          disabled={disabled}
          spellCheck={chatSettings.spellCheck}
          placeholder={
            disabled ? "Set up acpx to talk to an agent"
              : running ? "Queue a follow-up…"
              : workMode === "plan" ? (session?.plan ? "Ask for changes to the plan…" : "What should we plan?")
              : `Ask ${agent}… (@ file, @Folder/name, @skill:, paste an image, /plan)`
          }
          onValue={(value, caret) => {
            dropRemovedMentionContext(textRef.current, value, target);
            setDraftText(value);
            updateMention(value, caret);
            updateSlash(value, caret);
          }}
          onCaret={(caret) => {
            updateMention(textRef.current, caret);
            updateSlash(textRef.current, caret);
          }}
          onBlur={flushDraft}
          onKeyDown={(event) => {
            const mentionOpen = Boolean(mention && mentionItems.length > 0);
            const indexingMention = mentionIndexing || mentionLocal;
            const slashOpen = Boolean(slash && slashHits.length > 0 && !mention);
            if (mentionOpen || slashOpen) {
              const count = mentionOpen ? mentionItems.length : slashHits.length;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((current) => (current + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
                return;
              }
              if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
                event.preventDefault();
                if (mentionOpen) {
                  const item = mentionItems[selected % count] ?? mentionItems[0];
                  pickMention(item, event.key === "Tab");
                } else pickSlash(slashHits[selected] ?? slashHits[0]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                if (mentionOpen) {
                  mentionRef.current = null;
                  setMention(null);
                } else setSlash(null);
                return;
              }
            }
            if (mention && indexingMention && event.key === "Escape") {
              event.preventDefault();
              mentionRef.current = null;
              setMention(null);
              return;
            }
            if (event.nativeEvent.isComposing) return;
            const caret = inputRef.current?.caret() ?? textRef.current.length;
            if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
              if (chatSettings.autoLists) {
                const edit = indentListOnTab(textRef.current, caret, false);
                if (edit) {
                  event.preventDefault();
                  applyComposerEdit(edit);
                  return;
                }
              }
            }
            if (event.key === "Tab" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
              if (chatSettings.autoLists) {
                const edit = indentListOnTab(textRef.current, caret, true);
                if (edit) {
                  event.preventDefault();
                  applyComposerEdit(edit);
                  return;
                }
              }
              event.preventDefault();
              useAgents.getState().setWorkMode(nextWorkMode(workMode).id, target);
              return;
            }
            if (event.key === "Backspace" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
              if (chatSettings.autoLists) {
                const selection = window.getSelection();
                if (selection?.isCollapsed) {
                  const edit = backspaceEmptyListMarker(textRef.current, caret);
                  if (edit) {
                    event.preventDefault();
                    applyComposerEdit(edit);
                    return;
                  }
                }
              }
            }
            if (event.key === "Enter") {
              const isSubmit =
                chatSettings.sendKey === "ctrl-enter"
                  ? (event.ctrlKey || event.metaKey) && !event.altKey
                  : !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
              if (isSubmit) {
                event.preventDefault();
                send();
                return;
              }
              event.preventDefault();
              const shouldContinueList =
                chatSettings.autoLists && !(chatSettings.sendKey === "ctrl-enter" && event.shiftKey);
              if (shouldContinueList) {
                const edit = continueListOnEnter(textRef.current, caret);
                if (edit) {
                  applyComposerEdit(edit);
                  return;
                }
              }
              inputRef.current?.insertText("\n");
            }
          }}
          onPaste={(event) => {
            const files = clipboardMediaFiles(event.clipboardData).filter((file) => mediaInfo(file.name) || file.type.startsWith("image/") || file.type.startsWith("video/"));
            if (files.length === 0) return false;
            event.preventDefault();
            void attachFiles(files);
            return true;
          }}
        />
        {mention && (mentionItems.length > 0 || mentionIndexing || mentionLocal) ? (
          <MentionPopover
            id={sid("agent-mentions")}
            indexing={mentionIndexing ? indexingLabel(indexForProject) : null}
            filter={mention.filter ? mentionFilter(mention.filter) : null}
            items={mentionItems}
            selected={mentionItems.length > 0 ? selected % mentionItems.length : 0}
            onPick={pickMention}
            onHover={setSelected}
          />
        ) : null}
        {slash && slashHits.length > 0 && !mention ? (
          <div id={sid("agent-slash")} className="absolute right-0 bottom-full left-0 z-20 mb-1 max-h-56 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
            <ul id={sid("agent-slash-list")} role="listbox" className="py-1">
              {slashHits.map((command, index) => {
                const key = command.skillId ?? command.id;
                const active = index === selected % slashHits.length;
                return (
                  <li
                    id={domId("agent-slash", key)}
                    key={key}
                    role="option"
                    aria-selected={active}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      pickSlash(command);
                    }}
                    onMouseEnter={() => setSelected(index)}
                    className={cn("flex cursor-pointer items-center gap-2 px-2 py-1 text-xs", active ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300")}
                  >
                    <SlashGlyph id={domId("agent-slash-icon", key)} command={command} />
                    <span id={domId("agent-slash-command", key)} className="shrink-0 font-mono">
                      /{command.id}
                    </span>
                    <span id={domId("agent-slash-hint", key)} className="truncate text-zinc-500">
                      {command.hint}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <div id={sid("agent-toolbar")} className="flex items-center gap-0.5 px-1.5 pb-1.5">

          <button
            id={sid("agent-work-mode")}
            type="button"
            title={`${work.hint} Shift+Tab cycles modes.`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "work", x: rect.left, y: rect.top, right: rect.right });
            }}
            className={cn("flex h-6 max-w-28 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800", WORK_MODE_COLORS[work.id])}
          >
            <WorkModeIcon id={sid("agent-work-mode-icon")} mode={work.id} />
            <span id={sid("agent-work-mode-label")} className="truncate">
              {work.label}
            </span>
          </button>
          <MemoModelCombobox
            id={sid("agent-model")}
            value={model}
            models={catalog}
            loading={modelsLoading}
            disabled={false}
            compact
            allowCustom={accessible == null}
            title={modelsError ?? (modelUnavailable ? `${model} is not available for ${agent}` : accessible ? "Models this agent can use" : "Model for this agent")}
            onChange={setModel}
          />
          <button
            id={sid("agent-thinking")}
            type="button"
            title={
              thinkingOverride
                ? `${thinking?.label} thinking for this chat. Changing the model resets it.`
                : thinking
                  ? `${thinking.label} thinking, the saved default for this model`
                  : `Thinking is left to ${agent}`
            }
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "thinking", x: rect.left, y: rect.top, right: rect.right });
            }}
            className="flex h-6 max-w-28 items-center gap-1 rounded px-1.5 text-[11px] text-zinc-400 hover:bg-zinc-800"
          >
            <Brain id={sid("agent-thinking-icon")} size={12} />
            <span id={sid("agent-thinking-label")} className="truncate">
              {thinking?.label ?? "Default"}
            </span>
          </button>
          <button
            id={sid("agent-permission")}
            type="button"
            title={`${permission.label}. ${permission.hint}`}
            aria-label={permission.label}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "permission", x: rect.left, y: rect.top, right: rect.right });
            }}
            className={cn("flex size-6 items-center justify-center rounded hover:bg-zinc-800", permission.color)}
          >
            <Shield id={sid("agent-permission-icon")} size={13} />
          </button>
          <div id={sid("agent-toolbar-spacer")} className="flex-1" />
          <button
            id={sid("agent-skills")}
            type="button"
            title={sentSkills > 0 ? `${sentSkills} ${sentSkills === 1 ? "skill is" : "skills are"} sent with each message` : "Skills and information for the agent"}
            aria-label="Skills"
            onClick={() => useLayout.getState().showTool("skills")}
            className="flex h-6 items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Library id={sid("agent-skills-icon")} size={13} />
            {sentSkills > 0 ? (
              <span id={sid("agent-skills-count")} className="tabular-nums">
                {sentSkills}
              </span>
            ) : null}
          </button>
          {running ? (
            <button
              id={sid("agent-stop")}
              type="button"
              title="Stop (Esc)"
              aria-label="Stop the agent"
              onClick={() => void useAgents.getState().cancel(target)}
              className="flex size-7 items-center justify-center rounded-md bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
            >
              <Square id={sid("agent-stop-icon")} size={11} fill="currentColor" />
            </button>
          ) : null}
          <button
            id={sid("agent-list-menu-btn")}
            type="button"
            title="Insert or toggle a list"
            aria-label="Lists"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "list", x: rect.left, y: rect.top, right: rect.right });
            }}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <List id={sid("agent-list-menu-icon")} size={13} />
          </button>
          <ToolbarButton id={sid("agent-attach-media")} label="Upload a file, image, or video" onClick={pickMedia}>
            <Paperclip size={13} />
          </ToolbarButton>
          <button
            id={sid("agent-send")}
            type="button"
            title={running ? `Queue (${submitHint})` : `Send (${submitHint})`}
            aria-label="Send"
            disabled={disabled || (!text.trim() && media.length === 0)}
            onClick={send}
            className="flex size-7 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:bg-zinc-800 disabled:text-zinc-600"
          >
            {running ? <ListPlus id={sid("agent-send-icon")} size={14} /> : <ArrowUp id={sid("agent-send-icon")} size={14} />}
          </button>
        </div>
      </div>
      {menu?.kind === "permission" ? (
        <ContextMenu id={sid("agent-permission-menu")} label="Permission mode" x={menu.x} y={menu.y} anchorRight={menu.right} above className="max-w-md" onClose={() => setMenu(null)}>
          {AGENT_PERMISSIONS.map((item) => {
            const selected = item.mode === permission.mode;
            const locked = item.mode === "policy" && !agentSettings.policyJson.trim();
            return (
              <ContextMenuItem
                id={sid(`agent-permission-${item.mode}`)}
                key={item.mode}
                icon={<Shield id={sid(`agent-permission-${item.mode}-icon`)} size={14} className={item.color} />}
                label={item.label}
                title={`${item.label}. ${item.hint}`}
                disabled={locked}
                labelClassName={item.color}
                trailing={selected ? <Check id={sid(`agent-permission-${item.mode}-check`)} className="size-3.5 text-zinc-300" /> : null}
                onClick={() => setPermission(item.mode)}
              />
            );
          })}
        </ContextMenu>
      ) : null}
      {menu?.kind === "thinking" ? (
        <ContextMenu id={sid("agent-thinking-menu")} label="Thinking" x={menu.x} y={menu.y} anchorRight={menu.right} above onClose={() => setMenu(null)}>
          <ContextMenuItem
            id={sid("agent-thinking-default")}
            icon={<Brain className={thinkingOverride ? undefined : "text-sky-400"} />}
            label={savedThinkingLevel ? `Default (${savedThinkingLevel.label})` : "Default"}
            title={savedThinkingLevel ? `Use ${savedThinkingLevel.label}, the saved default for this model.` : "Leave the thinking level to the agent."}
            onClick={() => setThinking(null)}
          />
          {THINKING_LEVELS.map((level) => (
            <ContextMenuItem
              id={sid(`agent-thinking-${level.id}`)}
              key={level.id}
              icon={<Brain id={sid(`agent-thinking-${level.id}-glyph`)} className={level.id === thinkingOverride ? "text-sky-400" : undefined} />}
              label={level.label}
              onClick={() => setThinking(level.id)}
            />
          ))}
        </ContextMenu>
      ) : null}
      {menu?.kind === "list" ? (
        <ContextMenu id={sid("agent-list-menu")} label="Lists" x={menu.x} y={menu.y} anchorRight={menu.right} above onClose={() => setMenu(null)}>
          <ContextMenuItem id={sid("agent-list-bullet")} icon={<List size={14} />} label="Bullet list" title="Start or toggle a bullet list (- )" onClick={() => toggleList("bullet")} />
          <ContextMenuItem id={sid("agent-list-number")} icon={<ListOrdered size={14} />} label="Numbered list" title="Start or toggle a numbered list (1. )" onClick={() => toggleList("number")} />
          <ContextMenuItem id={sid("agent-list-checklist")} icon={<CheckSquare size={14} />} label="Checklist" title="Start or toggle a checklist (- [ ] )" onClick={() => toggleList("checklist")} />
        </ContextMenu>
      ) : null}
      {menu?.kind === "work" ? (
        <ContextMenu id={sid("agent-work-mode-menu")} label="Work mode" x={menu.x} y={menu.y} anchorRight={menu.right} above onClose={() => setMenu(null)}>
          {WORK_MODES.map((item) => (
            <ContextMenuItem
              id={sid(`agent-work-mode-${item.id}`)}
              key={item.id}
              icon={<WorkModeIcon id={sid(`agent-work-mode-${item.id}-glyph`)} mode={item.id} className={WORK_MODE_COLORS[item.id]} />}
              label={item.label}
              title={item.hint}
              labelClassName={WORK_MODE_COLORS[item.id]}
              trailing={item.id === work.id ? <Check id={sid(`agent-work-mode-${item.id}-check`)} className="size-3.5 text-zinc-300" /> : null}
              onClick={() => {
                useAgents.getState().setWorkMode(item.id, target);
                setMenu(null);
              }}
            />
          ))}
        </ContextMenu>
      ) : null}
    </div>
  );
}, (previous, next) =>
  previous.project === next.project &&
  previous.disabled === next.disabled &&
  previous.focusNonce === next.focusNonce &&
  previous.scope === next.scope &&
  previous.visible === next.visible &&
  previous.session?.agent === next.session?.agent &&
  previous.session?.name === next.session?.name &&
  previous.session?.recordId === next.session?.recordId &&
  previous.session?.running === next.session?.running &&
  previous.session?.queue === next.session?.queue &&
  previous.session?.model === next.session?.model &&
  previous.session?.thinking === next.session?.thinking &&
  previous.session?.workMode === next.session?.workMode,
);

const EMPTY_FILTER_LABEL: Partial<Record<MentionFilter["id"], string>> = {
  open: "No open chats or files match",
  recent: "No recent files match",
  skill: "No skills match. Add one in the Skills panel.",
};

function MentionPopover({
  id,
  indexing,
  filter,
  items,
  selected,
  onPick,
  onHover,
}: {
  id: string;
  /** Shown below any filter suggestions while this project's file index is still walking. */
  indexing: string | null;
  filter: MentionFilter | null;
  items: MentionItem[];
  selected: number;
  onPick: (item: MentionItem, descendFolder?: boolean) => void;
  onHover: (index: number) => void;
}) {
  const empty = filter ? EMPTY_FILTER_LABEL[filter.id] : undefined;
  return (
    <div id={id} className="absolute right-0 bottom-full left-0 z-30 mb-1 max-h-64 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
      {filter ? (
        <div id={`${id}-filter`} className="flex items-center gap-1.5 border-b border-zinc-800 px-2 py-1 text-[10px] tracking-wide text-zinc-500 uppercase">
          <span id={`${id}-filter-label`}>{filter.label}</span>
          <span id={`${id}-filter-token`} className="font-mono normal-case text-zinc-600">
            @{filter.aliases[0]}:
          </span>
        </div>
      ) : null}
      {items.length > 0 ? (
        <ul id={`${id}-list`} role="listbox" className="py-1">
          {items.map((item, index) => (
            <li
              id={domId("agent-mention", item.key)}
              key={item.key}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => {
                event.preventDefault();
                // Click a folder to search inside it; Enter still selects the folder itself.
                onPick(item, item.kind === "path" && item.hit.folder);
              }}
              onMouseEnter={() => onHover(index)}
              className={cn(
                "flex cursor-pointer items-center gap-2 px-2 py-1 text-xs",
                item.kind === "filter" && index > 0 && items[index - 1]?.kind !== "filter" && "mt-1 border-t border-zinc-800 pt-1.5",
                index === selected ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300",
              )}
            >
              <MentionRow item={item} />
            </li>
          ))}
        </ul>
      ) : null}
      {indexing ? (
        <div id={`${id}-indexing`} className="flex items-center gap-2 px-2 py-2 text-xs text-zinc-400">
          <Loader2 id={`${id}-indexing-icon`} size={12} className="shrink-0 animate-spin" />
          <span id={`${id}-indexing-label`}>{indexing}</span>
        </div>
      ) : null}
      {!indexing && items.length === 0 && empty ? (
        <div id={`${id}-empty`} className="px-2 py-2 text-xs text-zinc-500">
          {empty}
        </div>
      ) : null}
    </div>
  );
}

function MentionRow({ item }: { item: MentionItem }) {
  if (item.kind === "filter") {
    return (
      <>
        <AtSign id={domId("agent-mention-icon", item.key)} size={12} className="shrink-0 text-sky-300" />
        <span id={domId("agent-mention-name", item.key)} className="shrink-0 font-mono">
          @{item.filter.aliases[0]}:
        </span>
        <span id={domId("agent-mention-path", item.key)} className="min-w-0 flex-1 truncate text-zinc-500">
          {item.filter.hint}
        </span>
      </>
    );
  }
  if (item.kind === "skill") {
    return (
      <>
        <Library id={domId("agent-mention-icon", item.key)} size={12} className="shrink-0 text-violet-300" />
        <span id={domId("agent-mention-name", item.key)} className="shrink-0">
          {item.command.label}
        </span>
        <span id={domId("agent-mention-path", item.key)} className="truncate text-zinc-500">
          {item.command.hint}
        </span>
      </>
    );
  }
  if (item.kind === "chat") {
    return (
      <>
        <MessageCircle id={domId("agent-mention-icon", item.key)} size={12} className="shrink-0 text-sky-300" />
        <span id={domId("agent-mention-name", item.key)} className="min-w-0 truncate">
          {item.title}
        </span>
        <span id={domId("agent-mention-path", item.key)} className="min-w-0 flex-1 truncate text-zinc-500">
          {item.detail}
        </span>
      </>
    );
  }
  const hit = item.hit;
  const name = fileName(hit.path);
  const nameOffset = Math.max(0, [...hit.path].length - [...name].length);
  return (
    <>
      <FileIcon id={domId("agent-mention-icon", item.key)} path={hit.path} folder={hit.folder} size={12} />
      <span id={domId("agent-mention-name", item.key)} className="shrink-0">
        <MarkedText id={domId("agent-mention-name-text", item.key)} text={name} indices={hit.indices} offset={nameOffset} />
        {hit.folder ? "/" : ""}
      </span>
      <span id={domId("agent-mention-path", item.key)} className="min-w-0 flex-1 truncate text-zinc-500">
        <MarkedText id={domId("agent-mention-path-text", item.key)} text={hit.folder ? `${hit.path}/` : hit.path} indices={hit.indices} offset={0} />
      </span>
    </>
  );
}

function MarkedText({ id, text, indices, offset }: { id: string; text: string; indices: number[]; offset: number }) {
  if (indices.length === 0) {
    return <span id={id}>{text}</span>;
  }
  const matched = new Set(indices);
  const chars = [...text];
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((char, index) => {
    const hit = matched.has(offset + index);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += char;
    else parts.push({ text: char, hit });
  });
  return (
    <span id={id}>
      {parts.map((part, index) =>
        part.hit ? (
          <mark id={`${id}-hit-${index}`} key={`${id}-hit-${index}`} className="bg-transparent font-semibold text-sky-300">
            {part.text}
          </mark>
        ) : (
          <span id={`${id}-text-${index}`} key={`${id}-text-${index}`}>
            {part.text}
          </span>
        ),
      )}
    </span>
  );
}

type QueueTarget = { agent: string; session: string } | undefined;

function indexInQueue(list: HTMLElement, y: number) {
  const rows = list.querySelectorAll<HTMLElement>("[data-queue-turn]");
  let index = 0;
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return index;
    index += 1;
  }
  return index;
}

type QueueGesture = {
  pointerId: number;
  turnId: string;
  originX: number;
  originY: number;
  x: number;
  y: number;
  moved: boolean;
  dropIndex: number | null;
  frame: number;
};

const AgentQueue = memo(function AgentQueue({ id, queue, target }: { id: string; queue: SessionState["queue"]; target: QueueTarget }) {
  const sendKey = useSettings((state) => state.chat.sendKey);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editingRef = useRef<string | null>(null);
  const skipCommit = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const dragRef = useRef<QueueGesture | null>(null);
  const dropIndexRef = useRef<number | null>(null);
  const queueRef = useRef(queue);
  const targetRef = useRef(target);
  const stopGesture = useRef<(() => void) | null>(null);
  queueRef.current = queue;
  targetRef.current = target;

  useEffect(() => {
    if (editingId && !queue.some((item) => item.turnId === editingId)) {
      editingRef.current = null;
      setEditingId(null);
    }
  }, [editingId, queue]);

  useEffect(() => {
    const area = editRef.current;
    if (!area) return;
    area.focus();
    const end = area.value.length;
    area.setSelectionRange(end, end);
  }, [editingId]);

  useEffect(() => {
    const area = editRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(160, area.scrollHeight)}px`;
  }, [draft, editingId]);

  useEffect(() => () => stopGesture.current?.(), []);

  const startEdit = (turnId: string, text: string) => {
    skipCommit.current = false;
    editingRef.current = turnId;
    setDraft(text);
    setEditingId(turnId);
  };

  const commitEdit = (turnId: string) => {
    if (skipCommit.current) {
      skipCommit.current = false;
      return;
    }
    const trimmed = draft.trim();
    const queued = queue.find((item) => item.turnId === turnId);
    const original = queued?.text ?? "";
    if (editingRef.current === turnId) {
      editingRef.current = null;
      setEditingId(null);
    }
    if (trimmed === original) return;
    if (!trimmed && (queued?.media.length ?? 0) === 0) return;
    useAgents.getState().updateQueued(turnId, trimmed, target);
  };

  const closeEdit = () => {
    skipCommit.current = true;
    editingRef.current = null;
    setEditingId(null);
  };

  const sendNow = (turnId: string) => {
    if (editingRef.current === turnId) {
      const trimmed = draft.trim();
      const queued = queue.find((item) => item.turnId === turnId);
      if (!trimmed && (queued?.media.length ?? 0) === 0) return;
      if (trimmed !== queued?.text) useAgents.getState().updateQueued(turnId, trimmed, target);
      closeEdit();
    }
    useAgents.getState().sendQueuedNow(turnId, target);
  };

  const remove = (turnId: string) => {
    if (editingRef.current === turnId) closeEdit();
    useAgents.getState().removeQueued(turnId, target);
  };

  // Pointer tracking. WebView2 does not deliver an HTML5 drop for an in-app reorder.
  const beginQueueDrag = (event: ReactPointerEvent<HTMLButtonElement>, turnId: string) => {
    if (event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    dragRef.current = {
      pointerId: event.pointerId,
      turnId,
      originX: event.clientX,
      originY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      dropIndex: null,
      frame: 0,
    };

    const place = (x: number, y: number) => {
      const list = listRef.current;
      const current = dragRef.current;
      if (!list || !current) return;
      const rect = list.getBoundingClientRect();
      const over = x >= rect.left - 12 && x <= rect.right + 12 && y >= rect.top - 12 && y <= rect.bottom + 12;
      const index = over ? indexInQueue(list, y) : null;
      current.dropIndex = index;
      if (dropIndexRef.current !== index) {
        dropIndexRef.current = index;
        setDropIndex(index);
      }
    };

    const tick = () => {
      const current = dragRef.current;
      const list = listRef.current;
      if (!current || !list) return;
      const rect = list.getBoundingClientRect();
      const over = current.x >= rect.left - 12 && current.x <= rect.right + 12 && current.y >= rect.top - 12 && current.y <= rect.bottom + 12;
      if (over && current.y < rect.top + 18) list.scrollTop -= 8;
      else if (over && current.y > rect.bottom - 18) list.scrollTop += 8;
      place(current.x, current.y);
      current.frame = requestAnimationFrame(tick);
    };

    const finish = (commit: boolean) => {
      const current = dragRef.current;
      if (!current) return;
      dragRef.current = null;
      cancelAnimationFrame(current.frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey, true);
      document.body.classList.remove("queue-dragging");
      stopGesture.current = null;
      dropIndexRef.current = null;
      setDragId(null);
      setDropIndex(null);
      if (!commit || !current.moved || current.dropIndex == null) return;
      const from = queueRef.current.findIndex((item) => item.turnId === current.turnId);
      if (from < 0) return;
      const to = from < current.dropIndex ? current.dropIndex - 1 : current.dropIndex;
      if (to !== from) useAgents.getState().reorderQueued(current.turnId, to, targetRef.current);
    };

    const onMove = (ev: PointerEvent) => {
      const current = dragRef.current;
      if (!current || ev.pointerId !== current.pointerId) return;
      current.x = ev.clientX;
      current.y = ev.clientY;
      if (!current.moved) {
        if (Math.hypot(ev.clientX - current.originX, ev.clientY - current.originY) < 4) return;
        current.moved = true;
        document.body.classList.add("queue-dragging");
        setDragId(current.turnId);
        try {
          handle.setPointerCapture(current.pointerId);
        } catch {
          // The row can unmount if the queue changes mid-drag.
        }
        current.frame = requestAnimationFrame(tick);
      }
      ev.preventDefault();
      place(ev.clientX, ev.clientY);
    };

    const onUp = (ev: PointerEvent) => {
      if (!dragRef.current || ev.pointerId !== dragRef.current.pointerId) return;
      finish(ev.type !== "pointercancel");
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !dragRef.current) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };

    stopGesture.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey, true);
  };

  return (
    <ul id={id} ref={listRef} aria-label="Queued messages" className="mb-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto">
      {queue.map((item, index) => {
        const editing = editingId === item.turnId;
        return (
          <li
            id={domId("agent-queue-item", item.turnId)}
            key={item.turnId}
            data-queue-turn={item.turnId}
            className={cn(
              "flex items-center gap-0.5 rounded bg-zinc-900 px-1 py-0.5 text-[11px] text-zinc-400 select-none",
              editing && "items-start",
              dragId === item.turnId && "opacity-40",
              dropIndex === index && "shadow-[inset_0_2px_0_0_#38bdf8]",
              dropIndex === index + 1 && index === queue.length - 1 && "shadow-[inset_0_-2px_0_0_#38bdf8]",
            )}
          >
            <button
              id={domId("agent-queue-drag", item.turnId)}
              type="button"
              title="Drag to reorder"
              aria-label="Drag to reorder"
              onPointerDown={(event) => {
                if (!editing) beginQueueDrag(event, item.turnId);
              }}
              className={cn(
                "flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300",
                editing && "mt-0.5",
              )}
            >
              <GripVertical id={domId("agent-queue-drag-icon", item.turnId)} size={11} />
            </button>
            {editing ? (
              <textarea
                id={domId("agent-queue-input", item.turnId)}
                ref={editRef}
                value={draft}
                rows={1}
                spellCheck
                aria-label="Edit queued message"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    closeEdit();
                    return;
                  }
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    const shouldSave =
                      sendKey === "ctrl-enter"
                        ? (event.ctrlKey || event.metaKey) && !event.altKey
                        : !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
                    if (shouldSave) {
                      event.preventDefault();
                      commitEdit(item.turnId);
                    }
                  }
                }}
                onBlur={() => commitEdit(item.turnId)}
                className="max-h-40 min-h-5 min-w-0 flex-1 resize-none bg-transparent px-1 py-0.5 text-[11px] text-zinc-100 outline-none select-text"
              />
            ) : (
              <button
                id={domId("agent-queue-text", item.turnId)}
                type="button"
                title={[item.text, ...item.media.map((file) => file.name)].filter(Boolean).join("\n")}
                onClick={() => startEdit(item.turnId, item.text)}
                className="flex min-w-0 flex-1 items-center gap-1 px-0.5 py-0.5 text-left hover:text-zinc-100"
              >
                <span id={domId("agent-queue-label", item.turnId)} className="shrink-0 text-zinc-500">
                  Queued:
                </span>
                <span id={domId("agent-queue-message", item.turnId)} className="truncate">
                  {(item.text ? displayMentions(item.text) : "") || item.media.map((file) => file.name).join(", ")}
                </span>
              </button>
            )}
            <div id={domId("agent-queue-actions", item.turnId)} className="flex shrink-0 items-center">
              <button
                id={domId("agent-queue-send", item.turnId)}
                type="button"
                title="Send now"
                aria-label="Send now"
                disabled={editing && !draft.trim() && item.media.length === 0}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => sendNow(item.turnId)}
                className={cn(
                  "flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-sky-300 disabled:pointer-events-none disabled:opacity-30",
                  editing && "mt-0.5",
                )}
              >
                <ArrowUp id={domId("agent-queue-send-icon", item.turnId)} size={11} />
              </button>
              {editing ? (
                <button
                  id={domId("agent-queue-save", item.turnId)}
                  type="button"
                  title="Save"
                  aria-label="Save queued message"
                  disabled={!draft.trim()}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commitEdit(item.turnId)}
                  className={cn(
                    "flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30",
                    editing && "mt-0.5",
                  )}
                >
                  <Check id={domId("agent-queue-save-icon", item.turnId)} size={11} />
                </button>
              ) : (
                <button
                  id={domId("agent-queue-edit", item.turnId)}
                  type="button"
                  title="Edit"
                  aria-label="Edit queued message"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => startEdit(item.turnId, item.text)}
                  className="flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <Pencil id={domId("agent-queue-edit-icon", item.turnId)} size={11} />
                </button>
              )}
              <button
                id={domId("agent-queue-remove", item.turnId)}
                type="button"
                title="Remove from queue"
                aria-label="Remove from queue"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => remove(item.turnId)}
                className={cn("flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100", editing && "mt-0.5")}
              >
                <X id={domId("agent-queue-remove-icon", item.turnId)} size={11} />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
});

function SlashGlyph({ id, command }: { id: string; command: SlashCommand }) {
  const props = { id, size: 12 };
  if (command.kind === "skill") return <Library {...props} />;
  if (command.id === "ask") return <MessageCircle {...props} />;
  return <ListTree {...props} />;
}

function WorkModeIcon({ id, mode, className }: { id: string; mode: WorkModeId; className?: string }) {
  const props = { id, size: 12, className };
  if (mode === "plan") return <ListTree {...props} />;
  if (mode === "ask") return <MessageCircle {...props} />;
  if (mode === "debug") return <Bug {...props} />;
  if (mode === "swarm") return <Users {...props} />;
  return <Bot {...props} />;
}

function ToolbarButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}
