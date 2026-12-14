import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUp, AtSign, Brain, CheckSquare, Library, List, ListOrdered, Loader2, MessageCircle, Paperclip, RefreshCw, Square, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { AgentModelQuote } from "../../../../types/git";
import type { MentionHit, MentionKind } from "../../../../types/workbench";
import { clipboardMediaFiles, mediaFromFile, mediaInfo } from "@/lib/agent-media";
import {
  chatMentionToken,
  localScore,
  mediaHits,
  mentionFilter,
  openMentionScore,
  parseMention,
  rankPaths,
  suggestFilters,
  type MentionFilter,
  type ParsedMention,
} from "@/lib/agent-mentions";
import { THINKING_LEVELS } from "@/lib/agent-models";
import { filterSlashCommands, slashCommands, type SlashCommand } from "@/lib/agent-slash";
import { chatLabel } from "@/lib/agent-summary";
import { chosenAiChatModel, hiddenAiChatModels, shownAiChatModels } from "@/lib/ai-chat-models";
import { cn } from "@/lib/cn";
import { backspaceEmptyListMarker, continueListOnEnter, indentListOnTab, toggleListOnLine } from "@/lib/composer-lists";
import { fileName, isAbsolutePath, joinPath, projectKey, relativeTo, sameProject } from "@/lib/paths";
import { usePathDragComposer } from "@/lib/path-drag";
import { useAgents } from "@/lib/stores/agents";
import { useAiChat } from "@/lib/stores/ai-chat";
import { activeTabOf, useEditor, type Tab } from "@/lib/stores/editor";
import { useLayout } from "@/lib/stores/layout";
import { indexingLabel, useProjectIndex } from "@/lib/stores/project-index";
import { workspaceProjects } from "@/lib/stores/projects";
import { useSettings } from "@/lib/stores/settings";
import { useSentSkillCount, useSkills } from "@/lib/stores/skills";
import { useTabComposerOver } from "@/lib/tab-drag";
import { domId } from "@/lib/tree";
import { dragHas, isPathDrag, readPathDrag } from "@/lib/workbench-drag";
import { mentionSearch, mentionSearchProjects } from "@/lib/workbench-client";
import { ComposerInput, type ComposerInputHandle } from "../Agent/ComposerInput";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { FileIcon } from "../Editor/FileIcon";
import { focusedCodeEditor } from "../Editor/CodeEditor";
import { ModelCombobox } from "../Settings/ModelCombobox";

type Props = {
  sid: (id: string) => string;
  project: string | null;
  disabled: boolean;
  visible: boolean;
};

type AttachDetail = {
  path: string;
  relativePath?: string;
  folder?: boolean;
  project?: string;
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

const MENTION_LIMIT = 12;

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

function pathItem(hit: MentionHit): MentionItem {
  return { kind: "path", key: `${hit.folder ? "folder" : "file"}:${hit.path}`, hit };
}

function openMentionItem(item: OpenMention): MentionItem {
  if (item.kind === "chat") return { kind: "chat", key: item.key, agent: item.agent, session: item.session, title: item.title, detail: item.detail };
  return pathItem({ path: item.path, score: 0, indices: [], folder: false });
}

function mentionSearchKind(mention: ParsedMention): MentionKind | null {
  if (!mention.filter) return "all";
  if (mention.filter === "image") return "files";
  return mentionFilter(mention.filter).kind ?? null;
}

function sameHits(left: MentionHit[], right: MentionHit[]) {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item.path === right[index]?.path && item.folder === right[index]?.folder);
}

function filePathOf(file: File) {
  const path = (file as File & { path?: string }).path?.trim();
  return path ? path : null;
}

function mentionTokenFor(path: string, folder: boolean) {
  const token = path.replaceAll("\\", "/");
  if (!token || /\s/.test(token) || token.includes("@")) return null;
  const clean = token.replace(/\/+$/, "");
  if (!clean) return null;
  return folder ? `${clean}/` : clean;
}

const EMPTY_FILTER_LABEL: Partial<Record<MentionFilter["id"], string>> = {
  open: "No open chats or files match",
  recent: "No recent files match",
  skill: "No skills match. Add one in the Skills panel.",
};

type ComposerFieldApi = {
  getText: () => string;
  setText: (value: string, caret?: number) => void;
  caret: () => number;
  placeCaret: (offset: number) => void;
  focus: () => void;
  insertText: (text: string) => void;
  ownsMention: (start: number, end: number) => boolean;
};

type ComposerFieldHandlers = {
  onValue: (value: string, caret: number) => void;
  onCaret: (caret: number) => void;
  onPaste: (event: ReactClipboardEvent<HTMLDivElement>) => boolean;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
};

