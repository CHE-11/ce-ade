import { ChatModeArena } from "./ChatModeArena";
import { arenaProblem } from "../useChatArena";
import { ChatModeFastToggle } from "./ChatModeFastToggle";
import { ChatModeAttachmentDialog } from "./ChatModeAttachmentDialog";
import { Bookmark, Check, Clipboard, Columns3, Copy, Pencil, Scissors } from "lucide-react";
import { aiChatChip, aiChatDraft, aiChatPaste } from "@/lib/ai-chat-transfer";
import { captureEdit, editHasSelection, restoreEdit, type SavedEdit } from "@/lib/composer-edit";
import { copyDraft, hasInput, pastedDraft, readDraftClipboard, type ComposerTransfer } from "@/lib/composer-transfer";
import { usePlugins } from "@/lib/stores/plugins";
import { pluginCommands } from "@/lib/plugins/configuration";
import { MENTION_LIMIT, useMentionSearch, type OpenMention } from "../../../lib/use-mention-search";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUp, AtSign, Bot, CheckSquare, Library, List, ListOrdered, Loader2, MessageCircle, Paperclip, Square, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { AgentModelQuote, AiChatAttachment } from "../../../../../types/git";
import type { MentionHit } from "../../../../../types/workbench";
import { clipboardMediaFiles, mediaFromFile, mediaInfo } from "@/lib/agent-media";
import {
  localScore,
  mentionFilter,
  parseMention,
  rankPaths,
  suggestFilters,
  type MentionFilter,
  type ParsedMention,
} from "@/lib/agent-mentions";
import { ImageInputNotice } from "../../ModelInputs";
import { aiChatPresetChoices, modelIgnore, rejectsImages, THINKING_LEVELS } from "@/lib/agent-models";
import { filterSlashCommands, skillMentionCommands, slashCommands, type SlashCommand } from "@/lib/agent-slash";
import { chatHasImages, chatTabSelection, hiddenAiChatModels, shownAiChatModels } from "@/lib/ai-chat-models";
import { cn } from "@/lib/cn";
import { backspaceEmptyListMarker, continueListOnEnter, indentListOnTab, toggleListOnLine } from "@/lib/composer-lists";
import { fileName, isAbsolutePath, joinPath, relativeTo, sameProject } from "@/lib/paths";
import { usePathDragComposer } from "@/lib/path-drag";
import { droppedFileReference, fileReferenceLabel, projectFileReference } from "@/lib/api-chat-project-files";
import { useProjects } from "@/lib/stores/projects";
import { importChatFiles } from "@/lib/chat-mode-paste";
import { useChatResources, useChatSession } from "./ChatModeSession";
import { useEditor } from "@/lib/stores/editor";
import { useLayout } from "@/lib/stores/layout";
import { indexingLabel } from "@/lib/stores/project-index";
import { useSettings } from "@/lib/stores/settings";
import { useSkills } from "@/lib/stores/skills";
import { useTabComposerOver } from "@/lib/tab-drag";
import { domId } from "@/lib/tree";
import { dragHas, isPathDrag, readPathDrag } from "@/lib/workbench-drag";
import { ComposerInput, type ComposerInputHandle } from "../../Agent/ComposerInput";
import { useSuggestionScroll } from "../../Agent/AgentComposerSuggestions";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { ThinkingLevelIcon, thinkingLevelColor } from "../../ThinkingLevelIcon";
import { FileIcon } from "../../Editor/FileIcon";
import { focusedCodeEditor } from "../../Editor/CodeEditor";
import { ModelCombobox } from "../../Settings/ModelCombobox";

const CHAT_MODES = [
  { id: "ask", label: "Ask", icon: MessageCircle, color: "text-green-400", hint: "Ask questions without changing files." },
  { id: "agent", label: "Agent", icon: Bot, color: "text-purple-400", hint: "Review edits to text files attached to this message only." },
  { id: "arena", label: "Arena", icon: Columns3, color: "text-sky-300", hint: "Compare models in separate Ask tabs." },
] as const;

type Props = {
  onOpenSettings: () => void;
  onRunArena: () => void;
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
  | { kind: "skill"; key: string; command: SlashCommand };

function pathItem(hit: MentionHit): MentionItem {
  return { kind: "path", key: `${hit.folder ? "folder" : "file"}:${hit.path}`, hit };
}

function openMentionItem(item: OpenMention): MentionItem {
  return pathItem({ path: item.path, score: 0, indices: [], folder: false });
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
  open: "No open files match",
  recent: "No recent files match",
  skill: "No skills match. Add one in the Skills panel.",
};

type ComposerFieldApi = {
  getText: () => string;
  syncText: () => string;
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
  const { useAiChat } = useChatSession();
  const inputRef = useRef<ComposerInputHandle>(null);
  const [text, setText] = useState(() => useAiChat.getState().draft);
  const textRef = useRef(text);
  textRef.current = text;

  // WebView2 accessibility edits can change the contenteditable without an input event.
  function syncText() {
    const next = inputRef.current?.readValue() ?? textRef.current;
    if (next !== textRef.current) {
      textRef.current = next;
      setText(next);
      handlersRef.current.onValue(next, next.length);
    }
    return next;
  }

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
      syncText,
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
      onBlur={syncText}
      onPaste={(event) => handlersRef.current.onPaste(event)}
      onKeyDown={(event) => handlersRef.current.onKeyDown(event)}
    />
    </div>
  );
});

