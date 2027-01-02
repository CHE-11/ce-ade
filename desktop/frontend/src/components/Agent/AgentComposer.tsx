import { usePlugins } from "@/lib/stores/plugins";
import { readText as readClipboardText } from "@tauri-apps/plugin-clipboard-manager";
import { pluginCommands } from "@/lib/plugins/configuration";
import { ArrowUp, ListPlus, Square } from "lucide-react";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { useShallow } from "zustand/react/shallow";
import { AGENT_DRAFT_PRESENCE_EVENT, AGENT_FLUSH_DRAFT_EVENT, AGENT_MOVE_DRAFT_EVENT, hasPromptAttachment, insertMentionTokens, insertPathMentions, pastedTextContext, pathMentionToken, type AgentContext } from "../../lib/agent-context";
import { mediaInfo, mediaFromFile, releasePreview, type AgentMedia } from "../../lib/agent-media";
import { ComposerHistory } from "../../lib/composer-history";
import { pastedDraft, type ComposerTransfer } from "../../lib/composer-transfer";
import { contextMentionToken, mentionFilter, mentionSpans, parseMention, type ParsedMention } from "../../lib/agent-mentions";
import { planFileName } from "../../lib/agent-plan";
import { filterSlashCommands, planCommand, slashCommands, type SlashCommand } from "../../lib/agent-slash";
import { ImageInputNotice } from "../ModelInputs";
import { isThinkingLevel, rejectsImages } from "../../lib/agent-models";
import { modeOf, securityProblem, modeProviders } from "../../lib/agent-modes";
import { useAgentComposerModels } from "./useAgentComposerModels";
import { nextWorkMode } from "../../lib/agent-work-modes";
import { cn } from "../../lib/cn";
import { backspaceEmptyListMarker, continueListOnEnter, indentListOnTab, toggleListOnLine } from "../../lib/composer-lists";
import { fencedCodeRanges } from "../../lib/markdown-fences";
import { usePathDragComposer } from "../../lib/path-drag";
import { composerDraftKey, sessionKey, useAgents, useSessionSlice } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { indexingLabel } from "../../lib/stores/project-index";
import { useSettings } from "../../lib/stores/settings";
import { toastWarning } from "../../lib/stores/toasts";
import { useSkills } from "../../lib/stores/skills";
import { useTabDragComposer } from "../../lib/tab-drag";
import { readState, writeState } from "../../lib/workspace-state";
import { AgentComposerAttachments } from "./AgentComposerAttachments";
import { MentionPopover, SlashPopover, useAgentMentionItems, type MentionItem } from "./AgentComposerSuggestions";
import { ChatProjects } from "./ChatProjects";
import { ChatComputer, useRemoteDestination } from "./ChatComputer";
import { QuotaContext, useQuotas, warnOnSend } from "./ComposerQuotas";
import { chatProjects, scopeKey, useProjectScopeRevision } from "@/lib/chat-projects";
import { backgroundProjects } from "../Panels/ProjectsPanel/host-projects";
import type { RemoteDraft } from "@/lib/connect/host-composer";
import { appVersion } from "@/lib/git-client";
import { daemonVersionWarning } from "../../../../../companion/src/lib/daemon";
import { selectedHost, useConnect } from "@/lib/stores/connect";
import { FastToggle } from "../FastToggle";
import { AgentComposerToolbar, AgentSelectors, ComposerToolbarRow } from "./AgentComposerToolbar";
import { componentPrompt, pickComponent } from "../../lib/component-picker";
import { pickDevComponent, pickWindowElement } from "../../lib/git-client";
import { browserPick, browserPickCancel } from "../../lib/browser-client";
import { desktopContext, pageContext, selectionFile, type Capture, type PickSource } from "../../lib/selection-capture";
import { AgentPlan, AgentPlanDrop } from "./AgentPlan";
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