const AiChatComposerField = memo(function AiChatComposerField({
  id,
  disabled,
  spellCheck,
  placeholder,
  nonce,
  apiRef,
  handlersRef,
}: {
  id: string;
  disabled: boolean;
  spellCheck: boolean;
  placeholder: string;
  nonce: number;
  apiRef: RefObject<ComposerFieldApi | null>;
  handlersRef: RefObject<ComposerFieldHandlers>;
}) {
  const inputRef = useRef<ComposerInputHandle>(null);
  const [text, setText] = useState(() => useAiChat.getState().draft);
  const textRef = useRef(text);
  textRef.current = text;

  useLayoutEffect(() => {
    const next = useAiChat.getState().draft;
    textRef.current = next;
    setText(next);
    handlersRef.current.onValue(next, next.length);
  }, [nonce, handlersRef]);

  useEffect(() => {
    return useAiChat.subscribe((state, prev) => {
      if (state.draft !== "" || prev.draft === "") return;
      if (state.sendingDraft == null || textRef.current !== state.sendingDraft) return;
      textRef.current = "";
      setText("");
      handlersRef.current.onValue("", 0);
    });
  }, [handlersRef]);

  useEffect(() => {
    return useAiChat.subscribe((state, prev) => {
      if (state.draft === prev.draft || state.draft === textRef.current) return;
      const root = document.getElementById(id);
      if (root && (document.activeElement === root || root.contains(document.activeElement))) return;
      textRef.current = state.draft;
      setText(state.draft);
    });
  }, [id]);

  useLayoutEffect(() => {
    apiRef.current = {
      getText: () => textRef.current,
      setText: (value, caret) => {
        textRef.current = value;
        if (caret != null) inputRef.current?.placeCaret(caret);
        setText(value);
        handlersRef.current.onValue(value, caret ?? inputRef.current?.caret() ?? value.length);
      },
      caret: () => inputRef.current?.caret() ?? textRef.current.length,
      placeCaret: (offset) => inputRef.current?.placeCaret(offset),
      focus: () => inputRef.current?.focus(),
      insertText: (value) => inputRef.current?.insertText(value),
      ownsMention: (start, end) => inputRef.current?.ownsMention(start, end) ?? false,
    };
  });

  return (
    <div
      id={`${id}-field`}
      onFocusCapture={() => {
        const next = useAiChat.getState().draft;
        if (next === textRef.current || next === "") return;
        textRef.current = next;
        setText(next);
      }}
    >
    <ComposerInput
      id={id}
      ref={inputRef}
      value={text}
      disabled={disabled}
      spellCheck={spellCheck}
      placeholder={placeholder}
      onValue={(value, caret) => {
        textRef.current = value;
        setText(value);
        handlersRef.current.onValue(value, caret);
      }}
      onCaret={(caret) => handlersRef.current.onCaret(caret)}
      onBlur={() => undefined}
      onPaste={(event) => handlersRef.current.onPaste(event)}
      onKeyDown={(event) => handlersRef.current.onKeyDown(event)}
    />
    </div>
  );
});