export function ChatModeComposer({ sid, project, disabled, visible, onRunArena, onOpenSettings }: Props) {
  const { useAiChat, chatFolder, scoped } = useChatSession();
  const resources = useChatResources();
  const importing = useAiChat(state => state.importing);
  const draftNonce = useAiChat((state) => state.draftNonce);
  const owner = useAiChat((state) => state.project);
  const [editMenu, setEditMenu] = useState<{
    x: number; y: number; edit: SavedEdit | null; chip: ComposerTransfer | null; draft: ComposerTransfer | null;
  } | null>(null);
  const pasteVersion = useRef(0);
  const [preview, setPreview] = useState<AiChatAttachment | null>(null);
  useLayoutEffect(() => {
    setPreview(null);
    setEditMenu(null);
    return () => { pasteVersion.current++; };
  }, [owner, project, chatFolder, draftNonce, visible]);
  const attachments = useAiChat((state) => state.attachments);
  const running = useAiChat((state) => state.phase !== "idle" || Boolean(state.turnId));
  const editFiles = useAiChat(state => state.editFiles);
  const previousFiles = useAiChat(state => {
    if (!chatFolder || !state.editFiles || running || !state.conversation) return;
    const { messages } = state.conversation;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") return messages[i].attachments;
    }
  });
  const reattach = previousFiles?.filter(item => !item.absolute && !item.folder && item.selection == null &&
    (!item.path.includes(":") || projectFileReference(item.path)) && !attachments.some(attached => attached.path === item.path));
  const attachmentLabel = (path: string) => fileReferenceLabel(path, useProjects.getState().projects);
  const tabOptions = useAiChat(state => state.tabOptions);
  const savedModel = useAiChat(state => state.conversation?.model);
  const arena = tabOptions.arena;
  const mode = CHAT_MODES[arena ? 2 : editFiles ? 1 : 0];
  const ModeIcon = mode.icon;
  const preparing = useAiChat((state) => state.phase === "preparing");
  const models = useAiChat((state) => state.models);
  const modelsLoading = useAiChat((state) => state.modelsLoading);
  const addAttachment = useAiChat((state) => state.addAttachment);
  const removeAttachment = useAiChat((state) => state.removeAttachment);
  const send = useAiChat((state) => state.send);
  const stop = useAiChat((state) => state.stop);
  const chooseModel = useAiChat((state) => state.chooseModel);
  const chooseFast = useAiChat((state) => state.chooseFast);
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
  const [selected, setSelected] = useState(0);
  const [over, setOver] = useState(false);
  const presetButton = useRef<HTMLButtonElement>(null);
  const configured = useAiChat(state => state.status?.keys.some(key => key.provider === "vercel" && key.configured) === true);
  const [menu, setMenu] = useState<{ kind: "preset" | "thinking" | "list" | "mode"; x: number; y: number; right: number } | null>(null);
  useEffect(() => {
    if (!visible || running) setMenu(current => current?.kind === "mode" || current?.kind === "preset" ? null : current);
  }, [visible, running]);
  const hidden = hiddenAiChatModels(settings, "vercel");
  const ignored = useMemo(() => modelIgnore(settings.modelIgnore, "vercel", models), [settings.modelIgnore, models]);
  const problem = arena && arena.some(choice => ignored(choice.model))
    ? "Choose a different model for each row excluded by Model Ignore." : arena ? arenaProblem(arena) : null;
  const shownModels = useMemo(() => shownAiChatModels(models, hidden, ignored), [models, hidden, ignored]);
  const selection = chatTabSelection(settings, models, tabOptions, scoped ? savedModel : undefined, ignored);
  const { model } = selection;
  const thinking = THINKING_LEVELS.find((level) => level.id === selection.thinking);
  const catalog = useMemo<AgentModelQuote[]>(
    () =>
      shownModels.map((item) => ({
        ...item,
        name: item.name || item.id,
        inputPerMillion: item.inputPerMillion ?? Number.NaN,
        outputPerMillion: item.outputPerMillion ?? Number.NaN,
      })),
    [shownModels],
  );
  const noImages = (arena?.map(choice => choice.model.trim()) ?? [model]).find(id => rejectsImages(id, models));
  const imageBlocked = !!noImages && chatHasImages(attachments, owner);
  const canSend = !imageBlocked && !problem && !importing && !disabled && !running && (hasText || attachments.length > 0);
  const composerId = sid("ai-chat-composer");
  const wasRunning = useRef(false);
  const skills = useSkills((state) => state.skills);
  const plugins = usePlugins(state=>state.items);
  const allSlashCommands = useMemo(() => {
    const commands = slashCommands(chatFolder ? resources.skills : skills).filter(command => command.kind === "skill");
    return chatFolder ? commands : [...commands, ...pluginCommands(plugins, project, "aichat")];
  }, [skills, plugins, project, chatFolder, resources.skills]);
  const slashQuery = slash?.query ?? null;
  const slashHits = useMemo(() => (slashQuery == null ? [] : filterSlashCommands(allSlashCommands, slashQuery)), [allSlashCommands, slashQuery]);
  const slashScroll = useSuggestionScroll(selected, slashHits);
  const mentionRoot = chatFolder ? resources.filesRoot ?? null : project;
  const { openMentions, openFiles, hits, indexReady, indexForProject, pending, failed } =
    useMentionSearch(mentionRoot, mention, visible, chatFolder ? "chat" : "local");
  useEffect(() => { setSelected(0); }, [hits]);
  const mentionItems = useMemo<MentionItem[]>(() => {
    if (!mention) return [];
    const filters: MentionItem[] = mention.filter ? [] : suggestFilters(mention.query).map((filter) => ({ kind: "filter", key: `filter:${filter.id}`, filter }));
    if (chatFolder && mention.filter !== "skill") {
      if (mention.filter === "open") return rankPaths(resources.openFiles, mention.query, MENTION_LIMIT).map(pathItem);
      const choices = filters.filter(item => item.kind === "filter" && ["skill", "image", "file", "open"].includes(item.filter.id));
      const paths = mention.filter === "image" ? resources.files.filter(path => mediaInfo(path)) : resources.files;
      const imports = rankPaths(paths, mention.query, MENTION_LIMIT);
      // Keep both sources reachable even when either has a full page of matches.
      const matches = hits.flatMap((hit, i) => imports[i] ? [hit, imports[i]] : [hit]);
      matches.push(...imports.slice(hits.length));
      const files = matches.slice(0, MENTION_LIMIT).map(pathItem);
      return mention.query ? [...files, ...choices] : [...choices, ...files];
    }
    if (mention.filter === "open") return openMentions.map(openMentionItem);
    if (mention.filter === "recent") return rankPaths(useEditor.getState().recent, mention.query, MENTION_LIMIT).map(pathItem);
    if (mention.filter === "skill") {
      const ranked: { command: SlashCommand; score: number }[] = [];
      for (const command of skillMentionCommands(allSlashCommands)) {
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
    const openItems = openMentions.map(openMentionItem);
    const files = hits.filter((hit) => !hit.folder && !openFiles.has(hit.path)).map(pathItem);
    const folders = hits.filter((hit) => hit.folder).map(pathItem);
    return [...openItems, ...files, ...folders, ...filters];
  }, [mention, hits, openMentions, openFiles, allSlashCommands, chatFolder, resources.files, resources.openFiles]);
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
    if (chatFolder) return note("Attach files from the Chat panel.");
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
    if (chatFolder) {
      if (detail.folder) return note("Drop individual files, not folders.");
      const path = droppedFileReference(detail, resources.filesRoot, useProjects.getState().projects);
      if (!path) return note("Drop a file from a local project or from Chat files.");
      addAttachment({ path, folder: false, selection: null });
      fieldRef.current?.focus();
      return;
    }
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

  async function pasteIntoProject(files?: File[]) {
    if (!chatFolder) return false;
    useAiChat.setState(state => ({ importing: state.importing + 1, error: null }));
    try {
      const count = await importChatFiles(chatFolder, owner, files ?? [], path =>
        addAttachment({ path, folder: false, selection: null }));
      return count > 0;
    } catch (error) {
      note(String(error));
      return true;
    } finally {
      resources.imported();
      useAiChat.setState(state => ({ importing: state.importing - 1 }));
    }
  }

  const attachFiles = async (files: File[]) => {
    if (chatFolder) return pasteIntoProject(files);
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
    for (const path of paths) attachIncoming({ path });
  };

  const attachIncomingRef = useRef(attachIncoming);
  attachIncomingRef.current = attachIncoming;
  const attachPathsRef = useRef(attachPaths);
  attachPathsRef.current = attachPaths;
  const canDrop = visible && !disabled;
  const canDropRef = useRef(canDrop);
  canDropRef.current = canDrop;

  useEffect(() => {
    const node = root.current;
    if (!node || !canDrop) return;
    const onAttach = (event: Event) => {
      const detail = (event as CustomEvent<AttachDetail | AttachDetail[]>).detail;
      for (const item of Array.isArray(detail) ? detail : [detail]) {
        if (item?.path) attachIncomingRef.current(item);
      }
    };
    node.addEventListener("ce-ade-attach-path", onAttach);
    return () => node.removeEventListener("ce-ade-attach-path", onAttach);
  }, [canDrop]);

  useEffect(() => {
    if (!canDrop) return;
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
        if (cancel || !canDropRef.current) return;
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
  }, [canDrop]);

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

  function startSuggestion(trigger: "@" | "/") {
    const field = fieldRef.current;
    if (!field) return;
    const text = field.getText();
    const caret = field.caret();
    const before = text.slice(0, caret);
    const prefix = before && !/\s$/.test(before) ? " " : "";
    const after = text.slice(caret);
    const next = before + prefix + trigger + (after && !/^\s/.test(after) ? " " : "") + after;
    field.focus();
    field.setText(next, caret + prefix.length + 1);
  }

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
    if (chatFolder) {
      if (hit.folder) return note("Attach individual files. Folders are not shared with chat.");
      addAttachment({ path, folder: false, selection: null });
      fieldRef.current?.setText(value.slice(0, mention.start) + value.slice(caret), mention.start);
      mentionRef.current = null;
      setMention(null);
      return;
    }
    const label = hit.folder ? `${path}/` : path;
    const next = `${value.slice(0, mention.start)}@${label} ${value.slice(caret)}`;
    fieldRef.current?.setText(next, mention.start + label.length + 2);
    mentionRef.current = null;
    setMention(null);
    if (!chatFolder && !hit.folder && mediaInfo(hit.path) && /\s/.test(label)) {
      addAttachment({ path: hit.path, folder: false, selection: null, ...(isAbsolutePath(hit.path) ? { absolute: true } : {}) });
    }
  };

  const attachSelection = () => {
    if (chatFolder) return;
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
    if (!canDrop) return;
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
    const version = pasteVersion.current;
    window.setTimeout(() => {
      if (!canDropRef.current || version !== pasteVersion.current || Date.now() - osDropAt.current < 500) return;
      void attachFiles(files);
    }, 40);
  };

  const submit = () => {
    const text = fieldRef.current?.syncText() ?? draftRef.current;
    draftRef.current = text;
    useAiChat.setState({ draft: text });
    if (disabled || running || importing || problem || imageBlocked || !visible) return;
    if (arena) onRunArena();
    else void send();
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

  function pasteInput(value: ComposerTransfer | string) {
    if (typeof value === "string") {
      fieldRef.current?.insertText(value);
      return;
    }
    const restored = aiChatPaste(value);
    if (restored.text) fieldRef.current?.insertText(restored.text);
    restored.attachments.filter(item => !chatFolder || (!item.absolute && !item.folder && item.selection == null &&
      (resources.files.includes(item.path) || projectFileReference(item.path)))).forEach(addAttachment);
  }

  function copyInput(value: ComposerTransfer) {
    setEditMenu(null);
    void copyDraft(owner, value).catch(() => {
      if (useAiChat.getState().project === owner) useAiChat.setState({ error: "Could not copy to the clipboard." });
    });
  }

  function runEdit(command: "cut" | "copy" | "paste" | "selectAll") {
    const edit = editMenu?.edit;
    setEditMenu(null);
    if (!edit || !edit.element.isConnected) return;
    restoreEdit(edit);
    if (document.execCommand(command) || command !== "paste") return;
    const version = ++pasteVersion.current;
    const before = fieldRef.current?.getText();
    void (async () => {
      if (chatFolder && await pasteIntoProject()) return;
      const value = await readDraftClipboard(owner);
      if (version !== pasteVersion.current || document.activeElement !== edit.element ||
          before !== fieldRef.current?.getText()) return;
      restoreEdit(edit);
      pasteInput(value);
    })().catch(() => {
      if (version === pasteVersion.current) useAiChat.setState({ error: "Could not read the clipboard." });
    });
  }

  handlersRef.current = {
    onValue: noteDraft,
    onCaret: (caret) => {
      updateMention(draftRef.current, caret);
      updateSlash(draftRef.current, caret);
    },
    onPaste: (event) => {
      pasteVersion.current++;
      const value = pastedDraft(event.clipboardData, owner);
      if (value) {
        event.preventDefault();
        pasteInput(value);
        return true;
      }
      const files = clipboardMediaFiles(event.clipboardData);
      if (files.length === 0) {
        if (!chatFolder || event.clipboardData.getData("text/plain")) return false;
        event.preventDefault();
        void pasteIntoProject();
        return true;
      }
      event.preventDefault();
      void attachFiles(files);
      return true;
    },
    onKeyDown: (event) => {
      if (chatFolder && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
        const version = ++pasteVersion.current;
        window.setTimeout(() => {
          if (version === pasteVersion.current) void pasteIntoProject();
        }, 100);
      }
      const mentionOpen = Boolean(mention && mentionItems.length > 0);
      const picking = event.key === "Enter" || (event.key === "Tab" && !event.shiftKey);
      if (picking && pending && (!mentionOpen || mention?.query)) {
        event.preventDefault();
        return;
      }
      const slashOpen = Boolean(slash && slashHits.length > 0 && !mention);
      if (mentionOpen || slashOpen) {
        const count = mentionOpen ? mentionItems.length : slashHits.length;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setSelected((current) => (current + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
          return;
        }
        if (picking) {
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
      if (mention && event.key === "Escape") {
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
      onContextMenu={(event) => {
        if (!(event.target instanceof Element)) return;
        const input = event.target.closest("[data-composer-input]");
        const chip = event.target.closest<HTMLElement>("[data-attachment-id], [data-mention-token]");
        if (!input && !chip) return;
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
        setEditMenu({
          x: event.clientX, y: event.clientY, edit: input ? captureEdit(event.target) : null,
          chip: chip ? aiChatChip(attachments, chip.dataset) : null,
          draft: input ? aiChatDraft(fieldRef.current?.getText() ?? draftRef.current, attachments) : null,
        });
      }}
      className="relative z-20 border-t border-zinc-800 px-2 py-2"
      onDragOver={(event) => {
        if (!canDrop || (!isPathDrag(event.dataTransfer.types) && !dragHas(event.dataTransfer.types, "Files"))) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <div id={sid("ai-chat-composer-box")} className={cn("relative rounded-lg border border-zinc-800 bg-zinc-950", canDrop && (over || pathOver || tabOver) && "border-sky-500 bg-sky-500/5")}>
        <ImageInputNotice id={sid("ai-chat-image-notice")} model={noImages} />
        {importing > 0 && <p id={sid("chat-importing")} role="status" className="px-3 pt-2 text-xs text-zinc-400">Adding files…</p>}
        {!!reattach?.length && <div id={sid("ai-chat-reattach")} className="flex flex-wrap gap-1 px-2 pt-2">
          {reattach.map((item, index) => (
            <button id={sid(`ai-chat-reattach-${index}`)} key={item.path} type="button" title={`Reattach ${attachmentLabel(item.path)}`}
              className="flex max-w-full items-center gap-1 rounded border border-dashed border-zinc-700 px-1.5 py-0.5 text-[length:var(--chat-text-size)] text-zinc-400 hover:border-sky-500 hover:text-sky-300"
              onClick={() => {
                addAttachment({ path: item.path, folder: false, selection: null });
                fieldRef.current?.focus();
              }}>
              <Paperclip id={sid(`ai-chat-reattach-icon-${index}`)} size="0.92em" />
              <span id={sid(`ai-chat-reattach-label-${index}`)} className="truncate">Reattach {fileName(item.path)}</span>
            </button>
          ))}
        </div>}
        {attachments.length > 0 ? (
          <div id={sid("ai-chat-attachments")} className="flex flex-wrap gap-1 px-2 pt-2">
            {attachments.map((item, index) => (
              <span
                id={sid(`ai-chat-attachment-${index}`)}
                data-attachment-id={index}
                key={`${item.path}:${item.selection ?? ""}:${index}`}
                className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[length:var(--chat-text-size)] text-zinc-300"
              >
                <button
                  id={sid(`ai-chat-attachment-${index}-view`)}
                  type="button"
                  aria-haspopup="dialog"
                  title={item.selection ? `Selection · ${attachmentLabel(item.path)}` : attachmentLabel(item.path)}
                  onClick={() => setPreview(item)}
                  className="flex min-w-0 cursor-pointer items-center gap-1 rounded hover:text-sky-300 focus-visible:outline-sky-400"
                >
                  <FileIcon id={sid(`ai-chat-attachment-${index}-icon`)} path={item.path} folder={item.folder} size="0.92em" />
                  <span id={sid(`ai-chat-attachment-${index}-label`)} className="truncate font-mono">
                    {item.selection ? `Selection · ${fileName(item.path)}` : `${fileName(item.path)}${item.folder ? "/" : ""}`}
                  </span>
                </button>
                <button
                  id={sid(`ai-chat-attachment-${index}-remove`)}
                  type="button"
                  aria-label={`Remove ${item.path}`}
                  title="Remove"
                  onClick={() => removeAttachment(item.path, item.selection)}
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
                >
                  <X id={sid(`ai-chat-attachment-${index}-remove-icon`)} size="0.83em" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {visible && preview && attachments.includes(preview) && (
          <ChatModeAttachmentDialog id={sid("ai-chat-attachment-viewer")} item={preview}
            project={chatFolder ? owner : project} chatFolder={chatFolder} onClose={() => setPreview(null)} />
        )}
        <AiChatComposerField
          id={sid("ai-chat-input")}
          disabled={disabled}
          spellCheck={chat.spellCheck}
          placeholder={arena ? "Ask all selected models…" : chatFolder ? "Ask anything…  Drop project files · @ files · / skills" : project ? "Ask AI Chat… (@ file, @dir:, @skill:, Ctrl+L selection, paste or drop files)" : "Ask AI Chat… (@skill:, paste or drop files)"}
          nonce={draftNonce}
          apiRef={fieldRef}
          handlersRef={handlersRef}
        />
        {mention ? (
          <MentionPopover
            id={sid("ai-chat-mentions")}
            indexing={pending ? indexReady ? "Searching files…" : indexingLabel(indexForProject) : null}
            failed={failed}
            filter={mention.filter ? mentionFilter(mention.filter) : null}
            items={mentionItems}
            selected={mentionItems.length > 0 ? selected % mentionItems.length : 0}
            onPick={pickMention}
            onHover={setSelected}
          />
        ) : null}
        {slash && slashHits.length > 0 && !mention ? (
          <div id={sid("ai-chat-slash")} ref={slashScroll.popupRef} className="absolute right-0 bottom-full left-0 z-20 mb-1 max-h-56 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
            <ul id={sid("ai-chat-slash-list")} role="listbox" className="py-1">
              {slashHits.map((command, index) => {
                const key = command.skillId ?? command.id;
                const active = index === selected % slashHits.length;
                return (
                  <li
                    id={domId(sid("ai-chat-slash"), key)}
                    ref={active ? slashScroll.selectedRef : null}
                    key={key}
                    role="option"
                    aria-selected={active}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      pickSlash(command);
                    }}
                    onMouseMove={() => setSelected(index)}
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
        {arena && <ChatModeArena id={sid("ai-chat-arena")} choices={arena} models={catalog} excludedIds={hidden} ignored={ignored} loading={modelsLoading}
          problem={problem} onChange={choices => useAiChat.setState({ tabOptions: { ...tabOptions, arena: choices } })} />}
        <div id={sid("ai-chat-composer-actions")} className="flex flex-wrap items-center gap-0.5 px-1.5 pb-1.5">
          {!arena && <button id={sid("ai-chat-preset-picker")} ref={presetButton} type="button" disabled={running}
            aria-label="Presets" title="Presets" aria-haspopup="menu" aria-expanded={menu?.kind === "preset"}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu(menu?.kind === "preset" ? null : { kind: "preset", x: rect.left, y: rect.top, right: rect.right });
            }}>
            <Bookmark id={sid("ai-chat-preset-icon")} size={14} />
          </button>}
          {!arena && <ModelCombobox
            id={sid("ai-chat-model")}
            value={model}
            models={catalog}
            loading={modelsLoading}
            disabled={running}
            compact
            allowCustom
            excludedIds={hidden}
            ignored={ignored}
            emptyLabel={settings.modelIgnore?.trim() ? "Choose a model" : undefined}
            title="Model"
            onChange={chooseModel}
          />}
          {modelsLoading && (
            <span id={sid("ai-chat-models-loading")} className="flex items-center text-zinc-500" title="Loading models" role="status">
              <Loader2 id={sid("ai-chat-models-loading-icon")} size={12} className="animate-spin" />
            </span>
          )}
          <div id={sid("ai-chat-composer-mode-thinking")} className="inline-flex shrink-0 items-center gap-0.5">
            {!arena && <button
              id={sid("ai-chat-thinking")}
              disabled={running}
              type="button"
              aria-label={`Thinking level: ${thinking?.label ?? "Default"}`}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === "thinking"}
              title={thinking ? `${thinking.label} thinking` : "Default thinking is left to the provider"}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ kind: "thinking", x: rect.left, y: rect.top, right: rect.right });
              }}
              className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50", thinkingLevelColor(thinking?.id))}
            >
              <ThinkingLevelIcon id={sid("ai-chat-thinking-icon")} level={thinking?.id} size={14} />
              <span id={sid("ai-chat-thinking-label")}>{thinking?.label ?? "Default"}</span>
            </button>}
            <button
              id={sid("ai-chat-mode")}
              type="button"
              title={`${mode.label} mode. ${mode.hint}`}
              aria-label={`Chat mode, ${mode.label}`}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === "mode"}
              disabled={running}
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ kind: "mode", x: rect.left, y: rect.top, right: rect.right });
              }}
              className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50", mode.color)}
            >
              <ModeIcon id={sid("ai-chat-mode-icon")} size={14} />
              <span id={sid("ai-chat-mode-label")}>{mode.label}</span>
            </button>
          </div>
          {!arena && <ChatModeFastToggle id={sid("ai-chat-fast")} model={model} models={shownModels}
            active={selection.fast} onChange={chooseFast} />}
          <div id={sid("ai-chat-composer-spacer")} className="flex-1" />
          {!chatFolder && <button
            id={sid("ai-chat-skills")}
            type="button"
            title="AI Chat only uses skills you mention with @skill:name or /name"
            aria-label="Skills"
            onClick={() => useLayout.getState().showTool("skills")}
            className="flex h-6 items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Library id={sid("ai-chat-skills-icon")} size={13} />
          </button>}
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
          {chatFolder ? <>
            <button id={sid("mention-file")} type="button" title="Mention a file or skill (@)" aria-label="Mention a file or skill"
              className="grid size-6 place-items-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-white" onClick={() => startSuggestion("@")}>
              <AtSign id={sid("mention-file-icon")} size={13} />
            </button>
            <button id={sid("mention-skill")} type="button" title="Use a skill (/)" aria-label="Use a skill"
              className="grid size-6 place-items-center rounded font-mono text-sm text-zinc-400 hover:bg-zinc-800 hover:text-white" onClick={() => startSuggestion("/")}>/</button>
            <button id={sid("paste-files")} type="button" title="Paste files or images into this project" aria-label="Paste files or images" disabled={!!importing}
              className="grid size-6 place-items-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-50"
              onClick={() => void pasteIntoProject().then(added => { if (!added) note("Copy a file or image, then paste it here."); })}>
              <Clipboard id={sid("paste-files-icon")} size={13} />
            </button>
          </> : <button
            id={sid("ai-chat-attach")}
            type="button"
            title="Attach files"
            aria-label="Attach files"
            onClick={pickFiles}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Paperclip id={sid("ai-chat-attach-icon")} size={13} />
          </button>}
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
              title={problem ?? `${arena ? "Run Arena" : "Send"} (${chat.sendKey === "ctrl-enter" ? "Ctrl+Enter" : "Enter"})`}
              aria-label={arena ? `Run Arena in ${arena.length} new Ask tabs` : "Send"}
              disabled={!canSend}
              onClick={() => submit()}
              className={cn("flex h-7 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:bg-zinc-800 disabled:text-zinc-600",
                arena ? "gap-1 px-2 text-xs font-medium" : "w-7")}
            >
              {arena && `Run ${arena.length}`}
              <ArrowUp id={sid("ai-chat-send-icon")} size={14} />
            </button>
          )}
        </div>
      </div>
      {visible && editMenu && (
        <ContextMenu id={sid("ai-chat-input-menu")} label="AI Chat input" x={editMenu.x} y={editMenu.y} onClose={() => setEditMenu(null)}>
          {editMenu.chip && <ContextMenuItem id={sid("ai-chat-input-copy-attachment")} icon={<Copy />} label="Copy attachment" onClick={() => copyInput(editMenu.chip!)} />}
          {editMenu.draft && <ContextMenuItem id={sid("ai-chat-copy-input")} icon={<Copy />} label="Copy input with attachments" disabled={!hasInput(editMenu.draft)} onClick={() => copyInput(editMenu.draft!)} />}
          {editMenu.edit && (
            <>
              <ContextMenuItem id={sid("ai-chat-input-cut")} icon={<Scissors />} label="Cut" disabled={!editHasSelection(editMenu.edit)} onClick={() => runEdit("cut")} />
              <ContextMenuItem id={sid("ai-chat-input-copy")} icon={<Copy />} label="Copy" disabled={!editHasSelection(editMenu.edit)} onClick={() => runEdit("copy")} />
              <ContextMenuItem id={sid("ai-chat-input-paste")} icon={<Clipboard />} label="Paste" disabled={disabled} onClick={() => runEdit("paste")} />
              <ContextMenuItem id={sid("ai-chat-input-select-all")} label="Select all" onClick={() => runEdit("selectAll")} />
            </>
          )}
        </ContextMenu>
      )}
      {visible && !running && menu?.kind === "mode" && (
        <ContextMenu id={sid("ai-chat-mode-menu")} label="Chat mode" x={menu.x} y={menu.y} anchorRight={menu.right} above
          onClose={() => setMenu(null)} onEscape={() => {
            fieldRef.current?.focus();
            return false;
          }}>
          {CHAT_MODES.filter(item => chatFolder || item.id !== "agent").map(({ id, label, icon: Icon, color, hint }) => (
            <ContextMenuItem id={sid(`ai-chat-mode-${id}`)} key={id}
              icon={<Icon id={sid(`ai-chat-mode-${id}-glyph`)} className={color} />}
              label={label} labelClassName={color} title={hint}
              trailing={mode.id === id ? <Check id={sid(`ai-chat-mode-${id}-check`)} className="size-3.5 text-zinc-300" /> : null}
              onClick={() => {
                if (mode.id !== id) useAiChat.setState({
                  editFiles: id === "agent", fileEdits: [],
                  tabOptions: { ...tabOptions, arena: id === "arena"
                    ? [{ model, thinking: selection.thinking }, { model: "", thinking: "" }] : undefined },
                });
                setMenu(null);
                fieldRef.current?.focus();
              }}
            />
          ))}
        </ContextMenu>
      )}
      {menu?.kind === "preset" && visible && !running && !arena && (
        <ContextMenu id={sid("ai-chat-preset-menu")} label="Presets" x={menu.x} y={menu.y} anchorRight={menu.right}
          above className="max-h-[min(24rem,80vh)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto" triggerRef={presetButton} onClose={() => setMenu(null)}
          onEscape={() => {
            setMenu(null);
            presetButton.current?.focus();
            return true;
          }}>
          {settings.presets.map((preset, index) => {
            if (ignored(preset.model)) return null;
            const id = sid("ai-chat-preset-item-" + index);
            const { problem } = aiChatPresetChoices(preset, models, hidden, configured, modelsLoading);
            const level = THINKING_LEVELS.find(item => item.id === preset.thinking)?.label ?? (preset.thinking || "Default");
            const selected = !problem && model === preset.model && selection.thinking === preset.thinking;
            const detail = preset.model + " · " + level;
            return (
              <button id={id} key={index} type="button" role="menuitem" disabled={!!problem}
                className="flex w-full items-start gap-2 px-2 py-1.5 text-left text-xs text-zinc-100 enabled:hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-none disabled:text-zinc-400"
                title={[preset.name, detail, problem].filter(Boolean).join(" · ")}
                onClick={() => {
                  if (problem) return;
                  chooseModel(preset.model, preset.thinking);
                  setMenu(null);
                  presetButton.current?.focus();
                }}>
                {selected ? <Check id={id + "-check"} size={14} className="shrink-0 text-sky-400" />
                  : <Bookmark id={id + "-icon"} size={14} className="shrink-0 text-zinc-400" />}
                <span id={id + "-info"} className="flex min-w-0 flex-col">
                  <span id={id + "-name"} className="truncate font-medium">{preset.name}</span>
                  <span id={id + "-detail"} className="truncate text-[11px] text-zinc-400">{detail}</span>
                  {problem && <span id={id + "-error"} className="text-[11px] text-amber-300">{problem}</span>}
                </span>
              </button>
            );
          })}
          {settings.presets.length > 0 && <ContextMenuSeparator id={sid("ai-chat-preset-separator")} />}
          <ContextMenuItem id={sid("ai-chat-preset-settings")} icon={<Pencil id={sid("ai-chat-preset-settings-pencil")} />}
            label={settings.presets.length ? "Manage presets…" : "Add a preset…"}
            onClick={() => {
              setMenu(null);
              onOpenSettings();
            }} />
        </ContextMenu>
      )}
      {menu?.kind === "thinking" ? (
        <ContextMenu id={sid("ai-chat-thinking-menu")} label="Thinking" x={menu.x} y={menu.y} anchorRight={menu.right} above onClose={() => setMenu(null)}>
          <ContextMenuItem
            id={sid("ai-chat-thinking-default")}
            icon={<ThinkingLevelIcon id={sid("ai-chat-thinking-default-glyph")} />}
            trailing={!selection.thinking ? <Check id={sid("ai-chat-thinking-default-check")} className="text-zinc-300" /> : null}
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
              icon={<ThinkingLevelIcon id={sid(`ai-chat-thinking-${level.id}-glyph`)} level={level.id} />}
              trailing={level.id === selection.thinking ? <Check id={sid(`ai-chat-thinking-${level.id}-check`)} className="text-zinc-300" /> : null}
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
  failed,
  filter,
  items,
  selected,
  onPick,
  onHover,
}: {
  id: string;
  indexing: string | null;
  failed: boolean;
  filter: MentionFilter | null;
  items: MentionItem[];
  selected: number;
  onPick: (item: MentionItem, descendFolder?: boolean) => void;
  onHover: (index: number) => void;
}) {
  const empty = (filter && EMPTY_FILTER_LABEL[filter.id]) || "No matching files";
  const { popupRef, selectedRef } = useSuggestionScroll(selected, items, filter, indexing);
  return (
    <div id={id} ref={popupRef} className="absolute right-0 bottom-full left-0 z-30 mb-1 max-h-64 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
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
              ref={index === selected ? selectedRef : null}
              key={item.key}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(item, item.kind === "path" && item.hit.folder);
              }}
              onMouseMove={() => onHover(index)}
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
      {failed && <div id={`${id}-error`} role="status" className="px-2 py-2 text-xs text-amber-300">
        Explorer search failed. Press Esc and type @ to retry.
      </div>}
      {!indexing && !failed && items.length === 0 ? (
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
  const hit = item.hit;
  const name = fileName(hit.path);
  const nameOffset = Math.max(0, [...hit.path].length - [...name].length);
  return (
    <>
      <FileIcon id={`${id}-icon`} path={hit.path} folder={hit.folder} size={12} />
      <span id={`${id}-name`} title={hit.path} className="max-w-[60%] truncate">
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
