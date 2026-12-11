import { Check, ChevronDown, ChevronRight, Eraser, Loader2, MessageSquarePlus, RefreshCw, ScrollText, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BUILTIN_AGENTS, selectableAgents } from "../../lib/agent-models";
import { chatLabel } from "../../lib/agent-summary";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";
import { cn } from "../../lib/cn";
import { sessionKey, useAgents, type SessionState, type TranscriptItem } from "../../lib/stores/agents";
import { agentTabFor, useEditor } from "../../lib/stores/editor";
import { useLayout } from "../../lib/stores/layout";
import { useSettings } from "../../lib/stores/settings";
import { relativeTo } from "../../lib/paths";
import { domId, messageOf, normalizePath } from "../../lib/tree";
import { statPath, writeTextFile } from "../../lib/workbench-client";
import { Button } from "../Button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { AgentComposer } from "./AgentComposer";
import { AgentTranscript } from "./AgentTranscript";
import { FileChangeCard } from "./FileChangeCard";

type Props = {
  project: string | null;
  agent: string;
  sessionName: string;
  focusNonce: number;
  /** Id prefix so two agent tabs can be open together. */
  scope?: string;
  groupId?: string;
  tabId?: string;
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

const RULES_TEMPLATE = `# Rules

The agent follows these rules on every turn in this project.

- 
`;

async function openRules(project: string | null) {
  if (!project) return;
  const path = ".ce-ade/rules.md";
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

export function AgentChat({ project, agent, sessionName, focusNonce, scope = "", groupId, tabId, onOpenDiff, onOpenSettings }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const runtime = useAgents((state) => state.runtime);
  const sessions = useAgents((state) => state.sessions);
  const states = useAgents((state) => state.states);
  const logs = useAgents((state) => state.logs);
  const session = useAgents((state) => state.states[sessionKey(agent, sessionName)] ?? null);
  const changedCount = Object.keys(session?.changed ?? {}).length;
  const activeAgent = useAgents((state) => state.active.agent);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const [menu, setMenu] = useState<{ kind: "agent" | "session"; x: number; y: number } | null>(null);
  const target = { agent, session: sessionName };

  useEffect(() => {
    useAgents.getState().prepareSession(agent, sessionName);
  }, [agent, sessionName]);

  const knownAgents = [...new Set([...(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS), ...customAgents.map((item) => item.name)])];
  const agents = selectableAgents(knownAgents, enabledAgents, agentOrder);
  const labelOf = (name: string) => customAgents.find((item) => item.name === name)?.label || name;
  const sessionNames = [
    ...new Set([
      "main",
      ...(activeAgent === agent ? sessions.map((item) => item.name) : []),
      ...Object.values(states).filter((item) => item.agent === agent).map((item) => item.name),
    ]),
  ];
  const runningNames = new Set(Object.values(states).filter((item) => item.agent === agent && item.running).map((item) => item.name));
  const titleOf = (name: string) => {
    if (activeAgent !== agent) return undefined;
    const session = sessions.find((item) => item.name === name);
    return session ? chatLabel(session) : undefined;
  };

  const openMenu = (kind: "agent" | "session", element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setMenu({ kind, x: rect.left, y: rect.bottom + 4 });
  };

  const pick = (nextAgent: string, nextSession: string) => {
    setMenu(null);
    const existing = agentTabFor(useEditor.getState().tabs, nextAgent, nextSession);
    if (tabId) {
      if (existing && existing.id !== tabId) {
        const dest = useEditor.getState().groups.find((group) => group.tabs.includes(existing.id));
        useEditor.getState().activate(existing.id, dest?.id);
      } else if (!existing) {
        useEditor.getState().retargetAgent(tabId, nextAgent, nextSession);
      }
    }
    useAgents.getState().select(nextAgent, nextSession);
  };

  const createChat = () => {
    const name = useAgents.getState().createSession(agent);
    if (name) useEditor.getState().openAgent(agent, name, groupId ? { group: groupId } : undefined);
  };

  return (
    <section id={sid("agent-panel")} data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900">
      <header id={sid("agent-header")} className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 px-2">
        {hasAgentBrand(agent) ? (
          <AgentBrandIcon id={sid("agent-header-icon")} agent={agent} className={cn(session?.running && "agent-pulse")} />
        ) : (
          <Sparkles id={sid("agent-header-icon")} size={14} className={cn("shrink-0 text-violet-300", session?.running && "agent-pulse")} />
        )}
        <button
          id={sid("agent-picker")}
          type="button"
          aria-haspopup="menu"
          onClick={(event) => openMenu("agent", event.currentTarget)}
          className="flex h-6 min-w-0 items-center gap-1 rounded px-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
        >
          <span id={sid("agent-picker-label")} className="truncate">
            {labelOf(agent)}
          </span>
          <ChevronDown id={sid("agent-picker-chevron")} size={12} className="shrink-0 text-zinc-500" />
        </button>
        <span id={sid("agent-header-sep")} className="text-zinc-700">
          /
        </span>
        <button
          id={sid("session-picker")}
          type="button"
          aria-haspopup="menu"
          onClick={(event) => openMenu("session", event.currentTarget)}
          className="flex h-6 min-w-0 items-center gap-1 rounded px-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <span id={sid("session-picker-label")} className="truncate">
            {sessionName}
          </span>
          <ChevronDown id={sid("session-picker-chevron")} size={12} className="shrink-0 text-zinc-500" />
        </button>
        <div id={sid("agent-header-spacer")} className="flex-1" />
        <HeaderButton
          id={sid("agent-rules")}
          label="Edit .ce-ade/rules.md. Markdown files in .ce-ade/rules/ are included too."
          disabled={!project}
          onClick={() => void openRules(project)}
        >
          <ScrollText size={14} />
        </HeaderButton>
        <HeaderButton id={sid("agent-new-chat")} label="New chat" disabled={!project} onClick={createChat}>
          <MessageSquarePlus size={14} />
        </HeaderButton>
        <HeaderButton
          id={sid("agent-clear")}
          label="Clear the transcript (the agent keeps its memory)"
          disabled={!session || session.items.length === 0}
          onClick={() => useAgents.getState().clearTranscript(target)}
        >
          <Eraser size={13} />
        </HeaderButton>
      </header>

      <div id={sid("agent-body")} className="mx-auto flex min-h-0 w-full max-w-full flex-1 flex-col" style={{ maxWidth: "min(100%, var(--chat-width))" }}>
        {!project ? (
          <p id={sid("agent-no-project")} className="m-auto px-6 text-center text-xs text-zinc-500">
            Open a project to talk to an agent. Sessions are kept per project folder.
          </p>
        ) : (
          <ChatBody
            scope={scope}
            project={project}
            session={session}
            logs={logs}
            changedCount={changedCount}
            focusNonce={focusNonce}
            runtimeReady={Boolean(runtime?.ready)}
            onOpenDiff={onOpenDiff}
            onOpenSettings={onOpenSettings}
            onRetry={(text, policyOverride, context, media) => useAgents.getState().send(text, { policyOverride, context, media, agent, session: sessionName })}
          />
        )}
      </div>

      {menu?.kind === "agent" ? (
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
                onClick={() => pick(name, "main")}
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
      {menu?.kind === "session" ? (
        <ContextMenu id={sid("session-picker-menu")} label="Sessions" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-64">
          {sessionNames.map((name) => {
            const title = titleOf(name);
            return (
              <ContextMenuItem
                id={domId(sid("session-picker-item"), name)}
                key={name}
                icon={name === sessionName ? <Check /> : runningNames.has(name) ? <Loader2 className="animate-spin" /> : <MessageSquarePlus className="opacity-40" />}
                label={title && title !== name ? title : name}
                onClick={() => pick(agent, name)}
              />
            );
          })}
          <ContextMenuSeparator id={sid("session-picker-separator")} />
          <ContextMenuItem id={sid("session-picker-new")} icon={<MessageSquarePlus />} label="New chat" onClick={() => { setMenu(null); createChat(); }} />
          <ContextMenuItem
            id={sid("session-picker-close")}
            icon={<Trash2 />}
            label={`Close "${sessionName}"`}
            danger
            disabled={!sessions.some((item) => item.name === sessionName) || Boolean(states[sessionKey(agent, sessionName)]?.running)}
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

function latestFileDiffs(project: string, items: TranscriptItem[]) {
  const found = new Map<string, { oldText: string | null; newText: string | null }>();
  for (const item of items) {
    if (item.kind !== "tool") continue;
    for (const content of item.content) {
      if (content.type !== "diff" || !content.path) continue;
      const relative = relativeTo(project, content.path) ?? content.path.replaceAll("\\", "/");
      found.set(normalizePath(relative), { oldText: content.oldText ?? null, newText: content.newText ?? null });
    }
  }
  return found;
}

function changeId(path: string) {
  return path.replace(/[^\w-]+/g, "_");
}

function ChatBody({
  scope,
  project,
  session,
  logs,
  changedCount,
  focusNonce,
  runtimeReady,
  onOpenDiff,
  onOpenSettings,
  onRetry,
}: {
  scope: string;
  project: string;
  session: SessionState | null;
  logs: ReturnType<typeof useAgents.getState>["logs"];
  changedCount: number;
  focusNonce: number;
  runtimeReady: boolean;
  onOpenDiff: (path: string) => void;
  onOpenSettings: () => void;
  onRetry: (text: string, policyOverride: string | null, context: Extract<TranscriptItem, { kind: "user" }>["context"], media: Extract<TranscriptItem, { kind: "user" }>["media"]) => void;
}) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const sessionIdentity = session ? `${session.agent}:${session.name}` : "";
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesOpenFor, setFilesOpenFor] = useState(sessionIdentity);
  if (filesOpenFor !== sessionIdentity) {
    setFilesOpenFor(sessionIdentity);
    setFilesOpen(false);
  }
  const fileDiffs = useMemo(() => (project && session ? latestFileDiffs(project, session.items) : new Map()), [project, session]);
  // Streamed output renders at low priority so keystrokes in the composer are never queued behind the transcript.
  const deferredSession = useDeferredValue(session);
  const transcriptSession = deferredSession?.key === session?.key ? deferredSession : session;
  const transcriptLogs = useDeferredValue(logs);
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
      <RuntimeNotice scope={scope} onOpenSettings={onOpenSettings} />
      {session?.error && !session.running ? (
        <div id={sid("agent-error")} className="mx-3 mt-2 flex items-start gap-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-xs text-red-200">
          <span id={sid("agent-error-text")} className="min-w-0 flex-1 whitespace-pre-wrap">
            {session.error}
          </span>
        </div>
      ) : null}
      {transcriptSession ? (
        <AgentTranscript scope={scope} session={transcriptSession} project={project} logs={transcriptLogs} onRetry={retry} onOpenDiff={openDiff} />
      ) : (
        <div id={sid("agent-transcript-placeholder")} className="flex-1" />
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
                {changedCount === 1 ? "1 File" : `${changedCount} Files`}
              </span>
            </button>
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
            <div id={sid("agent-changes-list")} className="flex max-h-72 flex-col gap-1 overflow-auto px-2 pb-2">
              {Object.entries(session.changed)
                .sort((left, right) => left[1] - right[1])
                .map(([path], index) => {
                  const pair = fileDiffs.get(normalizePath(path));
                  const missing = !pair || (pair.oldText == null && pair.newText == null);
                  return (
                    <FileChangeCard
                      key={path}
                      id={sid(`agent-change-${index}-${changeId(path)}`)}
                      path={path}
                      oldText={pair?.oldText}
                      newText={pair?.newText}
                      missing={missing}
                    />
                  );
                })}
            </div>
          ) : null}
        </div>
      ) : null}
      <AgentComposer scope={scope} project={project} session={session} disabled={!runtimeReady} focusNonce={focusNonce} />
    </>
  );
}

function HeaderButton({ id, label, disabled, onClick, children }: { id: string; label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}
