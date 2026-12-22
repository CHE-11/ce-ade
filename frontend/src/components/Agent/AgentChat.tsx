import { useWriter, WriterNotice } from "@/components/ConversationWriter";
import { captureEdit, editHasSelection, restoreEdit, type SavedEdit } from "@/lib/composer-edit";
import { projectKey } from "../../lib/paths";
import { openTaskConfiguration } from "../../lib/open-task-configuration";
import { watchTaskConfig } from "../../lib/runtime/task-config";
import { sessionSummary } from "../../lib/agent/session-summary";
import { useViewMetrics } from "../../lib/performance/resource-tracker";
import { Check, ChevronDown, ChevronRight, ClipboardPaste, Copy, Eraser, Eye, FileCode2, FilePen, Loader2, MessageSquarePlus, Pencil, RefreshCw, Scissors, ScrollText, ShieldAlert, ShieldCheck, Sparkles, Square, SquareTerminal, Trash2, Undo2, X } from "lucide-react";
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { BUILTIN_AGENTS, builtinAgentLabel, selectableAgents } from "../../lib/agent-models";
import { chatLabel } from "../../lib/agent-summary";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";
import { cn } from "../../lib/cn";
import { sessionKey, useSessionSlice, useAgents, type AgentPermissionRequest, type TranscriptItem } from "../../lib/stores/agents";
import { CodeModeCard } from "./CodeMode/CodeModeCard";
import { useEditor } from "../../lib/stores/editor";
import { openNewAgentChat } from "../../lib/reuse-editor-tab";
import { useLayout } from "../../lib/stores/layout";
import { useSettings } from "../../lib/stores/settings";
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
import { AgentComposer, type ComposerActions } from "./AgentComposer";
import { contextMentionToken } from "../../lib/agent-mentions";
import { attachmentAt, copyDraft, hasInput, readDraftClipboard, type ComposerTransfer } from "../../lib/composer-transfer";
import { AgentQuestionCard } from "./AgentQuestionCard";
import { CheapRunCard } from "./CheapRunCard";
import { SwarmRecoveryBanner } from "./SwarmRecoveryBanner";
import { SwarmRunCard } from "./SwarmRunCard";
import { AgentTranscript } from "./AgentTranscript";
import { AgentValidationBanner } from "./AgentValidationBanner";
import { AgentWorkspaceStrip, type WorkspaceDrawerTab } from "./AgentWorkspaceStrip";
import { transcriptSelection } from "../../lib/agent/selected-markdown";
import { permissionForSession } from "../../lib/agent-permissions";
import { questionForSession } from "../../lib/agent-questions";
import { AgentFileChange } from "./AgentFileChange";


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

function RuntimeNotice({ scope, onOpenSettings }: { scope: string; onOpenSettings: () => void }) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const runtime = useAgents((state) => state.runtime);
  const loading = useAgents((state) => state.runtimeLoading);
  if (runtime?.ready) return null;
  return (
    <div id={sid("agent-runtime-notice")} className="m-3 flex flex-col gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-zinc-300">
      <p id={sid("agent-runtime-title")} className="font-medium text-amber-200">
        {runtime ? "acpx is not ready" : "Checking for acpx…"}
      </p>
      {runtime ? (
        <>
          <p id={sid("agent-runtime-message")} className="whitespace-pre-wrap text-zinc-400">
            {runtime.message ?? "ce-ade runs agents through the acpx CLI."}
          </p>
          <p id={sid("agent-runtime-install")} className="text-zinc-400">
            Install Node.js 22.13 or later, then run{" "}
            <code id={sid("agent-runtime-command")} className="rounded bg-zinc-800 px-1 font-mono text-zinc-200">
              npm install -g acpx
            </code>
            . Agents such as Codex or Claude Code also need their own sign-in.
          </p>
        </>
      ) : null}
      <div id={sid("agent-runtime-actions")} className="flex gap-1.5">
        <Button id={sid("agent-runtime-retry")} size="xs" disabled={loading} onClick={() => void useAgents.getState().refreshRuntime().then(() => useAgents.getState().refreshSessions())}>
          {loading ? <Loader2 id={sid("agent-runtime-retry-spinner")} size={12} className="animate-spin" /> : <RefreshCw id={sid("agent-runtime-retry-icon")} size={12} />}
          Check again
        </Button>
        <Button id={sid("agent-runtime-settings")} size="xs" variant="ghost" onClick={onOpenSettings}>
          Agent settings
        </Button>
      </div>
    </div>
  );
}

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

