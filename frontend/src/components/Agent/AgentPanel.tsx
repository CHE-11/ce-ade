import { Check, ChevronDown, Eraser, Loader2, MessageSquarePlus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { sessionKey, useActiveSession, useAgents } from "../../lib/stores/agents";
import { useLayout } from "../../lib/stores/layout";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";
import { Button } from "../Button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { AgentComposer } from "./AgentComposer";
import { AgentTranscript } from "./AgentTranscript";

type Props = {
  project: string | null;
  focusNonce: number;
  onOpenDiff: (path: string) => void;
  onOpenSettings: () => void;
};

function RuntimeNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
  const runtime = useAgents((state) => state.runtime);
  const loading = useAgents((state) => state.runtimeLoading);
  if (runtime?.ready) return null;
  return (
    <div id="agent-runtime-notice" className="m-3 flex flex-col gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-zinc-300">
      <p id="agent-runtime-title" className="font-medium text-amber-200">
        {runtime ? "acpx is not ready" : "Checking for acpx…"}
      </p>
      {runtime ? (
        <>
          <p id="agent-runtime-message" className="whitespace-pre-wrap text-zinc-400">
            {runtime.message ?? "ce-ade runs agents through the acpx CLI."}
          </p>
          <p id="agent-runtime-install" className="text-zinc-400">
            Install Node.js 20 or later, then run{" "}
            <code id="agent-runtime-command" className="rounded bg-zinc-800 px-1 font-mono text-zinc-200">
              npm install -g acpx
            </code>
            . Agents such as Codex or Claude Code also need their own sign-in.
          </p>
        </>
      ) : null}
      <div id="agent-runtime-actions" className="flex gap-1.5">
        <Button id="agent-runtime-retry" size="xs" disabled={loading} onClick={() => void useAgents.getState().refreshRuntime().then(() => useAgents.getState().refreshSessions())}>
          {loading ? <Loader2 id="agent-runtime-retry-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-runtime-retry-icon" size={12} />}
          Check again
        </Button>
        <Button id="agent-runtime-settings" size="xs" variant="ghost" onClick={onOpenSettings}>
          Agent settings
        </Button>
      </div>
    </div>
  );
}

