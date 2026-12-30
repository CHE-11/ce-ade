import { usePlugins } from "@/lib/stores/plugins";
import { readText as readClipboardText } from "@tauri-apps/plugin-clipboard-manager";
import { pluginCommands } from "@/lib/plugins/configuration";
import { ArrowUp, ListPlus, Square } from "lucide-react";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { useShallow } from "zustand/react/shallow";
import { AGENT_DRAFT_PRESENCE_EVENT, AGENT_FLUSH_DRAFT_EVENT, AGENT_MOVE_DRAFT_EVENT, insertMentionTokens, insertPathMentions, pathMentionToken, type AgentContext } from "../../lib/agent-context";
import { mediaInfo, mediaFromFile, releasePreview, type AgentMedia } from "../../lib/agent-media";
import { ComposerHistory } from "../../lib/composer-history";
import { pastedDraft, type ComposerTransfer } from "../../lib/composer-transfer";
import { contextMentionToken, mentionFilter, mentionSpans, parseMention, type ParsedMention } from "../../lib/agent-mentions";
import { planFileName } from "../../lib/agent-plan";
import { filterSlashCommands, slashCommands, type SlashCommand } from "../../lib/agent-slash";
import { ImageInputNotice } from "../ModelInputs";
import { rejectsImages } from "../../lib/agent-models";
import { modeOf, securityProblem, modeProviders } from "../../lib/agent-modes";
import { useAgentComposerModels } from "./useAgentComposerModels";
import { nextWorkMode } from "../../lib/agent-work-modes";
import { cn } from "../../lib/cn";
import { backspaceEmptyListMarker, continueListOnEnter, indentListOnTab, toggleListOnLine } from "../../lib/composer-lists";
import { fenceCode, fencedCodeRanges } from "../../lib/markdown-fences";
import { usePathDragComposer } from "../../lib/path-drag";
import { composerDraftKey, sessionKey, useAgents, useSessionSlice } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { indexingLabel } from "../../lib/stores/project-index";
import { useSettings } from "../../lib/stores/settings";
import { useSkills } from "../../lib/stores/skills";
import { useTabDragComposer } from "../../lib/tab-drag";
import { readState, writeState } from "../../lib/workspace-state";
import { AgentComposerAttachments } from "./AgentComposerAttachments";
import { MentionPopover, SlashPopover, useAgentMentionItems, type MentionItem } from "./AgentComposerSuggestions";
import { ChatProjects } from "./ChatProjects";
import { ownerKey } from "@/lib/remote/protocol";
import { selectComputer, connectedDraftKey, changedConnectedDraft, sendingConnectedDraft } from "@/lib/stores/remote-computers";
import { ExecutionComputerPicker } from "./RemoteConversation";
import { AgentComposerToolbar } from "./AgentComposerToolbar";
import { componentPrompt, pickComponent } from "../../lib/component-picker";
import { pickDevComponent, pickWindowElement } from "../../lib/git-client";
import { browserPick, browserPickCancel } from "../../lib/browser-client";
import { desktopContext, pageContext, selectionFile, type Capture, type PickSource } from "../../lib/selection-capture";
import { AgentPlan } from "./AgentPlan";
import { AgentQueue } from "./AgentQueue";
import { ComposerInput, type ComposerInputHandle } from "./ComposerInput";
import { useAgentComposerAttachments } from "./useAgentComposerAttachments";

const EMPTY_CONTEXT: AgentContext[] = [];
const EMPTY_MEDIA: AgentMedia[] = [];
const EMPTY_TOKENS: ReadonlySet<string> = new Set();

export type ComposerActions = {
  draft: () => ComposerTransfer;
  paste: (draft: ComposerTransfer) => void;
};


type Props = {
  repos?: string[];
  remote?: { plan?: React.ReactNode; queue?: React.ReactNode; execution?:import("./useComposerExecution").Execution; progress?: (path: string) => number | undefined; peer:string; owner:string; running:boolean; stop:()=>void; send:(draft:ComposerTransfer)=>Promise<boolean>; controls:React.ReactNode };
  onDirty?: (dirty: boolean) => void;
  actions?: Ref<ComposerActions>;
  project: string | null;
  sessionId: string | null;
  disabled: boolean;
  providerPicker?: React.ReactNode;
  onSummarize?: () => void;
  focusNonce: number;
  visible?: boolean;
  /** Prefix so a docked chat and an editor chat can be mounted together. */
  scope?: string;
};

