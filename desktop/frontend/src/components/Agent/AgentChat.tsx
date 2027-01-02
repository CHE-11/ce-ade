import { useWriter, WriterNotice } from "@/components/ConversationWriter";
import { captureEdit, editHasSelection, restoreEdit, type SavedEdit } from "@/lib/composer-edit";
import { projectKey } from "../../lib/paths";
import { openTaskConfiguration } from "../../lib/open-task-configuration";
import { watchTaskConfig } from "../../lib/runtime/task-config";
import { useViewMetrics } from "../../lib/performance/resource-tracker";
import { Bookmark, Check, ChevronDown, ChevronRight, ClipboardPaste, Copy, Eraser, Eye, FileCode2, FilePen, MessageSquarePlus, Pencil, Scissors, ScrollText, ShieldAlert, ShieldCheck, Sparkles, Square, SquareTerminal, Star, Trash2, Undo2, X } from "lucide-react";
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useChatRename } from "./useChatRename";
import { useShallow } from "zustand/react/shallow";
import { agentSettingsWithDefaultProvider, defaultChoiceMenuLabel } from "../../lib/agent-defaults";
import { useChatProviders } from "./useChatProviders";
import { ComposerQuotas, useQuotas } from "./ComposerQuotas";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";
import { OrchestratorComposer } from "./Orchestrator/OrchestratorComposer";
import { cn } from "../../lib/cn";
import { sessionKey, useSessionSlice, useAgents, type TranscriptItem } from "../../lib/stores/agents";
import { CodeModeCard } from "./CodeMode/CodeModeCard";
import { lastTurnId } from "../../lib/code-mode";
import { useEditor } from "../../lib/stores/editor";
import { AgentPresetMenuItems } from "./AgentPresetMenuItems";
import type { AgentPreset } from "../../../../types/git";
import { builtinAgentLabel } from "../../lib/agent-models";
import { applyAgentPreset, openNewAgentChat, switchAgentProvider } from "../../lib/reuse-editor-tab";
import { capturedFileDiff, turnProjectPath, useTurns } from "../../lib/turn-changes";
import { saveAgentDefaults, useSettings } from "../../lib/stores/settings";
import { useOnline } from "../../lib/use-online";
import { relativeTo, sameProject } from "../../lib/paths";
import { domId, messageOf, normalizePath } from "../../lib/tree";
import { chatProjects, scopeKey, useProjectScopeRevision } from "../../lib/chat-projects";
import { FileChangeCard } from "./FileChangeCard";
import { editedPaths, reviewPath } from "../../lib/agent-edits";
import { statPath, writeTextFile } from "../../lib/workbench-client";
import { Button } from "../Button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { useTasks } from "../../lib/stores/tasks";
import { useWorkspace } from "../../lib/stores/workspace";
import { useProjectDiagnostics } from "../../lib/agent/diagnostics-store";
import { AgentComposer, type ComposerActions, type ControlledComposer } from "./AgentComposer";
import { contextMentionToken } from "../../lib/agent-mentions";
import { attachmentAt, copyDraft, hasInput, readDraftClipboard, type ComposerTransfer } from "../../lib/composer-transfer";
import { AgentQuestionCard } from "./AgentQuestionCard";
import { CheapRunCard } from "./CheapRunCard";
import { SwarmRecoveryBanner } from "./SwarmRecoveryBanner";
import { SwarmRunCard } from "./SwarmRunCard";
import { AgentTranscript } from "./AgentTranscript";
import { AgentValidationBanner } from "./AgentValidationBanner";
import { transcriptSelection } from "../../lib/agent/selected-markdown";
import { permissionForSession } from "../../lib/agent-permissions";
import { permissionPreview } from "../../lib/permission-preview";
import { questionForSession } from "../../lib/agent-questions";
import { AgentFileChange } from "./AgentFileChange";
import { AgentApprovalAsk } from "./AgentApprovalAsk";


type Props = {
  project: string | null;
  repos: string[];
  agent: string;
  sessionName: string;
  focusNonce: number;
  /** Id prefix so two agent tabs can be open together. */
  scope?: string;
  groupId?: string;
  /** False while this chat tab is mounted but hidden. */
  visible?: boolean;
  onOpenDiff: (path: string) => void;
  onOpenSettings: () => void;
};

const RULES_TEMPLATE = `---
description: Project rules for the agent.
alwaysApply: true
---

# Rules

The agent follows these rules on every turn in this project.

- 
`;

function transcriptPlain(items: TranscriptItem[]) {
  const lines: string[] = [];
  for (const item of items) {
    if (item.kind === "user" || item.kind === "message" || item.kind === "thought") {
      const text = item.text.trim();
      if (text) lines.push(text);
    } else if (item.kind === "tool" && item.title.trim()) {
      lines.push(item.title.trim());
    } else if (item.kind === "plan") {
      const text = item.entries.map((entry) => entry.content.trim()).filter(Boolean).join("\n");
      if (text) lines.push(text);
    }
  }
  return lines.join("\n\n");
}

async function openRules(project: string | null) {
  if (!project) return;
  const path = ".ce-ade/rules/rules.mdc";
  try {
    const stat = await statPath(project, path);
    if (!stat.exists) {
      await writeTextFile({ project, path, text: RULES_TEMPLATE, encoding: "utf-8", eol: "lf", expectedMtimeMs: null });
    }
    useEditor.getState().openFile(path);
    useAgents.getState().showNotice(null);
  } catch (caught) {
    useAgents.getState().showNotice(messageOf(caught));
  }
}


const pickerButtonClass = "inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 aria-expanded:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400";

type RemoteChatProps = {
  remote: import("../../lib/stores/agents").SessionState;
  notices: React.ReactNode;
  earlier?: () => void;
  children: React.ReactNode;
  providers: string[];
  /** Why a provider cannot be chosen on that computer. */
  unavailable?: (agent: string) => string | undefined;
  presets?: { problemOf: (preset: AgentPreset) => string | null; pick: (preset: AgentPreset) => void; disabled: boolean };
  switchProvider: (agent: string) => void;
  providerDisabled: boolean;
  composer: ControlledComposer;
};