function dropRemovedMentionContext(previous: string, next: string, target?: { agent: string; session: string }) {
  if (!previous.includes("@") || previous === next) return;
  const leftover = new Set(mentionSpans(next).map((span) => span.token));
  const removed = new Set(mentionSpans(previous).map((span) => span.token).filter((token) => !leftover.has(token)));
  if (!removed.size) return;
  const key = target ? sessionKey(target.agent, target.session) : sessionKey(useAgents.getState().active.agent, useAgents.getState().active.name);
  const draft = useAgents.getState().attachments[key];
  for (const item of draft?.context ?? []) {
    if (removed.has(contextMentionToken(item) ?? "")) useAgents.getState().removeContext(item.id, target);
  }
  for (const item of draft?.media ?? []) {
    if (item.mentionToken && removed.has(item.mentionToken)) useAgents.getState().removeMedia(item.id, target);
  }
}

function ComposerFrame({ sid, rootRef, highlighted, skillProject, onDragOver, onDragLeave, onDrop, above, children }: {
  sid: (id: string) => string; rootRef?: Ref<HTMLDivElement>; highlighted?: boolean; skillProject?: string;
  above: React.ReactNode; children: React.ReactNode;
} & Pick<React.HTMLAttributes<HTMLDivElement>, "onDragOver" | "onDragLeave" | "onDrop">) {
  return (
    <div
      id={sid("agent-composer")}
      ref={rootRef}
      data-skill-composer={skillProject}
      data-agent-composer=""
      className="relative z-20 shrink-0 border-t border-zinc-800 p-2 data-[project-over]:ring-1 data-[project-over]:ring-inset data-[project-over]:ring-sky-500 data-[skill-over]:ring-1 data-[skill-over]:ring-inset data-[skill-over]:ring-sky-500"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {above}
      <div id={sid("agent-composer-box")} className={cn("relative rounded-lg border border-zinc-700 focus-within:border-zinc-500", highlighted && "border-sky-500 bg-sky-500/5")}>
          {children}
      </div>
    </div>
  );
}

function DaemonVersionNotice({ id, version }: { id: string; version?: string }) {
  const [local, setLocal] = useState("");
  useEffect(() => {
    void appVersion().then(setLocal).catch(error => console.warn("Could not read the ce-ade version", error));
  }, []);
  const warning = daemonVersionWarning(version, local);
  return warning && <p id={id} role="status" className="wrap-anywhere px-2 pb-2 text-xs text-amber-400">{warning}</p>;
}

export type ControlledComposer = {
  sid: (id: string) => string;
  daemonVersion?: string;
  projects: React.ReactNode;
  row: Omit<React.ComponentProps<typeof ComposerRow>, "sid" | "children">;
  input: React.ComponentPropsWithRef<typeof ComposerInput>;
  attachments?: Omit<React.ComponentProps<typeof AgentComposerAttachments>, "sid">;
  mentions?: React.ComponentProps<typeof MentionPopover>;
  selectors: Omit<React.ComponentProps<typeof AgentSelectors>, "sid" | "providerPicker">;
  tools?: React.ReactNode;
};

export const AgentComposer = memo(function AgentComposer(props: Props | { controlled: ControlledComposer; providerPicker: React.ReactNode }) {
  if (!("controlled" in props)) return <LocalComposer {...props}/>;
  const { sid, projects, row, input, attachments, mentions, selectors, tools } = props.controlled;
  return <ComposerFrame sid={sid} above={<>
    {projects}
    <DaemonVersionNotice id={sid("agent-daemon-version-warning")} version={props.controlled.daemonVersion}/>
  </>}>
    {attachments && <AgentComposerAttachments sid={sid} {...attachments} />}
    <ComposerRow sid={sid} {...row}>
      <ComposerInput onLargePaste={() => toastWarning("This remote chat can’t attach pasted text. Paste a smaller excerpt instead.")} {...input}/>
    </ComposerRow>
    {mentions && <MentionPopover {...mentions}/>}
    <ComposerToolbarRow sid={sid}>
      <AgentSelectors sid={sid} providerPicker={props.providerPicker} {...selectors}/>
      <div id={sid("agent-toolbar-spacer")} className="flex-1"/>
      {tools}
    </ComposerToolbarRow>
  </ComposerFrame>;
});