type Slash = { start: number; query: string };

function readDraft(key: string) {
  const value = readState<unknown>(key, "");
  return typeof value === "string" ? value : "";
}

function dropRemovedMentionContext(previous: string, next: string, target?: { agent: string; session: string; attachmentSlot?: string }) {
  if (!previous.includes("@") || previous === next) return;
  const leftover = new Set(mentionSpans(next).map((span) => span.token));
  const removed = new Set(mentionSpans(previous).map((span) => span.token).filter((token) => !leftover.has(token)));
  if (!removed.size) return;
  const key = target ? target.attachmentSlot ?? sessionKey(target.agent, target.session) : sessionKey(useAgents.getState().active.agent, useAgents.getState().active.name);
  const draft = useAgents.getState().attachments[key];
  for (const item of draft?.context ?? []) {
    if (removed.has(contextMentionToken(item) ?? "")) useAgents.getState().removeContext(item.id, target);
  }
  for (const item of draft?.media ?? []) {
    if (item.mentionToken && removed.has(item.mentionToken)) useAgents.getState().removeMedia(item.id, target);
  }
}

export const AgentComposer = memo(function AgentComposer({ remote, repos, onDirty, actions, project, sessionId, disabled, providerPicker, onSummarize, focusNonce, scope = "", visible = true }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const session = useSessionSlice(
    sessionId,
    useShallow((current) => {
      if (!current) return null;
      return {
        key: current.key,
        agent: current.agent,
        name: current.name,
        recordId: current.recordId,
        worktreeIntent: current.worktreeIntent,
        rewindNotice: current.rewind?.notice,
        running: current.running,
        queue: current.queue,
        model: current.model,
        thinking: current.thinking,
        fast: current.fast,
        computerUse: current.computerUse,
        workMode: current.workMode,
        plan: current.plan,
        continuedContext: current.continuedContext,
      };
    }),
  );
  const remoteSlot = remote && connectedDraftKey(remote.owner, remote.peer);
  const draftId = remoteSlot ?? (project && session ? composerDraftKey(project, session.agent, session.name) : null);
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
    const key = draftIdRef.current;
    if (key && readDraft(key) !== textRef.current) writeState(key, textRef.current);
  };
  const setDraftText = (value: string) => {
    if (remoteSlot && value !== textRef.current) changedConnectedDraft(remoteSlot);
    if (!remote && session && textRef.current && !value.trim()) useAgents.getState().clearRewind(session.key);
    const presenceChanged = Boolean(textRef.current.trim()) !== Boolean(value.trim());
    textRef.current = value;
    // Make the first and last characters visible to the tree without publishing every edit.
    if (draftIdRef.current && presenceChanged) {
      flushDraft();
      window.dispatchEvent(new Event(AGENT_DRAFT_PRESENCE_EVENT));
    } else {
      if (draftSaveTimer.current !== null) window.clearTimeout(draftSaveTimer.current);
      draftSaveTimer.current = window.setTimeout(flushDraft, 400);
    }
    setTextState(value);
  };
  const [mention, setMention] = useState<ParsedMention | null>(null);
  const [slash, setSlash] = useState<Slash | null>(null);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<ComposerInputHandle>(null);
  const picker = useRef<AbortController | null>(null);
  const [picking, setPicking] = useState(false);
  useLayoutEffect(() => {
    setPicking(false);
    return () => {
      picker.current?.abort();
      picker.current = null;
    };
  }, [draftId, visible, disabled, session?.recordId]);
  const startPick = async (source: PickSource, full = false) => {
    if (!project || !draftId || disabled || !visible || picker.current) return;
    const controller = new AbortController();
    picker.current = controller;
    setPicking(true);
    try {
      let prompt = "";
      let capture: Capture | null = null;
      let page: ReturnType<typeof pageContext>["context"] | undefined;
      if (source === "dev") {
        const selection = import.meta.env.DEV
          ? await pickComponent(controller.signal)
          : await pickDevComponent(project);
        if (selection) prompt = componentPrompt(selection);
      } else if (source === "desktop") {
        const selection = await pickWindowElement(full);
        if (selection) ({ text: prompt, capture } = desktopContext(selection));
      } else {
        const cancel = () => void browserPickCancel(source.label).catch(() => {});
        controller.signal.addEventListener("abort", cancel);
        try {
          const selection = await browserPick(source.label, true, full);
          if (selection) ({ context: page, capture } = pageContext(selection));
        } finally {
          controller.signal.removeEventListener("abort", cancel);
        }
      }
      if (controller.signal.aborted || draftIdRef.current !== draftId) return;
      if (capture) {
        const file = await selectionFile(capture, full);
        if (controller.signal.aborted) return;
        const result = await mediaFromFile(project, file);
        if (controller.signal.aborted || draftIdRef.current !== draftId) {
          if ("media" in result) releasePreview(result.media.previewUrl);
          return;
        }
        if ("error" in result) throw new Error(result.error);
        useAgents.getState().addMedia(result.media, target);
      }
      if (page) useAgents.getState().addPageContext(page, target);
      if (prompt) {
        const current = textRef.current;
        const editor = inputRef.current;
        editor?.placeCaret(editor.editingCaret());
        setDraftText(current + (current && !current.endsWith("\n") ? "\n" : "") + prompt);
      }
    } catch (error) {
      if (!controller.signal.aborted) useAgents.getState().showNotice(String(error));
    } finally {
      if (picker.current === controller) {
        picker.current = null;
        setPicking(false);
        if (draftIdRef.current === draftId) inputRef.current?.focusAtLastCaret();
      }
    }
  };
  const mentionRef = useRef<ParsedMention | null>(null);
  const target = useMemo(() => (session ? { agent: session.agent, session: session.name, attachmentSlot: remoteSlot } : undefined), [session?.agent, session?.name, remoteSlot]);
  const attachments = useAgents((state) => session ? state.attachments[remoteSlot ?? session.key] : undefined);
  const dirty = !!text || !!attachments?.context.length || !!attachments?.media.length;
  useEffect(() => onDirty?.(dirty), [onDirty, dirty]);
  const context = attachments?.context ?? EMPTY_CONTEXT;
  const mentionedTokens = useMemo(
    () => (text.includes("@") ? new Set(mentionSpans(text).map((span) => span.token)) : EMPTY_TOKENS),
    [text],
  );
  const visibleContext = useMemo(
    () => (context.length === 0 ? EMPTY_CONTEXT : context.filter((item) => {
      const token = contextMentionToken(item);
      return token == null || !mentionedTokens.has(token);
    })),
    [context, mentionedTokens],
  );
  const media = attachments?.media ?? EMPTY_MEDIA;
  const visibleMedia = useMemo(
    () => (media.length === 0 ? EMPTY_MEDIA : media.filter((item) => !item.mentionToken || !mentionedTokens.has(item.mentionToken))),
    [media, mentionedTokens],
  );
  const getDraft = useCallback(() => textRef.current, []);
  const history = useRef(new ComposerHistory());
  const inputType = useRef("");
  useLayoutEffect(() => {
    if (draftIdRef.current !== draftId) {
      history.current = new ComposerHistory();
      if (text !== (draftId ? readDraft(draftId) : "")) return;
    }
    const editor = inputRef.current;
    if (!editor) return;
    const stack = history.current;
    const prev = stack.current;
    if (prev?.text === text && prev.context === context && prev.media === media) return;
    const previousContext = prev?.context;
    if (previousContext && context.length === previousContext.length + 1) {
      const item = context[context.length - 1];
      const token = contextMentionToken(item);
      if (token) stack.attachToChip(token, (entry) => {
        entry.context = entry.context === previousContext ? context : [...entry.context, item];
      });
    }
    const previousMedia = prev?.media;
    if (previousMedia && media.length === previousMedia.length + 1) {
      const item = media[media.length - 1];
      if (item.mentionToken) stack.attachToChip(item.mentionToken, (entry) => {
        entry.media = entry.media === previousMedia ? media : [...entry.media, item];
      });
    }
    stack.record({ text, context, media, chips: editor.chips(), caret: editor.caret() }, inputType.current);
    inputType.current = "";
  }, [draftId, text, context, media]);

  const restoreHistory = (redo: boolean) => {
    if (!session || disabled) return;
    const entry = history.current.step(redo);
    if (!entry) return;
    const key = remoteSlot ?? session.key;
    for (const item of media) {
      if (!entry.media.some((saved) => saved.id === item.id)) releasePreview(item.previewUrl);
    }
    entry.media = entry.media.map((item) => media.find((live) => live.id === item.id)
      ?? (item.previewFile ? { ...item, previewUrl: URL.createObjectURL(item.previewFile) } : item));
    inputRef.current?.restore(entry.caret, entry.chips);
    setDraftText(entry.text);
    useAgents.setState((state) => ({
      attachments: { ...state.attachments, [key]: { context: entry.context, media: entry.media } },
    }));
    mentionRef.current = null;
    setMention(null);
    setSlash(null);
  };
  const sharedNotice = useAgents((state) => state.notice);
  const notice = session?.rewindNotice ?? sharedNotice;
  const activeAgent = useAgents((state) => state.active.agent);
  const execution=remote?.execution;
  const agent = execution?.config.provider ?? session?.agent ?? activeAgent;
  const chatSettings = useSettings((state) => state.chat);
  const submitHint = chatSettings.sendKey === "ctrl-enter" ? "Ctrl+Enter" : "Enter";
  const running = remote?.running ?? Boolean(session?.running);
  const workMode = remote ? execution?.config.workMode??"simple" : session?.workMode ?? "agent";
  const choices = useAgentComposerModels(agent,execution);
  const modes = useSettings(state => state.agents.workModes);
  const mode = useMemo(() => modeOf(workMode, modes), [workMode, modes]);
  const enabled = useSettings(state => state.agents.enabledAgents);
  const security = mode.id === "security-test";
  const configuration = securityProblem(mode, enabled);
  const scopeError = security && (media.length || context.length || session?.worktreeIntent)
    ? "Remove attachments or pending worktree creation to review this checkout." : null;
  const override = !mode.provider || mode.provider.trim().toLowerCase() === agent.trim().toLowerCase() ? mode.model : null;
  const model = execution ? execution.config.model : override || choices.resolve(session?.model ?? "");
  const noImages = (!remote || !!execution) && rejectsImages(model, choices.catalog);
  const imageBlocked = noImages && media.some(item => item.kind === "image");
  const skills = useSkills((state) => state.skills);
  const plugins = usePlugins(state=>state.items);
  const allSlashCommands = useMemo(() => {
    if (remote) return execution ? slashCommands([]).filter(c => c.kind === "mode" && (c.id === "ask" || c.id === "plan")) : [];
    return workMode === "simple" ? [] : [...slashCommands(skills), ...pluginCommands(plugins,project,session?.agent??activeAgent)];
  }, [!!remote,!!execution,workMode,skills,plugins,project,session?.agent,activeAgent]);
  const slashQuery = slash?.query ?? null;
  const slashHits = useMemo(() => (slashQuery == null ? [] : filterSlashCommands(allSlashCommands, slashQuery)), [allSlashCommands, slashQuery]);
  const { mentionItems, mentionIndexing, mentionLocal, hits, indexForProject, multiProject } = useAgentMentionItems(project, mention, visible, allSlashCommands);
  useEffect(() => { setSelected(0); }, [hits]);
  const rootId = sid("agent-composer");
  const rootRef = useRef<HTMLDivElement>(null);
  function insertDroppedMentions(tokens: string[], insert: typeof insertPathMentions) {
    const editor = inputRef.current;
    if (!editor || draftIdRef.current !== draftId) return;
    const edit = insert(textRef.current, editor.editingCaret(), tokens);
    if (!edit) return;
    editor.focus();
    editor.placeCaret(edit.caret);
    setDraftText(edit.text);
    mentionRef.current = null;
    setMention(null);
    setSlash(null);
    return (token: string) => draftIdRef.current === draftId && mentionSpans(textRef.current).some((span) => span.token === token);
  }

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !visible || disabled) return;
    const onSkillDrop = (event: Event) => {
      const skillId = (event as CustomEvent<string>).detail;
      const command = allSlashCommands.find(item => item.kind === "skill" && item.skillId === skillId);
      if (command) insertDroppedMentions([`skill:${command.id}`], insertMentionTokens);
    };
    root.addEventListener("ce-ade-skill-drop", onSkillDrop);
    return () => root.removeEventListener("ce-ade-skill-drop", onSkillDrop);
  }, [visible, disabled, allSlashCommands, insertDroppedMentions]);
  const tabTarget = useTabDragComposer();
  const pointerTarget = usePathDragComposer();
  const { pathTarget, onDragOver, onDragLeave, onDrop, onPaste, rememberPaths, pickMedia } = useAgentComposerAttachments({
    rootId, project, target, visible, multiProject, inputRef,
    insertPaths: tokens => insertDroppedMentions(tokens, insertPathMentions),
  });
  const dropTarget = pathTarget ?? tabTarget ?? pointerTarget;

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
    // Both tabs can stay mounted. Update the ref before an unmount can flush stale text.
    const reloadMovedDraft = (event: Event) => {
      if (!draftId || !(event as CustomEvent<string[]>).detail.includes(draftId)) return;
      history.current = new ComposerHistory();
      mentionRef.current = null;
      textRef.current = readDraft(draftId);
      setTextState(textRef.current);
      setMention(null);
      setSlash(null);
    };
    window.addEventListener(AGENT_MOVE_DRAFT_EVENT, reloadMovedDraft);
    // A keyboard shortcut can open a chat before blur or the draft timer fires.
    window.addEventListener(AGENT_FLUSH_DRAFT_EVENT, flushDraft);
    return () => {
      window.removeEventListener(AGENT_FLUSH_DRAFT_EVENT, flushDraft);
      window.removeEventListener(AGENT_MOVE_DRAFT_EVENT, reloadMovedDraft);
      flushDraft();
    };
  }, [draftId]);

  // A new chat waits for write access before its input becomes editable.
  const focusedNonce = useRef(0);
  useEffect(() => {
    if (!focusNonce || !visible) {
      focusedNonce.current = 0;
      return;
    }
    if (disabled || !sessionId || focusedNonce.current === focusNonce || !inputRef.current) return;
    inputRef.current.focus();
    focusedNonce.current = focusNonce;
  }, [focusNonce, visible, disabled, sessionId]);

  const composerDraft = useAgents((state) => state.composerDraft);
  const appliedDraft = useRef(0);
  useEffect(() => {
    if (remote || !composerDraft || !session || composerDraft.key !== session.key || composerDraft.nonce === appliedDraft.current) return;
    appliedDraft.current = composerDraft.nonce;
    if (composerDraft.recover && (textRef.current || draftIdRef.current !== draftId)) return;
    setDraftText(composerDraft.text);
    if (visible && !composerDraft.recover) inputRef.current?.focus();
  }, [composerDraft, session, visible, draftId]);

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
    if (!match || fencedCodeRanges(before).some((range) => range.end === before.length)) {
      setSlash(null);
      return;
    }
    setSlash({ start: caret - match[2].length - 1, query: match[2] });
    setSelected(0);
  };

  const pickSlash = (command: SlashCommand) => {
    if (!slash) return;
    const value = textRef.current;
    if (execution && (command.id === "ask" || command.id === "plan")) {
      execution.update({workMode:command.id});
      const end = inputRef.current?.caret() ?? value.length;
      inputRef.current?.placeCaret(slash.start);
      setDraftText(value.slice(0, slash.start) + value.slice(end));
      setSlash(null);
      inputRef.current?.focusAtLastCaret();
      return;
    }
    const caret = inputRef.current?.caret() ?? value.length;
    const next = `${value.slice(0, slash.start)}/${command.id} ${value.slice(caret)}`;
    inputRef.current?.placeCaret(slash.start + command.id.length + 2);
    setDraftText(next);
    setSlash(null);
  };

  /** Tab and Enter select the folder as a chip. Clicking keeps the search open inside it. */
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
    if (item.kind === "skill" || item.kind === "skillFolder") {
      const token = item.kind === "skillFolder" ? item.tokens.join(" ") : `@skill:${item.command.id}`;
      inputRef.current?.placeCaret(mention.start + token.length + 1);
      setDraftText(`${value.slice(0, mention.start)}${token} ${value.slice(caret)}`);
      mentionRef.current = null;
      setMention(null);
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
    const label = pathMentionToken(hit.path, hit.folder);
    const next = `${value.slice(0, mention.start)}@${label} ${value.slice(caret)}`;
    inputRef.current?.placeCaret(mention.start + label.length + 2);
    setDraftText(next);
    mentionRef.current = null;
    setMention(null);
    useAgents.getState().addContext({ path: hit.path, startLine: null, endLine: null, text: null, language: "", folder: hit.folder }, () =>
      mentionSpans(textRef.current).some((span) => span.token === label),
      target,
    );
    if (!hit.folder && mediaInfo(hit.path)) void rememberPaths([hit.path], {
      token: label,
      wanted: () => mentionSpans(textRef.current).some((span) => span.token === label),
    });
  };

  const clearDraft = () => {
    history.current = new ComposerHistory();
    setDraftText("");
    flushDraft();
    mentionRef.current = null;
    setMention(null);
    setSlash(null);
  };

  const send = () => {
    if (disabled || imageBlocked || execution?.issue || (!remote && (configuration || scopeError || imageBlocked)) || (!security && !text.trim() && media.length === 0 && (!remote || !context.length))) return;
    const store = useAgents.getState();
    if (!session || store.project !== project) return;
    const chat = store.states[session.key];
    if (remote && chat) {
      const current = draft();
      flushDraft();
      if (!draftId) return;
      const claim = sendingConnectedDraft(draftId);
      void remote.send(current).then(ok => {
        if (!claim() || !ok || !project) return;
        window.dispatchEvent(new Event(AGENT_FLUSH_DRAFT_EVENT));
        if (readDraft(draftId) !== current.text ||
            !useAgents.getState().acknowledgeAttachments(project, draftId, attachments)) return;
        writeState(draftId, "");
        window.dispatchEvent(new CustomEvent(AGENT_MOVE_DRAFT_EVENT, { detail: [draftId] }));
      }, claim);
      return;
    }
    if (!chat || (chat.worktreeIntent && (chat.running || chat.queue.some(item => item.worktree) || !text.trim()))) return;
    store.send(security && !text.trim() ? "/security-test" : text, { ...target, fromComposer: true });
    clearDraft();
  };

  const draft = (): ComposerTransfer => ({ text: textRef.current, context, media });
  const paste = (value: ComposerTransfer) => {
    if (!session || !visible || disabled || !inputRef.current || draftId !== draftIdRef.current) return;
    if (value.text) inputRef.current.insertText(value.text);
    useAgents.getState().pasteAttachments(session.key, value, remoteSlot);
  };
  useImperativeHandle(actions, () => ({ draft, paste }));

  const applyComposerEdit = (edit: { text: string; caret: number }) => {
    inputRef.current?.placeCaret(edit.caret);
    setDraftText(edit.text);
    updateMention(edit.text, edit.caret);
    updateSlash(edit.text, edit.caret);
  };

  const toggleList = (kind: "bullet" | "number" | "checklist") => {
    const caret = inputRef.current?.editingCaret() ?? textRef.current.length;
    const edit = toggleListOnLine(textRef.current, caret, kind);
    applyComposerEdit(edit);
  };

  const computerPicker = project && session ? (
    <ExecutionComputerPicker id={sid("execution-computer")} project={project} repos={repos}
      agent={session.agent} session={session.name} recordId={session.recordId} value={remote?.peer}
      onSwitch={next => {
        const owner = ownerKey(project,session.agent,session.name,session.recordId);
        if ((remote?.peer ?? "") === next) return;
        flushDraft();
        const nextKey=next?connectedDraftKey(owner,next):composerDraftKey(project,session.agent,session.name);
        if(textRef.current && !readDraft(nextKey) && !context.length && !media.length){
          writeState(nextKey,textRef.current);
          changedConnectedDraft(nextKey);
        }
        selectComputer(owner,next,project);
      }} />
  ) : null;
  const queue = session?.queue ?? [];
  const sendDisabled = remote ? disabled || !!execution?.issue || imageBlocked || (!text.trim() && !media.length && !context.length) : disabled || !!configuration || !!scopeError || imageBlocked || (!security && !text.trim() && (media.length === 0 || !!session?.worktreeIntent)) ||
    (!!session?.worktreeIntent && (running || queue.some(turn => turn.worktree)));

  return (
    <div
      id={rootId}
      ref={rootRef}
      data-skill-composer={!remote && visible && !disabled && workMode !== "simple" ? project ?? "" : undefined}
      data-agent-composer=""
      className="relative z-20 shrink-0 border-t border-zinc-800 p-2 data-[project-over]:ring-1 data-[project-over]:ring-inset data-[project-over]:ring-sky-500 data-[skill-over]:ring-1 data-[skill-over]:ring-inset data-[skill-over]:ring-sky-500"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {security && <div className="flex flex-wrap items-center gap-2 px-1 pb-2 text-[11px] text-zinc-400">
        <span>Read only · {scopeError || configuration || modeProviders(mode).join(" · ")}</span>
        <button type="button" className="text-sky-400 hover:underline" onClick={() => useEditor.getState().openModes(mode.id)}>Configure agents</button>
      </div>}
      {remote ? remote.plan : session?.plan && target && (
        <AgentPlan
          key={session.plan.turnId}
          building={Boolean(session.running?.buildPlan)}
          updating={running}
          workMode={workMode}
          id={sid("agent-plan")}
          project={project}
          markdown={session.plan.markdown}
          busy={running || queue.length > 0}
          disabled={disabled || !project}
          filename={planFileName(session.name)}
          onEdit={() => useEditor.getState().openPlan(session.agent, session.name)}
          onDiscard={() => useAgents.getState().editPlan(session.key, null)}
          onBuild={() => useAgents.getState().usePlan(session.key, session.plan!.turnId, true)}
        />
      )}
      {remote ? remote.queue : queue.length > 0 && session && target ? (
        <AgentQueue id={sid("agent-queue")} queue={queue} target={target} project={project} multiProject={multiProject} dropTarget={dropTarget} />
      ) : null}
      {project && session && (
        <div id={sid("agent-projects")} className="flex flex-wrap items-center gap-1 px-2 pb-2 empty:hidden">
          {!remote && !multiProject && (
            <ChatProjects getDraft={getDraft} readOnly={security || workMode === "plan" || workMode === "ask"} id={sid("agent-projects")} project={project}
              agent={session.agent} session={session.name} recordId={session.recordId} running={running} />
          )}
          {remote && !execution && computerPicker}
        </div>
      )}
      <div id={sid("agent-composer-box")} className={cn("relative rounded-lg border border-zinc-700 focus-within:border-zinc-500", dropTarget === rootId && "border-sky-500 bg-sky-500/5")}>
        {session?.worktreeIntent && !running && (session.worktreeIntent.failed || (!text.trim() && media.length > 0)) && (
          <p id={sid("agent-worktree-retry")} role="status" className="px-2.5 pt-2 text-xs text-amber-300">
            {!text.trim() && media.length ? "Enter a prompt to name the worktree."
              : session.worktreeIntent.path ? "Worktree created. Send again to reconnect or choose a directory."
              : "Send again to retry or choose a directory in the worktree menu."}
          </p>
        )}
        {notice ? (
          <p id={sid("agent-ignore-notice")} className="px-2.5 pt-2 text-[11px] text-amber-200/90">
            {notice}
          </p>
        ) : null}
        {session?.continuedContext ? (
          <p id={sid("agent-continued-notice")} className="px-2.5 pt-2 text-[11px] text-zinc-400">
            Continuing with the previous conversation. Switch provider or model here to keep going.
          </p>
        ) : null}
        <ImageInputNotice id={sid("agent-image-notice")} model={noImages ? model : undefined} />
        <AgentComposerAttachments
          key={JSON.stringify([session?.key, project, visible])}
          sid={sid}
          project={project}
          context={visibleContext}
          media={visibleMedia}
          progress={remote?.progress}
          onRemoveContext={(id) => {
            useAgents.getState().removeContext(id, target);
            inputRef.current?.focusAtLastCaret();
          }}
          onRemoveMedia={(id) => {
            useAgents.getState().removeMedia(id, target);
            inputRef.current?.focusAtLastCaret();
          }}
        />
        <div id={sid("agent-composer-input-row")} className="flex items-start">
          <div id={sid("agent-composer-input-slot")} className="min-w-0 flex-1">
            <ComposerInput
              id={sid("agent-input")}
              ref={inputRef}
              value={text}
              disabled={disabled}
              spellCheck={chatSettings.spellCheck}
              placeholder={
                disabled ? remote ? "Waiting for the Agent" : "This chat is open for editing in another window"
                  : running ? "Queue a follow-up"
                  : security ? "Optional focus for the branch review…"
                  : workMode === "simple" ? "Describe a quick edit, @ a file, or paste a screenshot..."
                  : workMode === "cheap" ? "Describe the task. Cheap mode will route routine work to lower-cost models..."
                  : workMode === "jev" ? "Describe the task. TypeSafe Jev checks prompt complexity and risk..."
                  : workMode === "swarm" ? "Describe the goal. Swarm will coordinate research, changes and verification..."
                  : workMode === "plan" ? (session?.plan ? "Ask for changes to the plan..." : "What should we plan?")
                  : `Ask ${agent} (@ for mentions, Ctrl+Shift+V to paste as code, /plan)`
              }
              onValue={(value, caret, type) => {
                inputType.current = type;
                dropRemovedMentionContext(textRef.current, value, target);
                setDraftText(value);
                updateMention(value, caret);
                updateSlash(value, caret);
              }}
              onCaret={(caret, chips) => {
                if (chips && history.current.current) history.current.current.chips = chips;
                history.current.moveCaret(caret);
                updateMention(textRef.current, caret);
                updateSlash(textRef.current, caret);
              }}
              onBlur={flushDraft}
              onKeyDown={(event) => {
                const key = event.key.toLowerCase();
                if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && key === "v") {
                  event.preventDefault();
                  event.stopPropagation();
                  const editor = event.currentTarget;
                  const previous = textRef.current;
                  void readClipboardText().then((clipboard) => {
                    if (!clipboard || document.activeElement !== editor || draftIdRef.current !== draftId || textRef.current !== previous) return;
                    const code = fenceCode(clipboard);
                    inputRef.current?.insertText(previous ? `\n${code}\n` : `${code}\n`);
                  }).catch(() => useAgents.getState().showNotice("Could not read clipboard text."));
                  return;
                }
                if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && !event.altKey && (key === "z" || key === "y")) {
                  event.preventDefault();
                  event.stopPropagation();
                  restoreHistory(key === "y" || event.shiftKey);
                  return;
                }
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
                      pickMention(item);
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
                if (remote?.running && event.key==="Escape") {event.preventDefault(); event.stopPropagation();remote.stop();return;}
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
                  if(execution){
                    const modes=["agent","ask","plan","simple"] as const;
                    execution.update({workMode:modes[(modes.indexOf(execution.config.workMode)+1)%modes.length]});
                  } else if (!remote) useAgents.getState().setWorkMode(nextWorkMode(workMode).id, target);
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
              onPaste={event => {
                const copied = project && pastedDraft(event.clipboardData, project);
                if (!copied) return onPaste(event);
                event.preventDefault();
                paste(copied);
                return true;
              }}
            />
          </div>
          <div id={sid("agent-composer-send-actions")} className="flex shrink-0 items-center gap-0.5 pt-1.5 pr-1.5">
            {running ? (
              <button
                id={sid("agent-stop")}
                type="button"
                title="Stop (Esc)"
                aria-label="Stop the agent"
                onClick={() => {
                  if (remote) remote.stop(); else void useAgents.getState().cancel(target);
                  inputRef.current?.focusAtLastCaret();
                }}
                className="flex size-7 items-center justify-center rounded-md bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
              >
                <Square id={sid("agent-stop-icon")} size={11} fill="currentColor" />
              </button>
            ) : null}
            <button
              id={sid("agent-send")}
              type="button"
              title={running ? `Queue (${submitHint})` : `Send (${submitHint})`}
              aria-label="Send"
              disabled={sendDisabled}
              onClick={send}
              className="flex size-7 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:bg-zinc-800 disabled:text-zinc-600"
            >
              {running ? <ListPlus id={sid("agent-send-icon")} size={14} /> : <ArrowUp id={sid("agent-send-icon")} size={14} />}
            </button>
          </div>
        </div>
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
          <SlashPopover id={sid("agent-slash")} commands={slashHits} selected={selected} onPick={pickSlash} onHover={setSelected} />
        ) : null}
        {remote && <div id={sid("execution-options")} className="flex flex-wrap items-center gap-2 px-2 text-xs text-zinc-400">
          {!execution && <button id={sid("connected-attach")} type="button" onClick={pickMedia}>+ Attach</button>}
          {remote.controls}
        </div>}
        {(!remote || execution) && <AgentComposerToolbar execution={execution} computerPicker={computerPicker}
          choices={choices}
          sid={sid}
          project={project}
          multiProject={multiProject}
          session={execution && session ? {...session,...execution.config,computerUse:false} : session}
          target={target}
          inputRef={inputRef}
          agent={agent}
          workMode={workMode}
          visible={visible}
          providerPicker={providerPicker}
          onSummarize={disabled || running || queue.length ? undefined : onSummarize}
          pickMedia={pickMedia}
          pickComponent={!remote && draftId && !disabled ? startPick : undefined}
          picking={picking}
          toggleList={toggleList}
        />}
      </div>
    </div>
  );
});