function ChatPanel({ sid, children, menus, input, ...events }: {
  sid: (id: string) => string; children: React.ReactNode; menus?: React.ReactNode; input?: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  return <section id={sid("agent-panel")} data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900" {...events}>
    {input}
    <div id={sid("agent-body")} className="mx-auto flex min-h-0 w-full max-w-full flex-1 flex-col" style={{ maxWidth: "min(100%, var(--chat-width))" }}>
      {children}
    </div>
    {menus}
  </section>;
}

function ProviderPicker({ sid, agent, agents, running, labelOf, menu, open, dismiss, pick, onDefault, disabled, newChatMenu, unavailable, children }: {
  sid: (id: string) => string; agent: string; agents: string[]; running: boolean; labelOf: (agent: string) => string;
  menu: { x: number; y: number } | null; open: (event: ReactMouseEvent) => void; dismiss: () => void;
  pick: (agent: string) => void; onDefault?: (event: ReactMouseEvent, agent: string) => void;
  disabled?: boolean; newChatMenu?: boolean; unavailable?: (agent: string) => string | undefined; children?: React.ReactNode;
}) {
  const quotas = useQuotas();
  return <>
    <button id={sid("agent-picker")} type="button" aria-haspopup="menu" aria-expanded={!!menu}
      aria-label={(newChatMenu ? "New chat provider, " : "Harness, ") + labelOf(agent)} title={(newChatMenu ? "New chat provider · " : "Harness · ") + labelOf(agent)}
      disabled={disabled} onClick={open}
      onContextMenu={event => onDefault?.(event, agent)}
      className={cn(pickerButtonClass, newChatMenu && "w-4 text-zinc-400")}>
      {newChatMenu ? <ChevronDown id={sid("agent-picker-chevron")} size={13}/> : hasAgentBrand(agent) ? (
        <AgentBrandIcon id={sid("agent-picker-brand")} agent={agent} className={cn(running && "agent-pulse")} />
      ) : (
        <Sparkles id={sid("agent-picker-brand")} size={14} className={cn("shrink-0 text-violet-300", running && "agent-pulse")} />
      )}
    </button>
    {menu ? (
      <ContextMenu id={sid("agent-picker-menu")} label="Harnesses" x={menu.x} y={menu.y} retainOnNested onClose={dismiss}
        className="max-h-[80vh] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto [&_button:disabled]:opacity-60">
        {agents.length === 0 ? (
          <ContextMenuItem id={sid("agent-picker-empty")} icon={<Sparkles />} label="No harnesses enabled" disabled onClick={dismiss} />
        ) : (
          agents.map(name => {
            const missing = unavailable?.(name);
            const limit = quotas.get(name)?.provider;
            return <ContextMenuItem
              id={domId(sid("agent-picker-item"), name)}
              key={name}
              icon={
                hasAgentBrand(name) ? (
                  <AgentBrandIcon id={domId(sid("agent-picker-icon"), name)} agent={name} />
                ) : name === agent ? (
                  <Check />
                ) : (
                  <Sparkles />
                )
              }
              disabled={!!missing || limit?.disabled}
              title={missing ?? limit?.detail}
              trailing={missing ? <span id={domId(sid("agent-picker-missing"), name)} className="text-[11px] text-zinc-400">Not installed</span>
                : <span className="inline-flex max-w-[55%] items-center gap-1">
                  {limit && <span id={domId(sid("agent-picker-quota"), name)} className={cn("truncate text-[11px] tabular-nums", !limit.disabled && "text-amber-400")}>{limit.note}</span>}
                  {hasAgentBrand(name) && name === agent && <Check id={domId(sid("agent-picker-check"), name)} className="size-3.5 text-zinc-300" />}
                </span>}
              label={labelOf(name)}
              onClick={() => pick(name)}
              onContextMenu={(event) => onDefault?.(event, name)}
            />;
          })
        )}
        {children}
      </ContextMenu>
    ) : null}
  </>;
}

const remoteId = (id: string) => "daemon-" + id;

export function HostProviderPicker({ agent, providers, disabled, running = false, newChat = false, unavailable, onChange, sid }: {
  sid?: (id: string) => string;
  agent: string; providers: string[]; disabled: boolean; running?: boolean; newChat?: boolean; unavailable?: (agent: string) => string | undefined; onChange: (provider: string) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return <ProviderPicker sid={sid ?? (newChat ? id => "daemon-new-" + id : remoteId)} newChatMenu={newChat}
    agent={agent} agents={providers} labelOf={builtinAgentLabel} running={running} menu={menu} disabled={disabled} unavailable={unavailable}
    open={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      setMenu(menu ? null : { x: rect.left, y: rect.bottom + 4 });
    }}
    dismiss={() => setMenu(null)} pick={name => {
      setMenu(null);
      if (!disabled && name !== agent) onChange(name);
    }}/>;
}

function HostPresetPicker({ problemOf, pick, disabled }: NonNullable<RemoteChatProps["presets"]>) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return <>
    <button id={remoteId("agent-preset-picker")} ref={button} type="button" aria-haspopup="menu" aria-expanded={!!menu}
      aria-label="Presets" title="Presets" disabled={disabled} className={pickerButtonClass}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu(menu ? null : { x: rect.left, y: rect.bottom + 4 });
      }}>
      <Bookmark id={remoteId("agent-preset-icon")} size={14} />
    </button>
    {menu && <ContextMenu id={remoteId("agent-preset-menu")} label="Presets" x={menu.x} y={menu.y} triggerRef={button}
      className="max-h-[min(24rem,80vh)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto"
      onClose={() => setMenu(null)} onEscape={() => {
        setMenu(null);
        button.current?.focus();
        return true;
      }}>
      <AgentPresetMenuItems sid={remoteId} problemOf={problemOf}
        onPick={preset => { setMenu(null); pick(preset); }}
        onSettings={() => { setMenu(null); useEditor.getState().openSettings("agents"); }} />
    </ContextMenu>}
  </>;
}

export const AgentChat = memo(function AgentChat(props: Props | RemoteChatProps) {
  if (!("remote" in props)) return <LocalAgentChat {...props}/>;
  const { remote, notices, earlier, children, providers, unavailable, presets, switchProvider, providerDisabled, composer } = props;
  const picker = <>
    {presets && <HostPresetPicker {...presets}/>}
    <HostProviderPicker agent={remote.agent} providers={providers} unavailable={unavailable} running={!!remote.running}
      disabled={providerDisabled} onChange={switchProvider}/>
  </>;
  return <ChatPanel sid={remoteId}>
    {notices}
    <AgentTranscript key={remote.key} remote onLoadEarlier={earlier} scope="daemon" session={remote} project={null} onRetry={() => {}} onOpenDiff={() => {}} />
    {children}
    <AgentComposer controlled={composer} providerPicker={picker}/>
  </ChatPanel>;
});