const LocalComposer = memo(function LocalComposer({ onDirty, actions, project, sessionId, disabled, providerPicker, onSummarize, focusNonce, scope = "", visible = true }: Props) {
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
        newChat: current.historyLoaded && !current.readingHistory && !current.items.length && !current.older &&
          !current.synced && !current.continuedContext && !current.running && !current.queue.length && !current.plan,
        remoteDraft: current.remoteDraft,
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
    const key = draftIdRef.current;
    if (key && readDraft(key) !== textRef.current) writeState(key, textRef.current);
  };
  const setDraftText = (value: string) => {
    if (session && textRef.current && !value.trim()) useAgents.getState().clearRewind(session.key);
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
  }, [draftId, visible, disabled, session?.recordId, session?.remoteDraft?.host]);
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
  const target = useMemo(() => (session ? { agent: session.agent, session: session.name } : undefined), [session?.agent, session?.name]);
  const attachments = useAgents((state) => session ? state.attachments[session.key] : undefined);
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
    const { key } = session;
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
  const agent = session?.agent ?? activeAgent;
  const chatSettings = useSettings((state) => state.chat);
  const submitHint = chatSettings.sendKey === "ctrl-enter" ? "Ctrl+Enter" : "Enter";
  const running = Boolean(session?.running);
  const workMode = session?.workMode ?? "agent";
  const choices = useAgentComposerModels(agent);
  const modes = useSettings(state => state.agents.workModes);
  const mode = useMemo(() => modeOf(workMode, modes), [workMode, modes]);
  const enabled = useSettings(state => state.agents.enabledAgents);
  const security = mode.id === "security-test";
  const scopeError = security && (media.length || context.length || session?.worktreeIntent)
    ? "Remove attachments or pending worktree creation to review this checkout." : null;
  const override = !mode.provider || mode.provider.trim().toLowerCase() === agent.trim().toLowerCase() ? mode.model : null;
  const model = override || choices.resolve(session?.model ?? "");
  const configuration = choices.ignored(model || session?.model || "")
    ? "Excluded by Model Ignore in AI Agent settings. Choose another model or harness."
    : securityProblem(mode, enabled);
  const quotas = useQuotas();
  const noImages = rejectsImages(model, choices.catalog);
  const imageBlocked = noImages && media.some(item => item.kind === "image");
  const skills = useSkills((state) => state.skills);
  const plugins = usePlugins(state=>state.items);
  const allSlashCommands = useMemo(() => {
    return workMode === "simple" ? [planCommand] : [...slashCommands(skills), ...pluginCommands(plugins,project,session?.agent??activeAgent)];
  }, [workMode,skills,plugins,project,session?.agent,activeAgent]);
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
    rootId, project, target, visible: visible && !session?.remoteDraft, multiProject, inputRef,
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
    if (!composerDraft || !session || composerDraft.key !== session.key || composerDraft.nonce === appliedDraft.current) return;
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

  const hasAttachment = hasPromptAttachment(context, media);
  const send = () => {
    if (disabled || imageBlocked || configuration || scopeError || (!security && !text.trim() && !hasAttachment)) return;
    const store = useAgents.getState();
    if (!session || store.project !== project) return;
    const chat = store.states[session.key];
    if (!chat || chat.remoteDraft || (chat.worktreeIntent && (chat.running || chat.queue.some(item => item.worktree) || !text.trim()))) return;
    warnOnSend(quotas, agent, model);
    store.send(security && !text.trim() ? "/security-test" : text, { ...target, fromComposer: true });
    clearDraft();
  };

  const attachPaste = (plain: string, code = false) => {
    const store = useAgents.getState();
    if (!session || !target || disabled || !visible || draftId !== draftIdRef.current || store.project !== project) return;
    if (security) return toastWarning("Security Test doesn’t accept attachments. Paste a shorter review focus instead.");
    store.addContext(pastedTextContext(plain, code), undefined, target);
  };
  const draft = (): ComposerTransfer => ({ text: textRef.current, context, media });
  const paste = (value: ComposerTransfer) => {
    if (!session || !visible || disabled || !inputRef.current || draftId !== draftIdRef.current) return;
    if (value.text) inputRef.current.insertText(value.text);
    if (!session.remoteDraft) useAgents.getState().pasteAttachments(session.key, value);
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

  useProjectScopeRevision();
  const extraProjects = project && session && chatProjects(scopeKey(project, agent, session.name)).length;
  const localOnly = context.length || media.length ? "Remove local attachments before choosing another computer."
    : session?.worktreeIntent ? "Cancel the pending local worktree before choosing another computer."
    : extraProjects ? "Remove extra local projects before choosing another computer."
    : undefined;
  if (project && session?.remoteDraft) {
    const remote = session.remoteDraft;
    return <RemoteDraftComposer sid={sid} project={project} preferred={agent} draft={remote}
      change={next => {
        const store = useAgents.getState();
        if (store.project === project && store.states[session.key]?.remoteDraft === remote) store.setRemoteDraft(session.key, next);
      }}
      blocked={session.newChat ? localOnly : "Only new chats can run on another computer. Switch back to This computer."}
      text={text} inputRef={inputRef} disabled={disabled} setText={setDraftText} flush={flushDraft}
      onCreated={() => {
        const store = useAgents.getState();
        if (draftIdRef.current !== draftId || textRef.current !== text || store.project !== project || store.states[session.key]?.remoteDraft !== remote) return;
        clearDraft();
        store.setRemoteDraft(session.key);
      }}/>;
  }
  const queue = session?.queue ?? [];
  const sendDisabled = disabled || !!configuration || !!scopeError || imageBlocked || (!security && !text.trim() && (!hasAttachment || !!session?.worktreeIntent)) ||
    (!!session?.worktreeIntent && (running || queue.some(turn => turn.worktree)));

  return (
    <ComposerFrame sid={sid} rootRef={rootRef} highlighted={dropTarget === rootId}
      skillProject={visible && !disabled && workMode !== "simple" ? project ?? "" : undefined}
      onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}
      above={<>
      {!security && configuration && <p id={sid("agent-model-error")} role="alert" className="px-2 pb-2 text-xs text-amber-300">{configuration}</p>}
      {security && <div className="flex flex-wrap items-center gap-2 px-1 pb-2 text-[11px] text-zinc-400">
        <span>Read only · {scopeError || configuration || modeProviders(mode).join(" · ")}</span>
        <button type="button" className="text-sky-400 hover:underline" onClick={() => useEditor.getState().openModes(mode.id)}>Configure agents</button>
      </div>}
      {session && project && !session.plan && !disabled && (
        <AgentPlanDrop id={sid("agent-plan-drop")} project={project} chatKey={session.key}
          highlighted={dropTarget === sid("agent-plan-drop")} busy={running || queue.length > 0} />
      )}
      {session?.plan && target && (
        <AgentPlan
          key={session.plan.turnId}
          building={Boolean(session.running?.buildPlan)}
          updating={running}
          workMode={workMode}
          id={sid("agent-plan")}
          project={project}
          markdown={session.plan.markdown}
          busy={disabled || running || queue.length > 0}
          disabled={disabled || !project}
          filename={session.plan.linkedPath ?? planFileName(session.name)}
          onReload={session.plan.linkedPath ? () => void useAgents.getState().reloadPlan(session.key) : undefined}
          onEdit={() => useEditor.getState().openPlan(session.agent, session.name)}
          onDiscard={() => useAgents.getState().editPlan(session.key, null)}
          onBuild={() => useAgents.getState().usePlan(session.key, session.plan!.turnId, true)}
        />
      )}
      {queue.length > 0 && session && target ? (
        <AgentQueue id={sid("agent-queue")} queue={queue} target={target} project={project} multiProject={multiProject} dropTarget={dropTarget} />
      ) : null}
      {project && session && (
        <div id={sid("agent-projects")} className={cn("grid items-center gap-1 px-2 pb-2 text-xs", extraProjects
          ? "grid-cols-[minmax(0,1fr)_clamp(6rem,100%_-_22rem,50%)_minmax(0,1fr)]"
          : "grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)]")}>
          <ChatComputer id={sid("agent-computer")} locked={disabled ? "This chat is open in another window" : localOnly}
            onChange={session.newChat ? host => {
              if (!host) return;
              setSlash(null);
              mentionRef.current = null;
              setMention(null);
              useAgents.getState().setRemoteDraft(session.key, {
                host, mode: workMode === "ask" ? workMode : "agent", model: "", thinking: null,
              });
            } : undefined}/>
          {!multiProject && (
            <ChatProjects getDraft={getDraft} readOnly={security || workMode === "ask"} id={sid("agent-projects")} project={project}
              agent={session.agent} session={session.name} recordId={session.recordId} running={running} />
          )}
        </div>
      )}
      </>}>
      {session?.worktreeIntent && !running && (session.worktreeIntent.failed || (!text.trim() && hasAttachment)) && (
          <p id={sid("agent-worktree-retry")} role="status" className="px-2.5 pt-2 text-xs text-amber-300">
            {!text.trim() && hasAttachment ? "Enter a prompt to name the worktree."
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
          onRemoveContext={(id) => {
            useAgents.getState().removeContext(id, target);
            inputRef.current?.focusAtLastCaret();
          }}
          onRemoveMedia={(id) => {
            useAgents.getState().removeMedia(id, target);
            inputRef.current?.focusAtLastCaret();
          }}
        />
        <ComposerRow sid={sid} running={!!running} sendDisabled={sendDisabled} submitHint={submitHint} send={send}
          stop={() => {
            void useAgents.getState().cancel(target);
            inputRef.current?.focusAtLastCaret();
          }}>
            <ComposerInput
              id={sid("agent-input")}
              ref={inputRef}
              value={text}
              disabled={disabled}
              spellCheck={chatSettings.spellCheck}
              placeholder={
                disabled ? "This chat is open for editing in another window"
                  : running ? "Queue a follow-up"
                  : security ? "Optional focus for the branch review…"
                  : workMode === "simple" ? "Describe a quick edit, @ a file, or paste a screenshot..."
                  : workMode === "cheap" ? "Describe the task. Cheap mode will route routine work to lower-cost models..."
                  : workMode === "jev" ? "Describe the task. TypeSafe Jev checks prompt complexity and risk..."
                  : workMode === "swarm" ? "Describe the goal. Swarm will coordinate research, changes and verification..."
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
                    inputRef.current?.insertText(clipboard, "code");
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
                  if (isComposerSubmit(event, chatSettings.sendKey === "ctrl-enter")) {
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
              onLargePaste={attachPaste}
              onPaste={event => {
                const copied = project && pastedDraft(event.clipboardData, project);
                if (!copied) return onPaste(event);
                event.preventDefault();
                paste(copied);
                return true;
              }}
            />
        </ComposerRow>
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
        <AgentComposerToolbar
          choices={choices}
          sid={sid}
          project={project}
          multiProject={multiProject}
          session={session}
          target={target}
          inputRef={inputRef}
          agent={agent}
          workMode={workMode}
          visible={visible}
          providerPicker={providerPicker}
          onSummarize={disabled || running || queue.length ? undefined : onSummarize}
          pickMedia={pickMedia}
          pickComponent={draftId && !disabled ? startPick : undefined}
          picking={picking}
          toggleList={toggleList}
        />
    </ComposerFrame>
  );
});

function RemoteDraftComposer({ sid, project, preferred, draft, change, text, inputRef, disabled, blocked, setText, flush, onCreated }: {
  sid: (id: string) => string; project: string; preferred: string; draft: RemoteDraft; change: (next?: RemoteDraft) => void;
  text: string; inputRef: React.RefObject<ComposerInputHandle | null>; disabled: boolean; blocked?: string;
  setText: (value: string) => void; flush: () => void; onCreated: () => void;
}) {
  const { projects, providerPicker, link, space, agent, issue, installed, quotes, probe, offered, options, canFast, quotas } =
    useRemoteDestination(sid, project, preferred, draft, change, blocked);
  const { mode, model, thinking, host } = draft;
  const chat = useSettings(state => state.chat);
  const ctrlEnter = chat.sendKey === "ctrl-enter";
  const focus = () => inputRef.current?.focusAtLastCaret();
  const sendDisabled = disabled || !!issue || !space || !link.session?.online || !text.trim();
  function send() {
    if (sendDisabled || !space || selectedHost(useConnect.getState())) return;
    warnOnSend(quotas, agent, model);
    flush();
    backgroundProjects(host, link).start(space.id, agent, {
      text, settings: { mode, model, thinking, fast: canFast && draft.fast }, onCreated,
    });
  }
  return <QuotaContext.Provider value={quotas}><AgentComposer providerPicker={providerPicker} controlled={{
    sid, projects, daemonVersion: link.catalog?.daemonVersion,
    row: { running: false, sendDisabled, submitHint: ctrlEnter ? "Ctrl+Enter" : "Enter", send, stop() {} },
    input: {
      id: sid("agent-input"), ref: inputRef, value: text, disabled, spellCheck: chat.spellCheck,
      placeholder: installed ? "Ask " + agent : "Write a message…", onValue: setText, onBlur: flush, onCaret() {}, onPaste: () => false,
      onKeyDown: event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          if (isComposerSubmit(event, ctrlEnter)) send();
          else inputRef.current?.insertText("\n");
        } else if (event.key === "Tab" && event.shiftKey && options.length > 1) {
          event.preventDefault();
          change({ ...draft, mode: options[(options.findIndex(item => item.id === mode) + 1) % options.length].id as RemoteDraft["mode"] });
        }
      },
    },
    selectors: {
      agent, model, catalog: quotes, modelsLoading: !!probe?.loading, modelTitle: "Models on the selected computer",
      setModel: value => { change({ ...draft, model: value, thinking: null, fast: false }); focus(); },
      allowThinking: !!thinking || offered.some(isThinkingLevel), offered, thinkingValue: thinking, thinkingOverride: thinking,
      setThinking: value => { change({ ...draft, thinking: value }); focus(); },
      workMode: mode, setWorkMode: value => change({ ...draft, mode: value as RemoteDraft["mode"] }), options,
      closeMenu: focus, disabled: disabled || !installed,
    },
    tools: canFast && <FastToggle id={sid("agent-fast")} active={!!draft.fast} disabled={disabled}
      onChange={fast => { change({ ...draft, fast }); focus(); }}/>,
  }}/></QuotaContext.Provider>;
}

export function isComposerSubmit(event: React.KeyboardEvent, ctrlEnter: boolean) {
  return !event.altKey && (ctrlEnter
    ? event.ctrlKey || event.metaKey
    : !event.shiftKey && !event.ctrlKey && !event.metaKey);
}

export function ComposerRow({ sid, children, running, sendDisabled, submitHint, send, stop, stopDisabled, stopTitle }: {
  sid: (id: string) => string; children: React.ReactNode; running: boolean;
  sendDisabled: boolean; submitHint: string; send: () => void; stop: () => void; stopDisabled?: boolean; stopTitle?: string;
}) {
  return (
    <div id={sid("agent-composer-input-row")} className="flex items-start">
      <div id={sid("agent-composer-input-slot")} className="min-w-0 flex-1">
        {children}
      </div>
      <div id={sid("agent-composer-send-actions")} className="flex shrink-0 items-center gap-0.5 pt-1.5 pr-1.5">
        {running ? (
          <button
            id={sid("agent-stop")}
            type="button"
            title={stopTitle ?? "Stop (Esc)"} disabled={stopDisabled}
            aria-label={stopTitle ?? "Stop the agent"}
            onClick={stop}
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
  );
}