export function AgentPanel({ project, focusNonce, onOpenDiff, onOpenSettings }: Props) {
  const runtime = useAgents((state) => state.runtime);
  const active = useAgents((state) => state.active);
  const sessions = useAgents((state) => state.sessions);
  const states = useAgents((state) => state.states);
  const logs = useAgents((state) => state.logs);
  const changedCount = useAgents((state) => Object.keys(state.changed).length);
  const session = useActiveSession();
  const customAgents = useSettings((state) => state.agents.customAgents);
  const [menu, setMenu] = useState<{ kind: "agent" | "session"; x: number; y: number } | null>(null);

  const agents = [...new Set([...(runtime?.builtinAgents ?? ["codex", "claude", "gemini"]), ...customAgents.map((agent) => agent.name)])];
  const labelOf = (name: string) => customAgents.find((agent) => agent.name === name)?.label || name;
  const sessionNames = [...new Set(["main", ...sessions.map((item) => item.name), ...Object.values(states).filter((item) => item.agent === active.agent).map((item) => item.name)])];
  const runningNames = new Set(Object.values(states).filter((item) => item.agent === active.agent && item.running).map((item) => item.name));

  const openMenu = (kind: "agent" | "session", element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setMenu({ kind, x: rect.left, y: rect.bottom + 4 });
  };

  return (
    <aside id="agent-panel" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <header id="agent-header" className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 px-2">
        <Sparkles id="agent-header-icon" size={14} className={cn("shrink-0 text-violet-300", session?.running && "agent-pulse")} />
        <button
          id="agent-picker"
          type="button"
          aria-haspopup="menu"
          onClick={(event) => openMenu("agent", event.currentTarget)}
          className="flex h-6 min-w-0 items-center gap-1 rounded px-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
        >
          <span id="agent-picker-label" className="truncate">
            {labelOf(active.agent)}
          </span>
          <ChevronDown id="agent-picker-chevron" size={12} className="shrink-0 text-zinc-500" />
        </button>
        <span id="agent-header-sep" className="text-zinc-700">
          /
        </span>
        <button
          id="session-picker"
          type="button"
          aria-haspopup="menu"
          onClick={(event) => openMenu("session", event.currentTarget)}
          className="flex h-6 min-w-0 items-center gap-1 rounded px-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <span id="session-picker-label" className="truncate">
            {active.name}
          </span>
          <ChevronDown id="session-picker-chevron" size={12} className="shrink-0 text-zinc-500" />
        </button>
        <div id="agent-header-spacer" className="flex-1" />
        <HeaderButton id="agent-new-chat" label="New chat" disabled={!project} onClick={() => void useAgents.getState().createSession(active.agent)}>
          <MessageSquarePlus size={14} />
        </HeaderButton>
        <HeaderButton id="agent-clear" label="Clear the transcript (the agent keeps its memory)" disabled={!session || session.items.length === 0} onClick={() => useAgents.getState().clearTranscript()}>
          <Eraser size={13} />
        </HeaderButton>
        <HeaderButton id="agent-close" label="Hide agent panel" onClick={() => useLayout.getState().toggleAgent()}>
          <X size={14} />
        </HeaderButton>
      </header>

      {!project ? (
        <p id="agent-no-project" className="m-auto px-6 text-center text-xs text-zinc-500">
          Open a project to talk to an agent. Sessions are kept per project folder.
        </p>
      ) : (
        <>
          <RuntimeNotice onOpenSettings={onOpenSettings} />
          {session?.error && !session.running ? (
            <div id="agent-error" className="mx-3 mt-2 flex items-start gap-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-xs text-red-200">
              <span id="agent-error-text" className="min-w-0 flex-1 whitespace-pre-wrap">
                {session.error}
              </span>
            </div>
          ) : null}
          {session ? <AgentTranscript session={session} project={project} logs={logs} onRetry={(text, policyOverride, context) => useAgents.getState().send(text, { policyOverride, context })} onOpenDiff={onOpenDiff} /> : <div id="agent-transcript-placeholder" className="flex-1" />}
          {changedCount > 0 ? (
            <div id="agent-changes" className="flex shrink-0 items-center gap-2 border-t border-zinc-800 bg-violet-500/5 px-3 py-1.5 text-xs text-zinc-300">
              <Sparkles id="agent-changes-icon" size={12} className="shrink-0 text-violet-300" />
              <span id="agent-changes-label" className="min-w-0 flex-1 truncate">
                {changedCount === 1 ? "1 file changed by the agent" : `${changedCount} files changed by the agent`}
              </span>
              <button id="agent-changes-review" type="button" onClick={() => useLayout.getState().showSideView("scm")} className="rounded px-1.5 py-0.5 text-sky-300 hover:bg-zinc-800">
                Review changes
              </button>
              <button id="agent-changes-dismiss" type="button" aria-label="Dismiss" onClick={() => useAgents.getState().clearChanged()} className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
                <X id="agent-changes-dismiss-icon" size={12} />
              </button>
            </div>
          ) : null}
          <AgentComposer project={project} session={session} disabled={!runtime?.ready} focusNonce={focusNonce} />
        </>
      )}

      {menu?.kind === "agent" ? (
        <ContextMenu id="agent-picker-menu" label="Agents" x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {agents.map((name) => (
            <ContextMenuItem
              id={domId("agent-picker-item", name)}
              key={name}
              icon={name === active.agent ? <Check /> : <Sparkles />}
              label={labelOf(name)}
              onClick={() => {
                setMenu(null);
                useAgents.getState().select(name, "main");
              }}
            />
          ))}
          <ContextMenuSeparator id="agent-picker-separator" />
          <ContextMenuItem
            id="agent-picker-default"
            icon={<Check className={useSettings.getState().agents.defaultAgent === active.agent ? "text-sky-400" : "opacity-0"} />}
            label={`Use ${labelOf(active.agent)} by default`}
            onClick={() => {
              setMenu(null);
              void useSettings.getState().saveAgents({ ...useSettings.getState().agents, defaultAgent: active.agent });
            }}
          />
          <ContextMenuItem
            id="agent-picker-settings"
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
        <ContextMenu id="session-picker-menu" label="Sessions" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-64">
          {sessionNames.map((name) => {
            const record = sessions.find((item) => item.name === name);
            return (
              <ContextMenuItem
                id={domId("session-picker-item", name)}
                key={name}
                icon={name === active.name ? <Check /> : runningNames.has(name) ? <Loader2 className="animate-spin" /> : <MessageSquarePlus className="opacity-40" />}
                label={record?.title ? `${name} · ${record.title}` : name}
                onClick={() => {
                  setMenu(null);
                  useAgents.getState().select(active.agent, name);
                }}
              />
            );
          })}
          <ContextMenuSeparator id="session-picker-separator" />
          <ContextMenuItem
            id="session-picker-new"
            icon={<MessageSquarePlus />}
            label="New chat"
            onClick={() => {
              setMenu(null);
              void useAgents.getState().createSession(active.agent);
            }}
          />
          <ContextMenuItem
            id="session-picker-close"
            icon={<Trash2 />}
            label={`Close "${active.name}"`}
            danger
            disabled={!sessions.some((item) => item.name === active.name) || Boolean(states[sessionKey(active.agent, active.name)]?.running)}
            onClick={() => {
              setMenu(null);
              void useAgents.getState().closeSession(active.agent, active.name);
            }}
          />
        </ContextMenu>
      ) : null}
    </aside>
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