export function AiChatComposer({ sid, project, disabled, visible }: Props) {
  const draftNonce = useAiChat((state) => state.draftNonce);
  const attachments = useAiChat((state) => state.attachments);
  const running = useAiChat((state) => state.phase !== "idle" || Boolean(state.turnId));
  const preparing = useAiChat((state) => state.phase === "preparing");
  const models = useAiChat((state) => state.models);
  const modelsLoading = useAiChat((state) => state.modelsLoading);
  const reloadModels = useAiChat((state) => state.reloadModels);
  const addAttachment = useAiChat((state) => state.addAttachment);
  const removeAttachment = useAiChat((state) => state.removeAttachment);
  const send = useAiChat((state) => state.send);
  const stop = useAiChat((state) => state.stop);
  const chooseModel = useAiChat((state) => state.chooseModel);
  const chooseThinking = useAiChat((state) => state.chooseThinking);
  const chat = useSettings((state) => state.chat);
  const settings = useSettings((state) => state.aiChat);
  const fieldRef = useRef<ComposerFieldApi>(null);
  const handlersRef = useRef<ComposerFieldHandlers>({
    onValue: () => undefined,
    onCaret: () => undefined,
    onPaste: () => false,
    onKeyDown: () => undefined,
  });
  const root = useRef<HTMLDivElement>(null);
  const draftRef = useRef(useAiChat.getState().draft);
  const [hasText, setHasText] = useState(() => draftRef.current.trim().length > 0);
  const hasTextRef = useRef(hasText);
  const osDropAt = useRef(0);
  const mentionRef = useRef<ParsedMention | null>(null);
  const [mention, setMention] = useState<ParsedMention | null>(null);
  const [slash, setSlash] = useState<Slash | null>(null);
  const slashRef = useRef<Slash | null>(null);
  const [hits, setHits] = useState<MentionHit[]>([]);
  const [selected, setSelected] = useState(0);
  const [over, setOver] = useState(false);
  const [menu, setMenu] = useState<{ kind: "thinking" | "list"; x: number; y: number; right: number } | null>(null);
  const hidden = hiddenAiChatModels(settings);
  const shownModels = shownAiChatModels(models, hidden);
  const model = chosenAiChatModel(models, hidden, settings.models.vercel || "");
  const thinking = THINKING_LEVELS.find((level) => level.id === settings.thinking);
  const catalog = useMemo<AgentModelQuote[]>(
    () =>
      shownModels.map((item) => ({
        id: item.id,
        name: item.name || item.id,
        inputPerMillion: item.inputPerMillion ?? Number.NaN,
        outputPerMillion: item.outputPerMillion ?? Number.NaN,
      })),
    [shownModels],
  );
  const canSend = !disabled && !running && (hasText || attachments.length > 0);
  const composerId = sid("ai-chat-composer");
  const wasRunning = useRef(false);
  const skills = useSkills((state) => state.skills);
  const sentSkills = useSentSkillCount();
  const allSlashCommands = useMemo(() => slashCommands(skills).filter((command) => command.kind === "skill"), [skills]);
  const slashQuery = slash?.query ?? null;
  const slashHits = useMemo(() => (slashQuery == null ? [] : filterSlashCommands(allSlashCommands, slashQuery)), [allSlashCommands, slashQuery]);
  const agentSessions = useAgents((state) => state.sessions);
  const agentActiveName = useAgents((state) => state.active.agent);
  const indexStatus = useProjectIndex((state) => state.status);
  const multiProject = Boolean(project && workspaceProjects(project));
  const indexForProject = project && indexStatus?.project === projectKey(project) ? indexStatus : null;
  const indexReady = Boolean(indexForProject?.ready);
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
  const mentionIndexing = Boolean(mention && searchKind && project && !indexReady);
  const mentionLocal = Boolean(mention && !searchKind);
  const pathOver = usePathDragComposer() === composerId;
  const tabOver = useTabComposerOver(composerId);

  useEffect(() => {
    if (wasRunning.current && !running && visible && !disabled) fieldRef.current?.focus();
    wasRunning.current = running;
  }, [running, visible, disabled]);

  const note = (message: string) => useAiChat.setState({ error: message });

  const insertMention = (token: string) => {
    const value = draftRef.current;
    const caret = fieldRef.current?.caret() ?? value.length;
    const before = value.slice(0, caret);
    const after = value.slice(caret);
    const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
    const piece = `${lead}@${token} `;
    const next = `${before}${piece}${after}`;
    fieldRef.current?.setText(next, before.length + piece.length);
    fieldRef.current?.focus();
  };

  const attachDiskPath = (path: string, folder: boolean) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    let stored = trimmed;
    let absolute = false;
    if (project && isAbsolutePath(trimmed)) {
      const relative = relativeTo(project, trimmed);
      if (relative !== null) stored = relative || ".";
      else absolute = true;
    } else if (!isAbsolutePath(trimmed)) {
      stored = trimmed.replaceAll("\\", "/");
    } else {
      absolute = true;
    }
    const token = mentionTokenFor(absolute ? trimmed : stored, folder);
    if (token) {
      insertMention(token);
      return;
    }
    addAttachment({ path: absolute ? trimmed : stored, folder, selection: null, ...(absolute ? { absolute: true } : {}) });
  };

  const attachIncoming = (detail: AttachDetail) => {
    const folder = Boolean(detail.folder);
    const source = detail.project?.trim() ?? "";
    if (detail.relativePath && (!source || !project || sameProject(source, project))) {
      const relative = detail.relativePath.replaceAll("\\", "/");
      if (!isAbsolutePath(relative)) {
        attachDiskPath(relative, folder);
        return;
      }
    }
    if (source && detail.relativePath && project && !sameProject(source, project)) {
      attachDiskPath(joinPath(source, detail.relativePath), folder);
      return;
    }
    attachDiskPath(detail.path, folder);
  };

  const attachFiles = async (files: File[]) => {
    for (const file of files) {
      const existing = filePathOf(file);
      if (existing) {
        attachDiskPath(existing, false);
        continue;
      }
      if (mediaInfo(file.name) || file.type.startsWith("image/") || file.type.startsWith("video/")) {
        const result = await mediaFromFile(project, file);
        if ("media" in result) attachDiskPath(result.media.path, false);
        else note(result.error);
        continue;
      }
      if (file.size > 2_000_000) {
        note(`${file.name || "That file"} is too large to paste. Drop the file instead.`);
        continue;
      }
      try {
        const text = await file.text();
        addAttachment({ path: file.name || "pasted-file", folder: false, selection: text });
      } catch {
        note(`Could not read ${file.name || "that file"}.`);
      }
    }
  };

  const attachPaths = (paths: string[]) => {
    for (const path of paths) attachDiskPath(path, false);
  };

  const mentionActive = mention != null;
  useEffect(() => {
    if (!mentionActive) return;
    for (const tab of Object.values(useEditor.getState().tabs)) {
      if (tab.kind === "agent") useAgents.getState().prepareSession(tab.agent, tab.session);
    }
  }, [mentionActive]);

  useEffect(() => {
    const kind = mention ? mentionSearchKind(mention) : null;
    if (!mention || !kind || !project || !indexReady) {
      setHits((current) => (current.length === 0 ? current : []));
      return;
    }
    const media = mention.filter === "image";
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const recent = useEditor.getState().recent.slice(0, 20);
      void (multiProject ? mentionSearchProjects(project, mention.query, kind, media ? 500 : MENTION_LIMIT) : mentionSearch(project, mention.query, kind, media ? 500 : MENTION_LIMIT, recent))
        .then((result) => {
          if (cancelled) return;
          const next = media ? mediaHits(result, MENTION_LIMIT) : result;
          setHits((current) => (sameHits(current, next) ? current : next));
          setSelected(0);
        })
        .catch(() => {
          if (!cancelled) setHits((current) => (current.length === 0 ? current : []));
        });
    }, mention.query ? 40 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mention, project, indexReady, multiProject]);

  const attachIncomingRef = useRef(attachIncoming);
  attachIncomingRef.current = attachIncoming;
  const attachPathsRef = useRef(attachPaths);
  attachPathsRef.current = attachPaths;

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const onAttach = (event: Event) => {
      const detail = (event as CustomEvent<AttachDetail>).detail;
      if (detail?.path) attachIncomingRef.current(detail);
    };
    node.addEventListener("ce-ade-attach-path", onAttach);
    return () => node.removeEventListener("ce-ade-attach-path", onAttach);
  }, []);

  useEffect(() => {
    if (!visible) return;
    let unlisten: (() => void) | null = null;
    let cancel = false;
    const inside = (position: { x: number; y: number }) => {
      const node = root.current;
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
          setOver(false);
          return;
        }
        const hover = inside(payload.position);
        if (payload.type === "drop") {
          setOver(false);
          if (!hover) return;
          osDropAt.current = Date.now();
          attachPathsRef.current(payload.paths);
          return;
        }
        setOver(hover);
      })
      .then((stopListen) => {
        if (cancel) stopListen();
        else unlisten = stopListen;
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [visible, project]);

  const updateMention = (value: string, caret: number) => {
    let next = parseMention(value.slice(0, caret));
    if (next && fieldRef.current?.ownsMention(next.start, next.start + next.query.length + 1)) next = null;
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
      if (slashRef.current == null) return;
      slashRef.current = null;
      setSlash(null);
      return;
    }
    const next = { start: caret - match[2].length - 1, query: match[2] };
    const current = slashRef.current;
    if (current?.start === next.start && current.query === next.query) return;
    slashRef.current = next;
    setSlash(next);
    setSelected(0);
  };

  const applyComposerEdit = (edit: { text: string; caret: number }) => {
    fieldRef.current?.setText(edit.text, edit.caret);
  };

  const pickSlash = (command: SlashCommand) => {
    if (!slash) return;
    const value = draftRef.current;
    const caret = fieldRef.current?.caret() ?? value.length;
    const next = `${value.slice(0, slash.start)}/${command.id} ${value.slice(caret)}`;
    fieldRef.current?.setText(next, slash.start + command.id.length + 2);
    slashRef.current = null;
    setSlash(null);
  };

  const pickMention = (item: MentionItem, descendFolder = false) => {
    if (!mention) return;
    const value = draftRef.current;
    const caret = fieldRef.current?.caret() ?? value.length;
    if (item.kind === "filter") {
      const token = `@${item.filter.aliases[0]}:`;
      const next = `${value.slice(0, mention.start)}${token}${value.slice(caret)}`;
      fieldRef.current?.setText(next, mention.start + token.length);
      const nextMention = { start: mention.start, query: "", filter: item.filter.id };
      mentionRef.current = nextMention;
      setMention(nextMention);
      setSelected(0);
      return;
    }
    if (item.kind === "skill") {
      const token = `@skill:${item.command.id}`;
      const next = `${value.slice(0, mention.start)}${token} ${value.slice(caret)}`;
      fieldRef.current?.setText(next, mention.start + token.length + 1);
      mentionRef.current = null;
      setMention(null);
      return;
    }
    if (item.kind === "chat") {
      const token = chatMentionToken(item.agent, item.session);
      const next = `${value.slice(0, mention.start)}@${token} ${value.slice(caret)}`;
      fieldRef.current?.setText(next, mention.start + token.length + 2);
      mentionRef.current = null;
      setMention(null);
      useAgents.getState().prepareSession(item.agent, item.session);
      return;
    }
    const hit = item.hit;
    if (hit.folder && descendFolder) {
      const token = `@${hit.path.replaceAll("\\", "/")}/`;
      const next = `${value.slice(0, mention.start)}${token}${value.slice(caret)}`;
      fieldRef.current?.setText(next, mention.start + token.length);
      const nextMention = { start: mention.start, query: `${hit.path.replaceAll("\\", "/")}/`, filter: null };
      mentionRef.current = nextMention;
      setMention(nextMention);
      setSelected(0);
      return;
    }
    const path = hit.path.replaceAll("\\", "/");
    const label = hit.folder ? `${path}/` : path;
    const next = `${value.slice(0, mention.start)}@${label} ${value.slice(caret)}`;
    fieldRef.current?.setText(next, mention.start + label.length + 2);
    mentionRef.current = null;
    setMention(null);
    if (!hit.folder && mediaInfo(hit.path) && /\s/.test(label)) {
      addAttachment({ path: hit.path, folder: false, selection: null, ...(isAbsolutePath(hit.path) ? { absolute: true } : {}) });
    }
  };

  const attachSelection = () => {
    const editor = focusedCodeEditor();
    const modelEditor = editor?.getModel();
    const selection = editor?.getSelection();
    if (!modelEditor || !selection || selection.isEmpty()) return;
    const text = modelEditor.getValueInRange(selection);
    const editorState = useEditor.getState();
    const group = editorState.groups.find((item) => item.id === editorState.activeGroup);
    const tab = group?.active ? editorState.tabs[group.active] : undefined;
    addAttachment({ path: tab?.kind === "file" ? tab.path : "selection", folder: false, selection: text });
  };

  const pickFiles = () => {
    void open({ multiple: true, title: "Attach files" }).then((picked) => {
      if (!picked) return;
      const paths = (Array.isArray(picked) ? picked : [picked]).filter((path): path is string => typeof path === "string" && path.trim().length > 0);
      attachPaths(paths);
    });
  };

  const toggleList = (kind: "bullet" | "number" | "checklist") => {
    const caret = fieldRef.current?.caret() ?? draftRef.current.length;
    applyComposerEdit(toggleListOnLine(draftRef.current, caret, kind));
    setMenu(null);
    fieldRef.current?.focus();
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (isPathDrag(event.dataTransfer.types)) {
      event.preventDefault();
      const dragged = readPathDrag(event.dataTransfer);
      setOver(false);
      if (!dragged?.path) return;
      attachIncoming({ path: dragged.path, relativePath: dragged.path, folder: dragged.folder, project: dragged.project });
      return;
    }
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    setOver(false);
    const paths = files.map((file) => filePathOf(file)).filter((path): path is string => Boolean(path));
    if (paths.length > 0) {
      attachPaths(paths);
      return;
    }
    window.setTimeout(() => {
      if (Date.now() - osDropAt.current < 500) return;
      void attachFiles(files);
    }, 40);
  };

  const submit = () => {
    const text = fieldRef.current?.getText() ?? draftRef.current;
    draftRef.current = text;
    useAiChat.setState({ draft: text });
    void send();
  };

  const noteDraft = (value: string, caret: number) => {
    draftRef.current = value;
    useAiChat.setState({ draft: value });
    const can = value.trim().length > 0;
    if (can !== hasTextRef.current) {
      hasTextRef.current = can;
      setHasText(can);
    }
    updateMention(value, caret);
    updateSlash(value, caret);
  };

  handlersRef.current = {
    onValue: noteDraft,
    onCaret: (caret) => {
      updateMention(draftRef.current, caret);
      updateSlash(draftRef.current, caret);
    },
    onPaste: (event) => {
      const files = clipboardMediaFiles(event.clipboardData);
      if (files.length === 0) return false;
      event.preventDefault();
      void attachFiles(files);
      return true;
    },
    onKeyDown: (event) => {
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
          } else {
            slashRef.current = null;
            setSlash(null);
          }
          return;
        }
      }
      if (mention && indexingMention && event.key === "Escape") {
        event.preventDefault();
        mentionRef.current = null;
        setMention(null);
        return;
      }
      if (event.key === "Escape" && running) {
        event.preventDefault();
        void stop();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        attachSelection();
        return;
      }
      if (event.nativeEvent.isComposing) return;
      const caret = fieldRef.current?.caret() ?? draftRef.current.length;
      if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && chat.autoLists) {
        const edit = indentListOnTab(draftRef.current, caret, false);
        if (edit) {
          event.preventDefault();
          applyComposerEdit(edit);
          return;
        }
      }
      if (event.key === "Tab" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && chat.autoLists) {
        const edit = indentListOnTab(draftRef.current, caret, true);
        if (edit) {
          event.preventDefault();
          applyComposerEdit(edit);
          return;
        }
      }
      if (event.key === "Backspace" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && chat.autoLists) {
        const selection = window.getSelection();
        if (selection?.isCollapsed) {
          const edit = backspaceEmptyListMarker(draftRef.current, caret);
          if (edit) {
            event.preventDefault();
            applyComposerEdit(edit);
            return;
          }
        }
      }
      if (event.key === "Enter") {
        const isSubmit =
          chat.sendKey === "ctrl-enter"
            ? (event.ctrlKey || event.metaKey) && !event.altKey
            : !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (isSubmit) {
          event.preventDefault();
          if (chat.autoLists && chat.sendKey === "enter") {
            const edit = continueListOnEnter(draftRef.current, caret);
            if (edit) {
              applyComposerEdit(edit);
              return;
            }
          }
          submit();
          return;
        }
        event.preventDefault();
        const shouldContinueList = chat.autoLists && !(chat.sendKey === "ctrl-enter" && event.shiftKey);
        if (shouldContinueList) {
          const edit = continueListOnEnter(draftRef.current, caret);
          if (edit) {
            applyComposerEdit(edit);
            return;
          }
        }
        fieldRef.current?.insertText("\n");
      }
    },
  };

  return (
    <div
      id={composerId}
      ref={root}
      data-ai-chat-composer=""
      className="relative z-20 border-t border-zinc-800 px-2 py-2"
      onDragOver={(event) => {
        if (!isPathDrag(event.dataTransfer.types) && !dragHas(event.dataTransfer.types, "Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <div id={sid("ai-chat-composer-box")} className={cn("relative rounded-lg border border-zinc-800 bg-zinc-950", (over || pathOver || tabOver) && "border-sky-500 bg-sky-500/5")}>
        {attachments.length > 0 ? (
          <div id={sid("ai-chat-attachments")} className="flex flex-wrap gap-1 px-2 pt-2">
            {attachments.map((item, index) => (
              <span
                id={sid(`ai-chat-attachment-${index}`)}
                key={`${item.path}:${item.selection ?? ""}:${index}`}
                className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[11px] text-zinc-300"
              >
                <FileIcon id={sid(`ai-chat-attachment-${index}-icon`)} path={item.path} folder={item.folder} size={11} />
                <span id={sid(`ai-chat-attachment-${index}-label`)} className="truncate font-mono" title={item.selection ? `Selection · ${item.path}` : item.path}>
                  {item.selection ? `Selection · ${fileName(item.path)}` : `${fileName(item.path)}${item.folder ? "/" : ""}`}
                </span>
                <button
                  id={sid(`ai-chat-attachment-${index}-remove`)}
                  type="button"
                  aria-label={`Remove ${item.path}`}
                  title="Remove"
                  onClick={() => removeAttachment(item.path, item.selection)}
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
                >
                  <X id={sid(`ai-chat-attachment-${index}-remove-icon`)} size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <AiChatComposerField
          id={sid("ai-chat-input")}
          disabled={disabled}
          spellCheck={chat.spellCheck}
          placeholder={project ? "Ask AI Chat… (@ file, @dir:, @skill:, Ctrl+L selection, paste or drop files)" : "Ask AI Chat… (@skill:, paste or drop files)"}
          nonce={draftNonce}
          apiRef={fieldRef}
          handlersRef={handlersRef}
        />
        {mention && (mentionItems.length > 0 || mentionIndexing || mentionLocal) ? (
          <MentionPopover
            id={sid("ai-chat-mentions")}
            indexing={mentionIndexing ? indexingLabel(indexForProject) : null}
            filter={mention.filter ? mentionFilter(mention.filter) : null}
            items={mentionItems}
            selected={mentionItems.length > 0 ? selected % mentionItems.length : 0}
            onPick={pickMention}
            onHover={setSelected}
          />
        ) : null}
        {slash && slashHits.length > 0 && !mention ? (
          <div id={sid("ai-chat-slash")} className="absolute right-0 bottom-full left-0 z-20 mb-1 max-h-56 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
            <ul id={sid("ai-chat-slash-list")} role="listbox" className="py-1">
              {slashHits.map((command, index) => {
                const key = command.skillId ?? command.id;
                const active = index === selected % slashHits.length;
                return (
                  <li
                    id={domId(sid("ai-chat-slash"), key)}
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
                    <Library id={domId(sid("ai-chat-slash-icon"), key)} size={12} className="shrink-0 text-violet-300" />
                    <span id={domId(sid("ai-chat-slash-command"), key)} className="shrink-0 font-mono">
                      /{command.id}
                    </span>
                    <span id={domId(sid("ai-chat-slash-hint"), key)} className="truncate text-zinc-500">
                      {command.hint}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <div id={sid("ai-chat-composer-actions")} className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <ModelCombobox
            id={sid("ai-chat-model")}
            value={model}
            models={catalog}
            loading={modelsLoading}
            disabled={running}
            compact
            allowCustom
            title="Model"
            onChange={chooseModel}
          />
          {modelsLoading ? (
            <span id={sid("ai-chat-models-loading")} className="flex items-center text-zinc-500" title="Loading models" role="status">
              <Loader2 id={sid("ai-chat-models-loading-icon")} size={12} className="animate-spin" />
            </span>
          ) : (
            <button
              id={sid("ai-chat-models-reload")}
              type="button"
              title="Reload models"
              aria-label="Reload models"
              disabled={running}
              onClick={() => void reloadModels()}
              className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
            >
              <RefreshCw id={sid("ai-chat-models-reload-icon")} size={12} />
            </button>
          )}
          <button
            id={sid("ai-chat-thinking")}
            type="button"
            title={thinking ? `${thinking.label} thinking` : "Thinking is left to the provider"}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "thinking", x: rect.left, y: rect.top, right: rect.right });
            }}
            className="flex h-6 max-w-28 items-center gap-1 rounded px-1.5 text-[11px] text-zinc-400 hover:bg-zinc-800"
          >
            <Brain id={sid("ai-chat-thinking-icon")} size={12} />
            <span id={sid("ai-chat-thinking-label")} className="truncate">{thinking?.label ?? "Default"}</span>
          </button>
          <div id={sid("ai-chat-composer-spacer")} className="flex-1" />
          <button
            id={sid("ai-chat-skills")}
            type="button"
            title={sentSkills > 0 ? `${sentSkills} ${sentSkills === 1 ? "skill is" : "skills are"} sent with each message` : "Skills and information for AI Chat"}
            aria-label="Skills"
            onClick={() => useLayout.getState().showTool("skills")}
            className="flex h-6 items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Library id={sid("ai-chat-skills-icon")} size={13} />
            {sentSkills > 0 ? (
              <span id={sid("ai-chat-skills-count")} className="tabular-nums">
                {sentSkills}
              </span>
            ) : null}
          </button>
          <button
            id={sid("ai-chat-list-menu")}
            type="button"
            title="Insert or toggle a list"
            aria-label="Lists"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "list", x: rect.left, y: rect.top, right: rect.right });
            }}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <List id={sid("ai-chat-list-menu-icon")} size={13} />
          </button>
          <button
            id={sid("ai-chat-attach")}
            type="button"
            title="Attach files"
            aria-label="Attach files"
            onClick={pickFiles}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Paperclip id={sid("ai-chat-attach-icon")} size={13} />
          </button>
          {running ? (
            <button
              id={sid("ai-chat-stop")}
              type="button"
              title="Stop (Esc)"
              aria-label="Stop"
              onClick={() => void stop()}
              className="flex size-7 items-center justify-center rounded-md bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
            >
              {preparing ? <Loader2 id={sid("ai-chat-stop-spinner")} size={13} className="animate-spin" /> : <Square id={sid("ai-chat-stop-icon")} size={11} fill="currentColor" />}
            </button>
          ) : (
            <button
              id={sid("ai-chat-send")}
              type="button"
              title={chat.sendKey === "ctrl-enter" ? "Send (Ctrl+Enter)" : "Send (Enter)"}
              aria-label="Send"
              disabled={!canSend}
              onClick={() => submit()}
              className="flex size-7 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:bg-zinc-800 disabled:text-zinc-600"
            >
              <ArrowUp id={sid("ai-chat-send-icon")} size={14} />
            </button>
          )}
        </div>
      </div>
      {menu?.kind === "thinking" ? (
        <ContextMenu id={sid("ai-chat-thinking-menu")} label="Thinking" x={menu.x} y={menu.y} anchorRight={menu.right} above onClose={() => setMenu(null)}>
          <ContextMenuItem
            id={sid("ai-chat-thinking-default")}
            icon={<Brain className={settings.thinking ? undefined : "text-sky-400"} />}
            label="Default"
            title="Leave the thinking level to the provider."
            onClick={() => {
              chooseThinking("");
              setMenu(null);
            }}
          />
          {THINKING_LEVELS.map((level) => (
            <ContextMenuItem
              id={sid(`ai-chat-thinking-${level.id}`)}
              key={level.id}
              icon={<Brain id={sid(`ai-chat-thinking-${level.id}-glyph`)} className={level.id === settings.thinking ? "text-sky-400" : undefined} />}
              label={level.label}
              onClick={() => {
                chooseThinking(level.id);
                setMenu(null);
              }}
            />
          ))}
        </ContextMenu>
      ) : null}
      {menu?.kind === "list" ? (
        <ContextMenu id={sid("ai-chat-list-menu-popup")} label="Lists" x={menu.x} y={menu.y} anchorRight={menu.right} above onClose={() => setMenu(null)}>
          <ContextMenuItem id={sid("ai-chat-list-bullet")} icon={<List size={14} />} label="Bullet list" title="Start or toggle a bullet list (- )" onClick={() => toggleList("bullet")} />
          <ContextMenuItem id={sid("ai-chat-list-number")} icon={<ListOrdered size={14} />} label="Numbered list" title="Start or toggle a numbered list (1. )" onClick={() => toggleList("number")} />
          <ContextMenuItem id={sid("ai-chat-list-checklist")} icon={<CheckSquare size={14} />} label="Checklist" title="Start or toggle a checklist (- [ ] )" onClick={() => toggleList("checklist")} />
        </ContextMenu>
      ) : null}
    </div>
  );
}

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
              id={domId(`${id}-item`, item.key)}
              key={item.key}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(item, item.kind === "path" && item.hit.folder);
              }}
              onMouseEnter={() => onHover(index)}
              className={cn(
                "flex cursor-pointer items-center gap-2 px-2 py-1 text-xs",
                item.kind === "filter" && index > 0 && items[index - 1]?.kind !== "filter" && "mt-1 border-t border-zinc-800 pt-1.5",
                index === selected ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300",
              )}
            >
              <MentionRow id={domId(`${id}-row`, item.key)} item={item} />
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

function MentionRow({ id, item }: { id: string; item: MentionItem }) {
  if (item.kind === "filter") {
    return (
      <>
        <AtSign id={`${id}-icon`} size={12} className="shrink-0 text-sky-300" />
        <span id={`${id}-name`} className="shrink-0 font-mono">
          @{item.filter.aliases[0]}:
        </span>
        <span id={`${id}-path`} className="min-w-0 flex-1 truncate text-zinc-500">
          {item.filter.hint}
        </span>
      </>
    );
  }
  if (item.kind === "skill") {
    return (
      <>
        <Library id={`${id}-icon`} size={12} className="shrink-0 text-violet-300" />
        <span id={`${id}-name`} className="shrink-0">
          {item.command.label}
        </span>
        <span id={`${id}-path`} className="truncate text-zinc-500">
          {item.command.hint}
        </span>
      </>
    );
  }
  if (item.kind === "chat") {
    return (
      <>
        <MessageCircle id={`${id}-icon`} size={12} className="shrink-0 text-sky-300" />
        <span id={`${id}-name`} className="min-w-0 truncate">
          {item.title}
        </span>
        <span id={`${id}-path`} className="min-w-0 flex-1 truncate text-zinc-500">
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
      <FileIcon id={`${id}-icon`} path={hit.path} folder={hit.folder} size={12} />
      <span id={`${id}-name`} className="shrink-0">
        <MarkedText id={`${id}-name-text`} text={name} indices={hit.indices} offset={nameOffset} />
        {hit.folder ? "/" : ""}
      </span>
      <span id={`${id}-path`} className="min-w-0 flex-1 truncate text-zinc-500">
        <MarkedText id={`${id}-path-text`} text={hit.folder ? `${hit.path}/` : hit.path} indices={hit.indices} offset={0} />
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