const LocalAgentChat = memo(function LocalAgentChat({ project, repos, agent, sessionName, focusNonce, scope = "", groupId, visible = true, onOpenDiff, onOpenSettings }: Props) {
  useViewMetrics("agent", visible);
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const sessions = useAgents((state) => state.sessions);
  const header = useSessionSlice(
    sessionKey(agent, sessionName),
    useShallow((session) => {
      return {
        running: Boolean(session?.running),
        remoteDraft: !!session?.remoteDraft,
        itemCount: session?.items.length ?? 0,
        hasSession: Boolean(session),
        recordId: session?.recordId,
        workMode: session?.workMode,
      };
    }),
  );
  const [menu, setMenu] = useState<{ kind: "provider" | "preset"; x: number; y: number } | null>(null);
  const presetButton = useRef<HTMLButtonElement>(null);
  const [defaultMenu, setDefaultMenu] = useState<{ provider: string; x: number; y: number } | null>(null);
  const { agents, labelOf } = useChatProviders();
  const composer = useRef<ComposerActions>(null);
  const savedEdit = useRef<SavedEdit | null>(null);
  const [chatMenu, setChatMenu] = useState<{
    x: number; y: number; field: boolean; selection: ReturnType<typeof transcriptSelection>; userId: string | null;
    messageText: string; draft: ComposerTransfer | null; attachment: ComposerTransfer | null;
    messageDraft: ComposerTransfer | null;
  } | null>(null);
  useEffect(() => {
    savedEdit.current = null;
    setChatMenu(null);
    setMenu(null);
    setDefaultMenu(null);
  }, [project, agent, sessionName, visible]);
  const loggedPrompt = useAgents((state) => {
    if (!chatMenu?.userId) return;
    const items = state.states[sessionKey(agent, sessionName)]?.items;
    const turnId = items?.find(item => item.kind === "user" && item.id === chatMenu.userId)?.turnId;
    if (!turnId || turnId === "history") return;
    // Use the backend's redacted log entry, including the rules and permissions in effect at send time.
    const prefix = "stdin\n";
    return state.logs[turnId]?.find(log => log.stream === "sent" && log.line.startsWith(prefix))?.line.slice(prefix.length);
  });
  const { input, startRename, recordId } = useChatRename(project, agent, sessionName, scope);
  const target = { agent, session: sessionName };

  useEffect(() => {
    if (visible) useAgents.getState().prepareSession(agent, sessionName);
  }, [visible, agent, sessionName]);

  const taskSnapshot = useTasks(state => project ? state.loaded[projectKey(project)] : undefined);
  const taskSignature = JSON.stringify([taskSnapshot?.taskConfigFile, taskSnapshot?.tasks, taskSnapshot?.tasksError, taskSnapshot?.tasksWarnings]);
  useEffect(() => {
    if (visible && project) void useWorkspace.getState().discover(project, true);
  }, [visible, project, taskSignature]);

  useEffect(() => {
    if (!visible || !project) return;
    return watchTaskConfig(project, () => useTasks.getState().load(project), error => useAgents.getState().showNotice(String(error)));
  }, [visible, project]);

  const selectPanel = () => {
    const agents = useAgents.getState();
    if (visible && project && agents.project && sameProject(agents.project, project)) {
      agents.select(agent, sessionName);
    }
  };

  const openChatMenu = (event: ReactMouseEvent) => {
    if (event.target instanceof Element && event.target.closest("[role='menu']")) return;
    event.preventDefault();
    const edit = captureEdit(event.target);
    savedEdit.current = edit;
    const selection = edit ? null : transcriptSelection(event.currentTarget);
    const element = event.target instanceof Element ? event.target : null;
    const userId = element?.closest<HTMLElement>("[data-chat-user]")?.dataset.chatUser ?? null;
    const messageId = userId ?? element?.closest<HTMLElement>("[data-chat-reply]")?.dataset.chatReply;
    const message = messageId && useAgents.getState().states[sessionKey(agent, sessionName)]?.items.find(item => item.id === messageId);
    const messageText = message && (message.kind === "user" || message.kind === "message") ? message.text : "";
    const messageDraft = message && message.kind === "user" && (message.context.length > 0 || message.media.length > 0)
      ? { text: message.text, context: message.context, media: message.media }
      : null;
    const chip = element?.closest<HTMLElement>("[data-attachment-id], [data-attachment-media], [data-mention-token]");
    const draft = element?.closest("[data-composer-input]") ? composer.current?.draft() ?? null : null;
    let attachment: ComposerTransfer | null = null;
    if (chip) {
      const source = message && message.kind === "user" ? message :
        element?.closest("[data-agent-composer]") ? composer.current?.draft() : null;
      if (source) attachment = attachmentAt(source, chip.dataset, contextMentionToken);
    }
    setMenu(null);
    setDefaultMenu(null);
    setChatMenu({ x: event.clientX, y: event.clientY, field: edit != null, selection, userId, messageText, draft, attachment, messageDraft });
  };

  const closeChatMenu = () => setChatMenu(null);

  const runEdit = (command: "cut" | "copy" | "paste") => {
    const edit = savedEdit.current;
    restoreEdit(edit);
    const wrote = document.execCommand(command);
    closeChatMenu();
    if (command === "paste" && !wrote && edit) {
      const value = edit.element.textContent;
      const read = chatMenu?.draft && project ? readDraftClipboard(project) : navigator.clipboard.readText();
      void read.then(result => {
        if (savedEdit.current !== edit || !edit.element.isConnected || document.activeElement !== edit.element ||
            edit.element.textContent !== value) return;
        restoreEdit(edit);
        if (typeof result !== "string") composer.current?.paste(result);
        else if (chatMenu?.draft) composer.current?.paste({ text: result, context: [], media: [] });
        else document.execCommand("insertText", false, result);
      }).catch((caught: unknown) => useAgents.getState().showNotice(messageOf(caught)));
    }
  };

  const copyInput = (draft: ComposerTransfer | null) => {
    closeChatMenu();
    if (!draft || !project) return;
    void copyDraft(project, draft).catch(error => {
      if (useAgents.getState().project === project) {
        useAgents.getState().showNotice("Could not copy to clipboard. " + messageOf(error));
      }
    });
  };

  const copyText = (text: string | undefined) => {
    closeChatMenu();
    if (!text) return;
    void navigator.clipboard.writeText(text).catch((caught: unknown) => useAgents.getState().showNotice(messageOf(caught)));
  };

  const copyEntireChat = () => copyText(transcriptPlain(useAgents.getState().states[sessionKey(agent, sessionName)]?.items ?? []));

  const openPicker = (event: ReactMouseEvent, kind: "provider" | "preset") => {
    const rect = event.currentTarget.getBoundingClientRect();
    setChatMenu(null);
    setDefaultMenu(null);
    setMenu(menu?.kind === kind ? null : { kind, x: rect.left, y: rect.bottom + 4 });
  };

  const pick = (nextAgent: string) => {
    setMenu(null);
    setDefaultMenu(null);
    if (project) switchAgentProvider(project, target, nextAgent, groupId, header.workMode === "simple");
  };

  const openProviderDefaultMenu = (event: ReactMouseEvent, provider: string) => {
    event.preventDefault();
    event.stopPropagation();
    setChatMenu(null);
    setDefaultMenu({ provider, x: event.clientX, y: event.clientY });
  };

  const saveDefaultProvider = (provider: string) => {
    setMenu(null);
    setDefaultMenu(null);
    void saveAgentDefaults((agents) => agentSettingsWithDefaultProvider(agents, provider)).catch((error) => {
      useAgents.getState().showNotice(`Could not save the default harness. ${String(error)}`);
    });
  };

  const createChat = () => openNewAgentChat(agent, groupId, header.workMode === "simple");

  return (
    <ChatPanel sid={sid} input={input}
      onContextMenu={openChatMenu}
      onPointerDownCapture={(event) => {
        // The transcript and panel background don't necessarily take DOM focus.
        if (event.button === 0) selectPanel();
      }}
      onFocusCapture={selectPanel}
      menus={<>
      {chatMenu ? (
        <ContextMenu id={sid("agent-chat-menu")} label="Chat" x={chatMenu.x} y={chatMenu.y} onClose={closeChatMenu}>
          {chatMenu.attachment && (
            <ContextMenuItem
              id={sid("agent-chat-menu-copy-attachment")}
              icon={<Copy />}
              label="Copy attachment"
              onClick={() => copyInput(chatMenu.attachment)}
            />
          )}
          {chatMenu.draft && (
            <>
              <ContextMenuItem
                id={sid("agent-chat-menu-copy-input")}
                icon={<Copy />}
                label="Copy input with attachments"
                disabled={!hasInput(chatMenu.draft)}
                onClick={() => copyInput(chatMenu.draft)}
              />
              <ContextMenuSeparator id={sid("agent-chat-menu-separator-draft")} />
            </>
          )}
          {chatMenu.userId ? (
            <>
              <ContextMenuItem
                id={sid("agent-chat-menu-copy-prompt")}
                icon={<Copy />}
                label="Copy prompt from log"
                disabled={!loggedPrompt}
                title={loggedPrompt ? "Includes instructions sent to the agent. Long prompts may be truncated and image data omitted." : "This prompt is unavailable in the runtime log."}
                onClick={() => copyText(loggedPrompt)}
              />
              <ContextMenuItem
                id={sid("agent-chat-menu-edit")}
                icon={<Pencil />}
                label="Edit message"
                disabled={header.running}
                title="Change this message and continue from here"
                onClick={() => {
                  const userId = chatMenu.userId;
                  closeChatMenu();
                  if (userId) void useAgents.getState().rewindChat(userId, "edit", target);
                }}
              />
              <ContextMenuItem
                id={sid("agent-chat-menu-revert")}
                icon={<Undo2 />}
                label="Revert to here"
                disabled={header.running}
                title="Drop the reply and everything after this message"
                onClick={() => {
                  const userId = chatMenu.userId;
                  closeChatMenu();
                  if (userId) void useAgents.getState().rewindChat(userId, "keep", target);
                }}
              />
              <ContextMenuSeparator id={sid("agent-chat-menu-separator-message")} />
            </>
          ) : null}
          {chatMenu.field ? (
            <>
              <ContextMenuItem id={sid("agent-chat-menu-cut")} icon={<Scissors />} label="Cut" disabled={!editHasSelection(savedEdit.current)} onClick={() => runEdit("cut")} />
              <ContextMenuItem id={sid("agent-chat-menu-copy")} icon={<Copy />} label="Copy" disabled={!editHasSelection(savedEdit.current)} onClick={() => runEdit("copy")} />
              <ContextMenuItem id={sid("agent-chat-menu-paste")} icon={<ClipboardPaste />} label="Paste" onClick={() => runEdit("paste")} />
              <ContextMenuSeparator id={sid("agent-chat-menu-separator-edit")} />
            </>
          ) : chatMenu.selection ? (
            <>
              <ContextMenuItem
                id={sid("agent-chat-menu-copy-selection")}
                icon={<Copy />}
                label="Copy"
                onClick={() => {
                  closeChatMenu();
                  void chatMenu.selection?.copy().catch(error => useAgents.getState().showNotice(messageOf(error)));
                }}
              />
            </>
          ) : null}
          {(chatMenu.selection || chatMenu.messageText) && (
            <ContextMenuItem id={sid("agent-chat-menu-copy-markdown")} icon={<FileCode2 />} label="Copy as Markdown"
              onClick={() => copyText(chatMenu.selection?.markdown ?? chatMenu.messageText)} />
          )}
          {chatMenu.messageText && <ContextMenuItem id={sid("agent-chat-menu-copy-chat")} icon={<Copy />} label="Copy Chat" onClick={() => copyText(chatMenu.messageText)} />}
          {chatMenu.messageDraft && (
            <ContextMenuItem
              id={sid("agent-chat-menu-copy-message-attachments")}
              icon={<Copy />}
              label="Copy with attachments"
              disabled={!hasInput(chatMenu.messageDraft)}
              onClick={() => copyInput(chatMenu.messageDraft)}
            />
          )}
          <ContextMenuItem id={sid("agent-chat-menu-copy-entire-chat")} icon={<Copy />} label="Copy Entire Chat" disabled={!header.hasSession || header.itemCount === 0} onClick={copyEntireChat} />
          <ContextMenuSeparator id={sid("agent-chat-menu-separator-actions")} />
          <ContextMenuItem id={sid("agent-chat-menu-new")} icon={<MessageSquarePlus />} label="New chat" onClick={() => { closeChatMenu(); createChat(); }} />
          <ContextMenuItem id={sid("agent-chat-menu-rename")} icon={<Pencil />} label="Rename" disabled={!project || !recordId} title={recordId ? "Rename this chat" : "This chat is not saved yet"} onClick={() => { closeChatMenu(); startRename(); }} />
          <ContextMenuItem
            id={sid("agent-chat-menu-clear")}
            icon={<Eraser />}
            label="Clear transcript"
            disabled={!header.hasSession || header.itemCount === 0}
            onClick={() => {
              closeChatMenu();
              useAgents.getState().clearTranscript(target);
            }}
          />
          <ContextMenuItem
            id={sid("agent-chat-menu-validate")}
            icon={<ShieldCheck />}
            label="Run validation checks"
            disabled={!project}
            onClick={() => {
              closeChatMenu();
              if (project) void useWorkspace.getState().runChecks(project, sessionKey(agent, sessionName));
            }}
          />
          <ContextMenuItem
            id={sid("agent-chat-menu-edit-tasks")}
            icon={<FileCode2 />}
            label="Edit Tasks"
            disabled={!project}
            onClick={() => {
              closeChatMenu();
              if (project) void openTaskConfiguration(project);
            }}
          />
          <ContextMenuItem
            id={sid("agent-chat-menu-rules")}
            icon={<ScrollText />}
            label="Edit rules"
            disabled={!project}
            onClick={() => {
              closeChatMenu();
              void openRules(project);
            }}
          />
          <ContextMenuSeparator id={sid("agent-chat-menu-separator-session")} />
          {header.running ? (
            <ContextMenuItem
              id={sid("agent-chat-menu-stop")}
              icon={<Square />}
              label="Stop"
              onClick={() => {
                closeChatMenu();
                void useAgents.getState().cancel(target);
              }}
            />
          ) : null}
          <ContextMenuItem
            id={sid("agent-chat-menu-close")}
            icon={<Trash2 />}
            label="Close chat"
            danger
            disabled={!sessions.some((item) => item.name === sessionName) || header.running}
            onClick={() => {
              closeChatMenu();
              void useAgents.getState().closeSession(agent, sessionName).then(closed => {
                if (!closed) return;
                const ids = Object.values(useEditor.getState().tabs)
                  .filter((tab) => tab.kind === "agent" && tab.agent === agent && tab.session === sessionName)
                  .map((tab) => tab.id);
                if (ids.length > 0) useEditor.getState().closeTabs(ids);
              });
            }}
          />
        </ContextMenu>
      ) : null}
      {menu?.kind === "preset" && project && (
        <ContextMenu id={sid("agent-preset-menu")} label="Presets" className="max-h-[min(24rem,80vh)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto" x={menu.x} y={menu.y}
          triggerRef={presetButton} onClose={() => setMenu(null)} onEscape={() => {
            setMenu(null);
            presetButton.current?.focus();
            return true;
          }}>
          <AgentPresetMenuItems sid={sid}
            onPick={preset => {
              setMenu(null);
              applyAgentPreset(project, target, preset, groupId);
            }}
            onSettings={() => {
              setMenu(null);
              onOpenSettings();
            }} />
        </ContextMenu>
      )}
      {defaultMenu ? (
        <ContextMenu id={sid("agent-picker-default-menu")} label="Harness default" x={defaultMenu.x} y={defaultMenu.y} nested className="z-[60] max-w-96" onClose={() => setDefaultMenu(null)}>
          <ContextMenuItem
            id={sid("agent-picker-set-default")}
            icon={<Star id={sid("agent-picker-set-default-icon")} size={14} />}
            label={defaultChoiceMenuLabel(labelOf(defaultMenu.provider))}
            title={`Use ${labelOf(defaultMenu.provider)} as the default harness.`}
            disabled={useSettings.getState().agents.defaultAgent === defaultMenu.provider}
            onClick={() => saveDefaultProvider(defaultMenu.provider)}
          />
        </ContextMenu>
      ) : null}
      </>}>
        {!project ? (
          <p id={sid("agent-no-project")} className="m-auto px-6 text-center text-xs text-zinc-500">
            Open a project to talk to an agent. Sessions are kept per project folder.
          </p>
        ) : (
          <ComposerQuotas providers={visible && !header.remoteDraft ? agents : []}>
          <ChatBody
            providerPicker={
              <>
                <button id={sid("agent-preset-picker")} ref={presetButton} type="button" aria-haspopup="menu"
                  aria-expanded={menu?.kind === "preset"} aria-label="Presets" title="Presets"
                  onClick={event => openPicker(event, "preset")}
                  className={pickerButtonClass}>
                  <Bookmark id={sid("agent-preset-icon")} size={14} />
                </button>
                <ProviderPicker sid={sid} agent={agent} agents={agents} labelOf={labelOf} running={header.running}
                  menu={menu?.kind === "provider" ? menu : null} open={event => openPicker(event, "provider")}
                  dismiss={() => setMenu(null)} onDefault={openProviderDefaultMenu} pick={pick}>
                  <ContextMenuSeparator id={sid("agent-picker-separator")} />
                  <ContextMenuItem
                    id={sid("agent-picker-default")}
                    icon={<Check className={useSettings.getState().agents.defaultAgent === agent ? "text-sky-400" : "opacity-0"} />}
                    label={`Use ${labelOf(agent)} by default`}
                    onClick={() => {
                      setMenu(null);
                      saveDefaultProvider(agent);
                    }}
                  />
                  <ContextMenuItem
                    id={sid("agent-picker-settings")}
                    icon={<Sparkles />}
                    label="Add a custom agent…"
                    onClick={() => {
                      setMenu(null);
                      onOpenSettings();
                    }}
                  />
                </ProviderPicker>
              </>
            }
            composer={composer}
            scope={scope}
            project={project}
            repos={repos}
            agent={agent}
            sessionName={sessionName}
            visible={visible}
            focusNonce={focusNonce}
            groupId={groupId}
            onOpenDiff={onOpenDiff}
            onRetry={(text, policyOverride, context, media) => useAgents.getState().send(text, { policyOverride, context, media, agent, session: sessionName })}
          />
          </ComposerQuotas>
        )}
    </ChatPanel>
  );
});