function permissionPreview(request: AgentPermissionRequest) {
  const call = request.toolCall;
  const raw = call?.rawInput;
  const input = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const command = input.command ?? input.cmd ?? input.script ?? input.commandLine ?? input.command_line;
  const path = input.path ?? input.file_path ?? input.filePath ?? input.directory ?? input.folder;
  const cwd = input.cwd ?? input.workdir ?? input.workingDirectory ?? input.working_directory;
  const isTask = request.source === "task";
  const execute = isTask || command != null || call?.kind === "execute";
  const kind = execute ? "execute" : call?.kind === "edit" ? "edit" : call?.kind === "read" || call?.kind === "search" ? "read" : "other";
  const question = isTask ? "Run this command in the built-in terminal?"
    : execute ? "Can I run this command?"
    : kind === "edit" ? "Can I edit this file?"
    : kind === "read" ? "Can I read this location?"
    : "Allow this action?";
  const kindLabel = isTask ? "Terminal Task"
    : execute ? "Command Execution"
    : kind === "edit" ? "File Edit"
    : kind === "read" ? "Read Access"
    : "Tool Permission";
  const value = command ?? path ?? raw;
  const detail = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value, null, 2);
  const taskName = isTask && typeof input.taskName === "string" && input.taskName.trim() ? `Task: ${input.taskName.trim()}` : undefined;
  return {
    kind,
    kindLabel,
    question,
    detail: detail || request.prompt || call?.title,
    cwd: typeof cwd === "string" ? cwd : undefined,
    reason: taskName ?? (typeof input.justification === "string" ? input.justification : call?.title),
    full: raw != null && value !== raw ? JSON.stringify(raw, null, 2) : undefined,
  };
}

function useChatProviders() {
  const runtime = useAgents((state) => state.runtime);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const knownAgents = [...new Set([...(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS), ...customAgents.map((item) => item.name)])];
  const agents = selectableAgents(knownAgents, enabledAgents, agentOrder);
  const labelOf = (name: string) => customAgents.find((item) => item.name === name)?.label || builtinAgentLabel(name);
  return { agents, labelOf };
}
function useChatRename(project: string | null, agent: string, sessionName: string, scope: string) {
  const sessions = useAgents((state) => state.sessions);
  const activeAgent = useAgents((state) => state.active.agent);
  const savedId = useSessionSlice(sessionKey(agent, sessionName), session => session?.recordId);
  const listed = activeAgent === agent ? sessions.find((item) => item.name === sessionName) ?? null : null;
  const recordId = listed?.recordId ?? savedId;
  const [rename, setRename] = useState<string | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const skipRename = useRef(false);
  useEffect(() => setRename(null), [project, agent, sessionName]);
  useEffect(() => {
    if (rename == null) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [rename != null]);
  const startRename = () => {
    skipRename.current = false;
    setRename(listed?.title?.trim() || listed?.requestSummary?.trim() || sessionName);
  };

  const commitRename = () => {
    if (skipRename.current) {
      skipRename.current = false;
      return;
    }
    skipRename.current = true;
    const value = rename;
    setRename(null);
    if (value == null || !project || !recordId) return;
    const next = value.trim();
    if (next === (listed?.title?.trim() ?? "")) return;
    void useAgents.getState().renameChat(project, agent, sessionName, recordId, next).catch((caught: unknown) => {
      useAgents.getState().showNotice(messageOf(caught));
    });
  };
  const input = rename == null ? null : (
    <input
      id={scope + "-session-rename"}
      ref={renameRef}
      value={rename}
      aria-label="Chat name"
      spellCheck={false}
      onChange={(event) => setRename(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commitRename();
        } else if (event.key === "Escape") {
          event.preventDefault();
          skipRename.current = true;
          setRename(null);
        }
      }}
      onBlur={commitRename}
      className="h-6 min-w-0 max-w-48 rounded bg-zinc-800 px-1.5 text-xs text-zinc-100 outline-none focus:ring-1 focus:ring-sky-500"
    />
  );
  return { input, startRename, recordId, listed };
}