function latestFileDiffs(project: string, items: TranscriptItem[]) {
  const found = new Map<string, { oldText: string | null; newText?: string }>();
  for (const item of items) {
    if (item.kind === "user") found.clear();
    if (item.kind !== "tool" || item.status !== "completed") continue;
    for (const content of item.content) {
      if (content.type !== "diff" || !content.path) continue;
      const relative = reviewPath(relativeTo(project, content.path) ?? content.path);
      if (!relative) continue;
      const key = normalizePath(relative);
      const first = found.get(key);
      if (content.oldText === undefined && !first) continue;
      found.set(key, { oldText: first ? first.oldText : content.oldText ?? null, newText: content.newText });
    }
  }
  return found;
}

function LinkedChanges({ id, chat, items, project, agent, session }: { id: string; chat: string; items: TranscriptItem[]; project: string; agent: string; session: string }) {
  const revision = useProjectScopeRevision();
  const captured = useTurns(state => {
    const turnId = items.at(-1)?.turnId;
    if (!turnId || turnId === "history") return undefined;
    return state.turns.find(turn => sameProject(turn.project, project) && turn.agent === agent && turn.session === session && turn.revision === turnId);
  });
  const groups = useMemo(() => {
    const roots = chatProjects(chat);
    if (!roots.length) return [];
    let start = items.length;
    while (start > 0 && items[start - 1].kind !== "user") start--;
    const latest = items.slice(start);
    return roots.flatMap(root => {
      const files = new Set<string>();
      for (const item of latest) {
        if (item.kind !== "tool" || item.status !== "completed") continue;
        for (const path of editedPaths(item)) {
          const relative = reviewPath(relativeTo(root.path, path) ?? "");
          if (relative) files.add(relative);
        }
      }
      const diffs = latestFileDiffs(root.path, latest);
      for (const file of captured?.files ?? []) {
        const relative = turnProjectPath(root.path, file);
        if (!relative) continue;
        files.add(relative);
        const diff = capturedFileDiff(file);
        if (diff) diffs.set(normalizePath(relative), diff);
      }
      return files.size ? [{ root, files, diffs }] : [];
    });
  }, [chat, items, revision, captured]);
  if (!groups.length) return null;
  return <div id={id} className="max-h-60 shrink-0 overflow-auto border-t border-zinc-800 px-2">
    {groups.map(({ root, files, diffs }, i) => (
      <details id={id + "-" + i} key={root.id}>
        <summary id={id + "-title-" + i} title={root.path} className="cursor-pointer truncate py-1 text-xs text-zinc-300">
          {root.path.split(/[\\/]/).pop()} · {files.size} {files.size === 1 ? "file" : "files"} edited
        </summary>
        {[...files].map((path, j) => <FileChangeCard key={path} id={id + "-" + i + "-" + j}
          path={path} {...diffs.get(normalizePath(path))} />)}
      </details>
    ))}
  </div>;
}