export function SidekickPanel({ project, scope }: { project: string | null; scope: string }) {
  const { agent, name } = useAgents(state => state.active);
  const current = useAgents(state => state.project);
  if (!project || !current || !sameProject(project, current)) {
    return <p id={scope + "-empty"} className="p-3 text-xs text-zinc-400">Open a project to manage chats and workspace checks.</p>;
  }
  return <SidekickSession key={JSON.stringify([project, agent, name])} project={project} scope={scope} agent={agent} sessionName={name} />;
}

function SidekickSession({ project, scope, agent, sessionName }: { project: string; scope: string; agent: string; sessionName: string }) {
  const sid = (id: string) => scope + "-" + id;
  const { input, startRename, recordId, listed } = useChatRename(project, agent, sessionName, scope);
  const sessions = useAgents(state => state.sessions);
  const header = useSessionSlice(sessionKey(agent, sessionName), useShallow(session => ({
    running: Boolean(session?.running), syncedTitle: session?.synced?.title,
  })));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const sessionMenuOpen = !!menu;
  const sessionMenuStamp = useAgents(state =>
    sessionMenuOpen ? sessionSummary(state.states).menu.get(agent) ?? "" : null,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<WorkspaceDrawerTab>("checks");
  const sessionNames = useMemo(() => !sessionMenuOpen ? [] : [
    ...new Set([
      "main",
      ...sessions.map(item => item.name),
      ...Object.values(useAgents.getState().states).filter((item) => item.agent === agent).map((item) => item.name),
    ]),
  ], [agent, sessions, sessionMenuOpen, sessionMenuStamp]);
  const runningNames = useMemo(
    () => !sessionMenuOpen ? new Set<string>() : new Set(Object.values(useAgents.getState().states).filter((item) => item.agent === agent && item.running).map((item) => item.name)),
    [agent, sessionMenuOpen, sessionMenuStamp],
  );
  const titleOf = (name: string) => {
    const session = sessions.find((item) => item.name === name);
    return session ? chatLabel(session) : undefined;
  };
  const title = header.syncedTitle || listed?.title || (sessionName.startsWith("synced-") ? listed?.requestSummary || "Synced chat" : sessionName);
  const pick = (name: string) => {
    setMenu(null);
    useEditor.getState().openAgent(agent, name);
    useAgents.getState().select(agent, name);
  };
  return (
    <section id={scope} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <h2 id={sid("title")} className="px-3 py-2 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Sidekick</h2>
      <div id={sid("session")} className="flex items-center gap-1 px-2 pb-2">
        {input ?? (
          <button
            id={sid("session-picker")}
            type="button"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            title={title}
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded px-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <span id={sid("session-picker-label")} className="flex-1 truncate text-left">
              {title}
            </span>
            <ChevronDown id={sid("session-picker-chevron")} size={12} className="shrink-0 text-zinc-500" />
          </button>
        )}
        <button id={sid("rename")} type="button" title={recordId ? "Rename chat" : "This chat is not saved yet"} aria-label="Rename chat"
          disabled={!recordId || !!input} onClick={startRename} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40">
          <Pencil id={sid("rename-icon")} size={14} />
        </button>
      </div>
      <AgentWorkspaceStrip
        scope={scope}
        project={project}
        agent={agent}
        sessionName={sessionName}
        open={drawerOpen}
        tab={drawerTab}
        onToggleOpen={(nextTab) => {
          if (nextTab) {
            setDrawerTab(nextTab);
            setDrawerOpen(true);
          } else {
            setDrawerOpen((v) => !v);
          }
        }}
        onTabChange={setDrawerTab}
      />
      {menu ? (
        <ContextMenu id={sid("session-picker-menu")} label="Sessions" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-64">
          {sessionNames.map((name) => {
            const title = titleOf(name);
            return (
              <ContextMenuItem
                id={domId(sid("session-picker-item"), name)}
                key={name}
                icon={name === sessionName ? <Check /> : runningNames.has(name) ? <Loader2 className="animate-spin" /> : <MessageSquarePlus className="opacity-40" />}
                label={title && title !== name ? title : name}
                onClick={() => pick(name)}
              />
            );
          })}
          <ContextMenuSeparator id={sid("session-picker-separator")} />
          <ContextMenuItem id={sid("session-picker-new")} icon={<MessageSquarePlus />} label="New chat" onClick={() => { setMenu(null); openNewAgentChat(agent); }} />
          <ContextMenuItem
            id={sid("session-picker-close")}
            icon={<Trash2 />}
            label={`Close "${sessionName}"`}
            danger
            disabled={!sessions.some((item) => item.name === sessionName) || header.running}
            onClick={() => {
              setMenu(null);
              void useAgents.getState().closeSession(agent, sessionName).then(() => {
                const ids = Object.values(useEditor.getState().tabs)
                  .filter((tab) => tab.kind === "agent" && tab.agent === agent && tab.session === sessionName)
                  .map((tab) => tab.id);
                if (ids.length > 0) useEditor.getState().closeTabs(ids);
              });
            }}
          />
        </ContextMenu>
      ) : null}
    </section>
  );
}


export const AgentChat = memo(function AgentChat({ project, repos, agent, sessionName, focusNonce, scope = "", groupId, visible = true, onOpenDiff, onOpenSettings }: Props) {
  useViewMetrics("agent", visible);
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const runtime = useAgents((state) => state.runtime);
  const sessions = useAgents((state) => state.sessions);
  const header = useSessionSlice(
    sessionKey(agent, sessionName),
    useShallow((session) => {
      return {
        running: Boolean(session?.running),
        itemCount: session?.items.length ?? 0,
        hasSession: Boolean(session),
        workMode: session?.workMode,
      };
    }),
  );
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { agents, labelOf } = useChatProviders();
  const composer = useRef<ComposerActions>(null);
  const savedEdit = useRef<SavedEdit | null>(null);
  const [chatMenu, setChatMenu] = useState<{
    x: number; y: number; field: boolean; selection: ReturnType<typeof transcriptSelection>; userId: string | null;
    messageText: string; draft: ComposerTransfer | null; attachment: ComposerTransfer | null;
  } | null>(null);
  useEffect(() => {
    savedEdit.current = null;
    setChatMenu(null);
    setMenu(null);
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
    const chip = element?.closest<HTMLElement>("[data-attachment-id], [data-attachment-media], [data-mention-token]");
    const draft = element?.closest("[data-composer-input]") ? composer.current?.draft() ?? null : null;
    let attachment: ComposerTransfer | null = null;
    if (chip) {
      const source = message && message.kind === "user" ? message :
        element?.closest("[data-agent-composer]") ? composer.current?.draft() : null;
      if (source) attachment = attachmentAt(source, chip.dataset, contextMentionToken);
    }
    setMenu(null);
    setChatMenu({ x: event.clientX, y: event.clientY, field: edit != null, selection, userId, messageText, draft, attachment });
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
        if (typeof result === "string") document.execCommand("insertText", false, result);
        else composer.current?.paste(result);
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

  const pick = (nextAgent: string) => {
    setMenu(null);
    if (nextAgent === agent) return;
    const id = openNewAgentChat(nextAgent, groupId);
    if (header.workMode === "simple") {
      const tab = id && useEditor.getState().tabs[id];
      if (tab && tab.kind === "agent" && tab.agent === nextAgent) {
        useAgents.getState().setWorkMode("simple", { agent: nextAgent, session: tab.session });
      }
    }
  };

  const createChat = () => openNewAgentChat(agent, groupId);

  return (
    <section
      id={sid("agent-panel")}
      data-text-find=""
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900"
      onContextMenu={openChatMenu}
      onPointerDownCapture={(event) => {
        // The transcript and panel background don't necessarily take DOM focus.
        if (event.button === 0) selectPanel();
      }}
      onFocusCapture={selectPanel}
    >
      {input}
      <div id={sid("agent-body")} className="mx-auto flex min-h-0 w-full max-w-full flex-1 flex-col" style={{ maxWidth: "min(100%, var(--chat-width))" }}>
        {!project ? (
          <p id={sid("agent-no-project")} className="m-auto px-6 text-center text-xs text-zinc-500">
            Open a project to talk to an agent. Sessions are kept per project folder.
          </p>
        ) : (
          <ChatBody
            providerPicker={
              <button id={sid("agent-picker")} type="button" aria-haspopup="menu" aria-expanded={!!menu}
                aria-label={"Provider: " + labelOf(agent)} title={"Provider: " + labelOf(agent)}
                onClick={event => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setChatMenu(null);
                  setMenu({ x: rect.left, y: rect.bottom + 4 });
                }}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400">
                {hasAgentBrand(agent) ? (
                  <AgentBrandIcon id={sid("agent-picker-brand")} agent={agent} className={cn(header.running && "agent-pulse")} />
                ) : (
                  <Sparkles id={sid("agent-picker-brand")} size={14} className={cn("shrink-0 text-violet-300", header.running && "agent-pulse")} />
                )}
              </button>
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
            runtimeReady={Boolean(runtime?.ready || (agent.startsWith("freehand-wsl-") && runtime?.builtinAgents.includes(agent)))}
            onOpenDiff={onOpenDiff}
            onOpenSettings={onOpenSettings}
            onRetry={(text, policyOverride, context, media) => useAgents.getState().send(text, { policyOverride, context, media, agent, session: sessionName })}
          />
        )}
      </div>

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
                title={loggedPrompt ? "Includes instructions sent to the agent. Long prompts may be truncated and image data omitted." : "This prompt is unavailable in the current Agent log."}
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
              void useAgents.getState().closeSession(agent, sessionName).then(() => {
                const ids = Object.values(useEditor.getState().tabs)
                  .filter((tab) => tab.kind === "agent" && tab.agent === agent && tab.session === sessionName)
                  .map((tab) => tab.id);
                if (ids.length > 0) useEditor.getState().closeTabs(ids);
              });
            }}
          />
        </ContextMenu>
      ) : null}
      {menu ? (
        <ContextMenu id={sid("agent-picker-menu")} label="Agents" x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {agents.length === 0 ? (
            <ContextMenuItem id={sid("agent-picker-empty")} icon={<Sparkles />} label="No agents enabled" disabled onClick={() => setMenu(null)} />
          ) : (
            agents.map((name) => (
              <ContextMenuItem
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
                trailing={hasAgentBrand(name) && name === agent ? <Check id={domId(sid("agent-picker-check"), name)} className="size-3.5 text-zinc-300" /> : null}
                label={labelOf(name)}
                onClick={() => pick(name)}
              />
            ))
          )}
          <ContextMenuSeparator id={sid("agent-picker-separator")} />
          <ContextMenuItem
            id={sid("agent-picker-default")}
            icon={<Check className={useSettings.getState().agents.defaultAgent === agent ? "text-sky-400" : "opacity-0"} />}
            label={`Use ${labelOf(agent)} by default`}
            onClick={() => {
              setMenu(null);
              void useSettings.getState().saveAgents({ ...useSettings.getState().agents, defaultAgent: agent });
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
        </ContextMenu>
      ) : null}
    </section>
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

function LinkedChanges({ id, chat, items }: { id: string; chat: string; items: TranscriptItem[] }) {
  const revision = useProjectScopeRevision();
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
      return files.size ? [{ root, files, diffs: latestFileDiffs(root.path, latest) }] : [];
    });
  }, [chat, items, revision]);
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
  runtimeReady,
  groupId,
  onOpenDiff,
  onOpenSettings,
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
  runtimeReady: boolean;
  groupId?: string;
  onOpenDiff: (path: string) => void;
  onOpenSettings: () => void;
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
  const sessionIdentity = session ? `${session.agent}:${session.name}` : "";
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesOpenFor, setFilesOpenFor] = useState(sessionIdentity);
  if (filesOpenFor !== sessionIdentity) {
    setFilesOpenFor(sessionIdentity);
    setFilesOpen(false);
  }
  const fileDiffs = useMemo(() => filesOpen && session ? latestFileDiffs(project, session.items) : null, [filesOpen, project, session?.items]);
  // Streamed output renders at low priority so keystrokes in the composer are never queued behind the transcript.
  const deferredSession = useDeferredValue(session);
  const transcriptSession = deferredSession?.key === session?.key ? deferredSession : session;
  const pendingPermissions = useAgents((state) => state.pendingPermissions);
  const [answeringPermission, setAnsweringPermission] = useState(false);
  const activeSession = useAgents((state) => state.active);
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
  const answerPermission = (allow: boolean, decision: "once" | "deny" | "alwaysProject" | "alwaysAny" | "never") => {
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
  return (
    <>
      {!agent.startsWith("freehand-wsl-") && <RuntimeNotice scope={scope} onOpenSettings={onOpenSettings} />}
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
      {transcriptSession ? (
        <AgentTranscript
          key={transcriptSession.key}
          scope={scope}
          session={transcriptSession}
          project={project}
          visible={visible}
          onRetry={retry}
          onOpenDiff={openDiff}
        />
      ) : (
        <div id={sid("agent-transcript-placeholder")} className="flex-1" />
      )}
      <AgentValidationBanner scope={scope} project={project} agent={agent} sessionName={sessionName} />
      {deferredSession && deferredSession.key === session?.key && <LinkedChanges id={sid("linked-changes")}
        chat={scopeKey(project, agent, sessionName)} items={deferredSession.items} />}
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
              onClick={() => useLayout.getState().showTool("scm")}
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
      {access.writable && session?.running && (
        <CodeModeCard key={session.running.turnId} turnId={session.running.turnId} project={project} />
      )}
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
          {preview.reason && preview.reason !== preview.detail && <p className="mt-1.5 break-words text-zinc-300">{preview.reason}</p>}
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
            <div className="flex flex-wrap gap-2">
              <Button id={sid("agent-permission-approve")} size="xs" variant="primary" disabled={answeringPermission} onClick={() => answerPermission(true, "once")}>Allow Once</Button>
              <Button id={sid("agent-permission-deny")} size="xs" disabled={answeringPermission} onClick={() => answerPermission(false, "deny")}>Deny</Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 border-t border-zinc-800/80 pt-1.5 text-[11px]">
              <span className="text-[10px] text-zinc-500">Remember:</span>
              <Button id={sid("agent-permission-always-project")} size="xs" variant="ghost" disabled={answeringPermission} onClick={() => answerPermission(true, "alwaysProject")}>Always (Project)</Button>
              <Button id={sid("agent-permission-always-any")} size="xs" variant="ghost" disabled={answeringPermission} onClick={() => answerPermission(true, "alwaysAny")}>Always (All)</Button>
              <Button id={sid("agent-permission-never")} size="xs" variant="ghost" disabled={answeringPermission} onClick={() => answerPermission(false, "never")}>Never Allow</Button>
            </div>
          </div>
        </div>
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
      {agent.startsWith("freehand-wsl-") && (
        <p id={sid("freehand-warning")} className="mx-3 mb-2 text-xs text-amber-300">
          FreeHand runs Bash without ACP approval. WSL can access mounted Windows files. Set model and provider in Agent settings.
        </p>
      )}
      <WriterNotice id={sid("agent-writer")} access={access} />
      <AgentComposer
        providerPicker={providerPicker}
        onDirty={setDraftDirty}
        actions={composer}
        scope={scope}
        project={project}
        sessionId={session?.key ?? null}
        visible={visible}
        disabled={!runtimeReady || !access.writable}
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