function changeId(path: string) {
  return path.replace(/[^\w-]+/g, "_");
}

const ChatBody = memo(function ChatBody({
  composer,
  providerPicker,
  scope,
  project,
  repos,
  agent,
  sessionName,
  visible,
  focusNonce,
  groupId,
  onOpenDiff,
  onRetry,
}: {
  composer: React.RefObject<ComposerActions | null>;
  providerPicker: React.ReactNode;
  scope: string;
  project: string;
  repos: string[];
  agent: string;
  sessionName: string;
  visible: boolean;
  focusNonce: number;
  groupId?: string;
  onOpenDiff: (path: string) => void;
  onRetry: (text: string, policyOverride: string | null, context: Extract<TranscriptItem, { kind: "user" }>["context"], media: Extract<TranscriptItem, { kind: "user" }>["media"]) => void;
}) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const session = useSessionSlice(visible ? sessionKey(agent, sessionName) : null, current => current);
  const [draftDirty, setDraftDirty] = useState(false);
  const access = useWriter(visible && session ? { kind: "agent", project, agent, session: sessionName } : null,
    draftDirty || !!session?.running || !!session?.queue.length, session?.items, items => {
      if (!items || !session || useAgents.getState().project !== project) return;
      useAgents.setState(state => {
        const local = state.states[session.key];
        if (!local || local.running) return state;
        return { states: { ...state.states, [session.key]: { ...local, items } } };
      });
    });
  const changedCount = Object.keys(session?.changed ?? {}).length;
  const diagnostics = useProjectDiagnostics(visible ? project : null);
  const editedErrorCount = useMemo(() => {
    if (!changedCount || !session) return 0;
    const edited = new Set(Object.keys(session.changed).map((p) => normalizePath(p).toLowerCase()));
    return diagnostics.filter((d) => d.severity === "error" && edited.has(normalizePath(d.path).toLowerCase())).length;
  }, [changedCount, session?.changed, diagnostics]);
  const sessionIdentity = session ? JSON.stringify([project, session.key, session.recordId]) : "";
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesOpenFor, setFilesOpenFor] = useState(sessionIdentity);
  if (filesOpenFor !== sessionIdentity) {
    setFilesOpenFor(sessionIdentity);
    setFilesOpen(false);
  }
  const latestTurnId = session?.items.at(-1)?.turnId;
  const capturedTurn = useTurns(state => !filesOpen || !latestTurnId || latestTurnId === "history" ? undefined :
    state.turns.find(turn => sameProject(turn.project, project) && turn.agent === agent && turn.session === sessionName && turn.revision === latestTurnId));
  const fileDiffs = useMemo(() => {
    if (!filesOpen || !session) return null;
    const diffs = latestFileDiffs(project, session.items);
    for (const file of capturedTurn?.files ?? []) {
      const path = turnProjectPath(project, file);
      const diff = capturedFileDiff(file);
      if (path && diff) diffs.set(normalizePath(path), diff);
    }
    return diffs;
  }, [filesOpen, project, session?.items, capturedTurn]);
  // Streamed output renders at low priority so keystrokes in the composer are never queued behind the transcript.
  const current = useMemo(() => ({ session, sessionIdentity }), [session, sessionIdentity]);
  const deferred = useDeferredValue(current);
  const deferredSession = deferred.sessionIdentity === sessionIdentity ? deferred.session : undefined;
  const tail = session?.items.at(-1);
  const previousTail = deferredSession?.items.at(-1);
  // A new row (including the first assistant fragment) is immediately visible.
  // Further deltas for the same row can yield to typing.
  const transcriptSession = session?.running && deferredSession?.running?.turnId === session.running.turnId &&
    (tail?.kind === "message" || tail?.kind === "thought") &&
    previousTail?.kind === tail.kind && previousTail.id === tail.id ? deferredSession : session;
  const pendingPermissions = useAgents((state) => state.pendingPermissions);
  const [answeringPermission, setAnsweringPermission] = useState(false);
  const [askingApproval, setAskingApproval] = useState(false);
  const activeSession = useAgents((state) => state.active);
  const managed = /^(orchestrator|assignment)-[0-9a-f-]{36}$/.test(sessionName);
  const permission = useMemo(
    () =>
      permissionForSession(pendingPermissions, {
        project,
        agent,
        sessionName,
        turnId: session?.running?.turnId ?? null,
        active: activeSession,
        items: session?.items,
      }),
    [pendingPermissions, project, agent, sessionName, session?.running?.turnId, activeSession, session?.items],
  );
  const pendingQuestions = useAgents((state) => state.pendingQuestions);
  const question = useMemo(
    () =>
      questionForSession(pendingQuestions, {
        project,
        agent,
        sessionName,
        turnId: session?.running?.turnId ?? null,
      }),
    [pendingQuestions, project, agent, sessionName, session?.running?.turnId],
  );
  const [answeringQuestion, setAnsweringQuestion] = useState<string | null>(null);
  const online = useOnline();
  const preview = permission && permissionPreview(permission);
  useEffect(() => {
    setAskingApproval(false);
  }, [permission?.requestId]);
  const answerPermission = (allow: boolean, decision: "once" | "deny" | "alwaysProject" | "alwaysAny" | "never" | "allowTurn" | "allowChat") => {
    if (!permission) return;
    setAnsweringPermission(true);
    void useAgents.getState().respondPermission(permission.turnId, permission.requestId, allow, decision)
      .catch((caught: unknown) => useAgents.getState().showNotice(messageOf(caught)))
      .finally(() => setAnsweringPermission(false));
  };
  const retryRef = useRef(onRetry);
  const openDiffRef = useRef(onOpenDiff);
  useLayoutEffect(() => {
    retryRef.current = onRetry;
    openDiffRef.current = onOpenDiff;
  });
  const retry = useCallback<typeof onRetry>((...args) => retryRef.current(...args), []);
  const openDiff = useCallback((path: string) => openDiffRef.current(path), []);
  const conversation = (runSummary?: React.ReactElement) => (
    <>
      {session?.continuedContext ? (
        <details id={sid("agent-continued-context")} className="mx-3 mt-2 shrink-0 rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
          <summary id={sid("agent-continued-context-title")} className="cursor-pointer text-xs text-zinc-300">Previous conversation</summary>
          <pre id={sid("agent-continued-context-text")} className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-zinc-400">{session.continuedContext}</pre>
        </details>
      ) : null}
      {session?.error && !session.running ? (
        <div id={sid("agent-error")} className="mx-3 mt-2 flex items-start gap-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-xs text-red-200">
          <span id={sid("agent-error-text")} className="min-w-0 flex-1 whitespace-pre-wrap">
            {session.error}
          </span>
        </div>
      ) : null}
      {visible && session?.recordId && session.historyLoaded && !session.running && session.queue.length === 0 && (
        <SwarmRecoveryBanner key={session.recordId} id={sid("agent-swarm-recovery")} project={project} agent={agent} session={sessionName} recordId={session.recordId} />
      )}
      {session?.running?.workMode === "cheap" && <CheapRunCard project={project} id={sid("agent-cheap-live")} turn={session.running.turnId} live />}
      {transcriptSession?.running?.workMode==="swarm" && <SwarmRunCard project={project} id={sid("agent-swarm-live")} turn={transcriptSession.running.turnId} compact />}
      {sessionName.startsWith("orchestrator-") && !session?.items.length ? null : transcriptSession ? (
        <AgentTranscript
          key={sessionIdentity}
          scope={scope}
          session={transcriptSession}
          runSummary={runSummary}
          project={project}
          visible={visible}
          onRetry={retry}
          onOpenDiff={openDiff}
        />
      ) : (
        <div id={sid("agent-transcript-placeholder")} className="flex-1" />
      )}
      <AgentValidationBanner scope={scope} project={project} agent={agent} sessionName={sessionName} />
      {deferredSession && deferredSession.key === session?.key && (
        <LinkedChanges id={sid("linked-changes")} chat={scopeKey(project, agent, sessionName)} items={deferredSession.items} project={project} agent={agent} session={sessionName} />
      )}
      {changedCount > 0 && session ? (
        <div id={sid("agent-changes")} className="flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950/80">
          <div id={sid("agent-changes-bar")} className="flex items-center gap-1 px-2 py-1">
            <button
              id={sid("agent-changes-toggle")}
              type="button"
              aria-expanded={filesOpen}
              onClick={() => setFilesOpen((current) => !current)}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs text-zinc-200 hover:bg-zinc-800/80"
            >
              {filesOpen ? (
                <ChevronDown id={sid("agent-changes-chevron")} size={12} className="shrink-0 text-zinc-500" />
              ) : (
                <ChevronRight id={sid("agent-changes-chevron")} size={12} className="shrink-0 text-zinc-500" />
              )}
              <span id={sid("agent-changes-label")} className="min-w-0 truncate">
                {changedCount === 1 ? "1 file edited" : `${changedCount} files edited`}
              </span>
              {editedErrorCount > 0 ? (
                <span id={sid("agent-changes-errors")} className="rounded bg-red-500/15 px-1.5 py-0.2 text-[10px] text-red-300 tabular-nums">
                  {editedErrorCount} {editedErrorCount === 1 ? "error" : "errors"}
                </span>
              ) : null}
            </button>
            <button
              id={sid("agent-changes-verify")}
              type="button"
              onClick={() => void useWorkspace.getState().runChecks(project, session.key, { editedFiles: Object.keys(session.changed) })}
              title="Run deterministic validation checks on edited files"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-emerald-300 hover:bg-zinc-800"
            >
              <ShieldCheck size={11} />
              Verify
            </button>
            {filesOpen ? (
              <button
                id={sid("agent-changes-keep-all")}
                type="button"
                onClick={() => useAgents.getState().clearChanged({ agent: session.agent, session: session.name })}
                className="rounded px-1.5 py-0.5 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                Keep all
              </button>
            ) : null}
            <button
              id={sid("agent-changes-review")}
              type="button"
              onClick={() => {
                const latest = session.items.at(-1)?.turnId;
                const turn = useTurns.getState().turns.find(t => t.project === project && t.agent === agent && t.session === sessionName && t.revision === latest && t.files.length);
                useEditor.getState().openChanges(turn ? { mode: "turn", turn: turn.revision } : { mode: "git", repo: repos[0] });
              }}
              className="rounded px-1.5 py-0.5 text-xs text-sky-300 hover:bg-zinc-800"
            >
              Review
            </button>
            <button
              id={sid("agent-changes-dismiss")}
              type="button"
              aria-label="Dismiss"
              onClick={() => useAgents.getState().clearChanged({ agent: session.agent, session: session.name })}
              className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X id={sid("agent-changes-dismiss-icon")} size={12} />
            </button>
          </div>
          {filesOpen ? (
            <div id={sid("agent-changes-list")} className="flex max-h-72 flex-col gap-0.5 overflow-auto px-2 pb-2">
              {Object.entries(session.changed)
                .sort((left, right) => left[1] - right[1])
                .map(([path, changedAt], index) => (
                  <AgentFileChange
                    key={`${project}\0${session.key}\0${path}`}
                    id={sid(`agent-change-${index}-${changeId(path)}`)}
                    project={project}
                    repos={repos}
                    agent={session.agent}
                    session={session.name}
                    path={path}
                    changedAt={changedAt}
                    running={!!session.running}
                    diff={fileDiffs?.get(normalizePath(path))}
                  />
                ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {session && project && lastTurnId(session) && (
        <CodeModeCard
          key={lastTurnId(session)!}
          id={sid("agent-code-mode")}
          turnId={lastTurnId(session)!}
          project={project}
          items={session.items}
          writable={access.writable}
          running={!!session.running}
        />
      )}
      {access.writable && session?.allowAllApprovals ? (
        <div id={sid("agent-permission-allow-all-chat")} className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-100">
          <p id={sid("agent-permission-allow-all-chat-text")}>Approvals are allowed for this chat. Hard denials still apply.</p>
          <Button id={sid("agent-permission-allow-all-chat-restore")} size="xs" variant="ghost" onClick={() => useAgents.getState().setAllowAllApprovals(false, { agent, session: sessionName })}>Require approvals</Button>
        </div>
      ) : null}
      {access.writable && permission && preview ? (
        <div key={permission.requestId} id={sid("agent-permission-request")} role="group" aria-labelledby={sid("agent-permission-title")} className="mx-3 mb-2 max-h-[45%] shrink-0 overflow-auto rounded-lg border border-amber-500/40 bg-zinc-950/95 p-3 text-xs text-zinc-200 shadow-lg">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {preview.kind === "execute" ? (
                <SquareTerminal size={13} className="shrink-0 text-amber-300" />
              ) : preview.kind === "edit" ? (
                <FilePen size={13} className="shrink-0 text-amber-300" />
              ) : preview.kind === "read" ? (
                <Eye size={13} className="shrink-0 text-amber-300" />
              ) : (
                <ShieldAlert size={13} className="shrink-0 text-amber-300" />
              )}
              <p id={sid("agent-permission-title")} role="status" className="font-medium text-amber-200">{preview.question}</p>
            </div>
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              {preview.kindLabel}
            </span>
          </div>
          {preview.reason && preview.reason !== preview.detail && (
            <p id={sid("agent-permission-reason")} className="mt-1.5 break-words text-zinc-300">
              {permission.reason?.trim() ? <>Flagged by {preview.reason}</> : preview.reason}
            </p>
          )}
          <div className="relative mt-2">
            <pre id={sid("agent-permission-script")} className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-zinc-800 bg-zinc-900/90 p-2 pr-8 font-mono text-[11px]">{preview.detail || "The agent did not provide command details."}</pre>
            {preview.detail ? (
              <button
                type="button"
                title="Copy details"
                aria-label="Copy permission details"
                onClick={() => void navigator.clipboard.writeText(preview.detail || "")}
                className="absolute top-1.5 right-1.5 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <Copy size={11} />
              </button>
            ) : null}
          </div>
          {preview.cwd && (
            <p className="mt-1.5 break-all text-[11px] text-zinc-400">
              Working directory <code className="rounded bg-zinc-900 px-1 py-0.5 text-zinc-300">{preview.cwd}</code>
            </p>
          )}
          {preview.full && <details className="mt-2">
            <summary className="cursor-pointer text-zinc-400 hover:text-zinc-200">Full request</summary>
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-900/70 p-2 text-[10.5px]">{preview.full}</pre>
          </details>}
          <div id={sid("agent-permission-actions")} className="mt-2.5 flex flex-col gap-1.5">
            <div id={sid("agent-permission-primary-actions")} className="flex flex-wrap gap-2">
              <Button id={sid("agent-permission-approve")} size="xs" variant="primary" disabled={answeringPermission} onClick={() => answerPermission(true, "once")}>Allow Once</Button>
              <Button id={sid("agent-permission-deny")} size="xs" disabled={answeringPermission} onClick={() => answerPermission(false, "deny")}>Deny</Button>
              <Button id={sid("agent-permission-ask-ai")} size="xs" variant="outline" disabled={answeringPermission} onClick={() => setAskingApproval(true)}>
                <Sparkles id={sid("agent-permission-ask-ai-icon")} size={12} />
                Ask AI
              </Button>
            </div>
            {!managed && <><div id={sid("agent-permission-allow-all-actions")} className="flex flex-wrap items-center gap-1.5 border-t border-zinc-800/80 pt-1.5 text-[11px]">
              <Button id={sid("agent-permission-allow-turn")} size="xs" variant="ghost" disabled={answeringPermission} title="Allow this request and skip later approval asks for this turn. Hard denials still apply." onClick={() => answerPermission(true, "allowTurn")}>Allow All in this Turn</Button>
              <Button id={sid("agent-permission-allow-chat")} size="xs" variant="ghost" disabled={answeringPermission} title="Allow this request and skip later approval asks for this chat. Hard denials still apply." onClick={() => answerPermission(true, "allowChat")}>Allow All in this Chat</Button>
            </div>
            <div id={sid("agent-permission-remember-actions")} className="flex flex-wrap items-center gap-1.5 border-t border-zinc-800/80 pt-1.5 text-[11px]">
              <span id={sid("agent-permission-remember-label")} className="text-[10px] text-zinc-500">Remember:</span>
              <Button id={sid("agent-permission-always-project")} size="xs" variant="ghost" disabled={answeringPermission} onClick={() => answerPermission(true, "alwaysProject")}>Always (Project)</Button>
              <Button id={sid("agent-permission-always-any")} size="xs" variant="ghost" disabled={answeringPermission} onClick={() => answerPermission(true, "alwaysAny")}>Always (All)</Button>
              <Button id={sid("agent-permission-never")} size="xs" variant="ghost" disabled={answeringPermission} onClick={() => answerPermission(false, "never")}>Never Allow</Button>
            </div></>}
          </div>
        </div>
      ) : null}
      {permission && preview ? (
        <AgentApprovalAsk
          id={sid("agent-permission-ask")}
          open={askingApproval}
          project={project}
          request={permission}
          question={preview.question}
          onClose={() => setAskingApproval(false)}
        />
      ) : null}
      {access.writable && question ? (
        <AgentQuestionCard
          key={question.requestId}
          scope={scope}
          request={question}
          submitting={answeringQuestion === question.requestId}
          onSubmit={(answers, note) => {
            setAnsweringQuestion(question.requestId);
            void useAgents
              .getState()
              .respondQuestion(question.requestId, answers, false, note)
              .catch((caught: unknown) => useAgents.getState().showNotice(messageOf(caught)))
              .finally(() => setAnsweringQuestion(id => id === question.requestId ? null : id));
          }}
          onSkip={() => {
            setAnsweringQuestion(question.requestId);
            void useAgents
              .getState()
              .respondQuestion(question.requestId, [], true)
              .catch((caught: unknown) => useAgents.getState().showNotice(messageOf(caught)))
              .finally(() => setAnsweringQuestion(id => id === question.requestId ? null : id));
          }}
        />
      ) : null}
      {!online ? (
        <p id={sid("agent-offline-notice")} role="status" className="mx-3 mb-2 shrink-0 rounded-md border border-amber-900/80 bg-amber-950/50 px-2.5 py-1.5 text-xs text-amber-200">
          You're offline. Past chats stay readable here, and file editing still works. Cloud agents need an internet connection.
        </p>
      ) : null}
      <WriterNotice id={sid("agent-writer")} access={access} />
    </>
  );
  if (managed) return (
    <OrchestratorComposer key={JSON.stringify([project, agent, sessionName])} project={project} agent={agent} name={sessionName} group={groupId} sid={sid} Picker={HostProviderPicker}
      focusNonce={visible ? focusNonce : 0} disabled={!access.writable || !visible} empty={!session?.items.length} onDirty={setDraftDirty} conversation={conversation} />
  );
  return (
    <>
      {conversation()}
      <AgentComposer
        providerPicker={providerPicker}
        onDirty={setDraftDirty}
        actions={composer}
        scope={scope}
        project={project}
        sessionId={session?.key ?? null}
        visible={visible}
        disabled={!access.writable}
        focusNonce={focusNonce}
        onSummarize={session?.items.some(item => item.kind === "user" || item.kind === "message")
          ? () => useAgents.getState().send(
              "Summarize this conversation for a fresh agent session in at most 300 words. Include the user's goal, constraints, decisions, work completed, relevant file paths, verification results, open questions and remaining steps. Omit secrets and raw logs. Return only the summary. Do not use tools or continue the work.",
              { agent, session: sessionName, workMode: "ask", context: [], media: [], handoff: { group: groupId } },
            )
          : undefined}
      />
    </>
  );
});
