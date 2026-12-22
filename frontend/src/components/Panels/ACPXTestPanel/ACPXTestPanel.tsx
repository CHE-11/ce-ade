import { listen } from "@tauri-apps/api/event";
import { Eraser, Loader2, Play, RefreshCw, RotateCcw, Sparkles, Square, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentSession } from "../../../../../types/agents";
import type { TerminalChunk } from "../../../../../types/workbench";
import { agentSessions } from "../../../lib/agent-client";
import { BUILTIN_AGENTS, builtinAgentLabel, orderAgents, selectableAgents } from "../../../lib/agent-models";
import {
  ACPX_EXIT_GUIDE,
  ACPX_PRESETS,
  ACPX_TEST_SESSION,
  acpxInvocation,
  acpxTokenProblem,
  assumedShell,
  decodeTerminalChunk,
  diagnoseAcpxOutput,
  explainAcpxExit,
  stripTerminalText,
  wrapAcpxCommand,
  type AcpxDiagnosis,
  type AcpxPreset,
} from "../../../lib/acpx-test";
import { cn } from "../../../lib/cn";
import { observeResize } from "../../../lib/observe-resize";
import { useAgents } from "../../../lib/stores/agents";
import { closeAgentEditorTabs } from "../../../lib/stores/editor";
import { useSettings } from "../../../lib/stores/settings";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { domId, messageOf } from "../../../lib/tree";
import { writeTerminal } from "../../../lib/workbench-client";
import { Splitter } from "../../Splitter";
import { TerminalPanelView } from "../TerminalPanel/TerminalPanelView";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";

type Props = {
  project: string | null;
  /** False while the panel is mounted but hidden, so the terminal keeps its session. */
  visible: boolean;
  /** Keeps ids unique when the side bar and an editor tab both show the panel. */
  instance?: string;
};

const fieldClass = "w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-600";
const COMMANDS_MIN = 160;
const TERMINAL_MIN = 120;
const DEFAULT_COMMANDS = 256;
const WIDE_AT = 640;
const WIDTH_KEY = "ce-ade.acpx-test-commands-width";
const HEIGHT_KEY = "ce-ade.acpx-test-commands-height";

type AcpxTab = "commands" | "sessions";

const ACPX_TABS: { id: AcpxTab; label: string }[] = [
  { id: "commands", label: "Commands" },
  { id: "sessions", label: "Sessions" },
];

type ProviderSessions = {
  name: string;
  sessions: AgentSession[];
  error: string | null;
};

function readPaneSize(key: string) {
  try {
    const value = Number(localStorage.getItem(key));
    if (Number.isFinite(value) && value >= COMMANDS_MIN) return Math.round(value);
  } catch {
    // Ignore private-mode storage failures. The drag still applies for this session.
  }
  return DEFAULT_COMMANDS;
}

function storePaneSize(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Ignore quota and private-mode failures.
  }
}

export function ACPXTestPanel({ project, visible, instance = "side" }: Props) {
  const root = domId("acpx-test", instance);
  const runtime = useAgents((state) => state.runtime);
  const runtimeLoading = useAgents((state) => state.runtimeLoading);
  const activeAgent = useAgents((state) => state.active.agent);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const [tab, setTab] = useState<AcpxTab>("commands");
  const [agent, setAgent] = useState(activeAgent || "codex");
  const [session, setSession] = useState(ACPX_TEST_SESSION);
  const [command, setCommand] = useState("");
  const [shell, setShell] = useState("");
  const [generation, setGeneration] = useState(0);
  const [focusNonce, setFocusNonce] = useState(0);
  const [clearNonce, setClearNonce] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [diagnosis, setDiagnosis] = useState<AcpxDiagnosis | null>(null);
  const [selected, setSelected] = useState<string>("version");
  const [wide, setWide] = useState(false);
  const [span, setSpan] = useState(0);
  const [commandsWidth, setCommandsWidth] = useState(() => readPaneSize(WIDTH_KEY));
  const [commandsHeight, setCommandsHeight] = useState(() => readPaneSize(HEIGHT_KEY));
  const bodyRef = useRef<HTMLDivElement>(null);
  const ptyRef = useRef(0);
  const shellRef = useRef("");
  const bufferRef = useRef("");
  const markRef = useRef(0);
  const pendingRef = useRef<string | null>(null);
  const dismissedRef = useRef(false);
  const waitingRef = useRef(false);
  waitingRef.current = waiting;
  shellRef.current = shell;

  const terminalKey = domId("acpx-term", `${instance}:${project ?? ""}:${generation}`);
  const shellName = shell || assumedShell();
  const agentProblem = acpxTokenProblem(agent, "Agent name");
  const sessionProblem = acpxTokenProblem(session, "Session name");

  const knownAgents = useMemo(() => {
    const names = runtime?.builtinAgents?.length ? runtime.builtinAgents : [...BUILTIN_AGENTS];
    const custom = customAgents.map((item) => item.name.trim()).filter(Boolean);
    return [...names, ...custom];
  }, [customAgents, runtime?.builtinAgents]);

  const agents = useMemo(() => orderAgents([...knownAgents, agent], agentOrder), [agent, agentOrder, knownAgents]);

  const providers = useMemo(() => selectableAgents(knownAgents, enabledAgents, agentOrder), [agentOrder, enabledAgents, knownAgents]);

  const providerLabel = (name: string) => customAgents.find((item) => item.name === name)?.label || builtinAgentLabel(name);

  useEffect(() => {
    if (!useAgents.getState().runtime && !useAgents.getState().runtimeLoading) void useAgents.getState().refreshRuntime();
  }, []);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      const rect = body.getBoundingClientRect();
      if (rect.width < 1 && rect.height < 1) return;
      const nextWide = rect.width >= WIDE_AT;
      setWide(nextWide);
      setSpan(Math.max(0, Math.floor(nextWide ? rect.width : rect.height)));
    };
    const stopResize = observeResize(body, measure);
    measure();
    return stopResize;
  }, []);

  useEffect(() => {
    bufferRef.current = "";
    markRef.current = 0;
    ptyRef.current = 0;
    pendingRef.current = null;
    dismissedRef.current = false;
    setWaiting(false);
  }, [terminalKey]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void listen<TerminalChunk>("terminal-data", (event) => {
      if (event.payload.id !== ptyRef.current) return;
      bufferRef.current += stripTerminalText(decodeTerminalChunk(event.payload.data));
      if (bufferRef.current.length > 24000) {
        const extra = bufferRef.current.length - 16000;
        bufferRef.current = bufferRef.current.slice(extra);
        markRef.current = Math.max(0, markRef.current - extra);
      }
      if (dismissedRef.current) return;
      const next = diagnoseAcpxOutput(bufferRef.current.slice(markRef.current));
      if (!next) return;
      setDiagnosis(next);
      setWaiting(false);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [terminalKey]);

  const send = (line: string) => {
    const trimmed = line.replaceAll("\r", "").trim();
    if (!trimmed) return;
    setCommand(trimmed);
    if (!project) return;
    if (ptyRef.current <= 0) {
      pendingRef.current = trimmed;
      dismissedRef.current = false;
      setWaiting(true);
      setDiagnosis({
        tone: "info",
        code: null,
        title: "Waiting for the shell",
        detail: trimmed,
        hint: "The command runs when the terminal finishes starting.",
      });
      return;
    }
    writeLine(trimmed);
  };

  const writeLine = (line: string) => {
    const wrapped = wrapAcpxCommand(shellRef.current || assumedShell(), line);
    markRef.current = bufferRef.current.length;
    dismissedRef.current = false;
    setWaiting(true);
    setDiagnosis(null);
    void writeTerminal(ptyRef.current, `${wrapped}\r`)
      .then(() => setFocusNonce((nonce) => nonce + 1))
      .catch((caught: unknown) => {
        setWaiting(false);
        setDiagnosis({
          tone: "error",
          code: null,
          title: "Could not send the command",
          detail: messageOf(caught),
          hint: "Restart the shell and try again.",
        });
      });
  };

  const fill = (preset: AcpxPreset) => {
    setSelected(preset.id);
    const line = preset.build({
      shell: shellName,
      cwd: project ?? "",
      agent: agent.trim(),
      session: session.trim(),
      program: acpxInvocation(runtime, shellName),
    });
    setCommand(line);
  };

  const presetProblem = (preset: AcpxPreset) => {
    if (preset.needsProject && !project) return "Open a project first.";
    if (preset.needsAgent && agentProblem) return agentProblem;
    if (preset.needsAgent && sessionProblem) return sessionProblem;
    return null;
  };

  const runPreset = (preset: AcpxPreset) => {
    if (presetProblem(preset)) return;
    setSelected(preset.id);
    const line = preset.build({
      shell: shellName,
      cwd: project ?? "",
      agent: agent.trim(),
      session: session.trim(),
      program: acpxInvocation(runtime, shellName),
    });
    send(line);
  };

  let group = "";
  const storedCommands = wide ? commandsWidth : commandsHeight;
  const commandsMax = span > 0 ? Math.max(COMMANDS_MIN, span - TERMINAL_MIN) : 2000;
  const commandsSize = Math.min(storedCommands, commandsMax);

  return (
    <div id={root} data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <header id={`${root}-header`} className="flex h-8 shrink-0 items-center gap-2 border-b border-zinc-800/80 px-3">
        <SquareTerminal id={`${root}-header-icon`} size={14} className="text-zinc-400" />
        <h2 id={`${root}-title`} className="text-xs font-medium text-zinc-200">
          ACPX Test
        </h2>
        <RuntimeBadge root={root} ready={runtime?.ready ?? false} loading={runtimeLoading && !runtime} viaNpx={runtime?.viaNpx ?? false} version={runtime?.acpxVersion ?? null} message={runtime?.message ?? null} />
        <div id={`${root}-header-spacer`} className="flex-1" />
        <IconButton id={`${root}-refresh`} label="Check acpx again" onClick={() => void useAgents.getState().refreshRuntime()}>
          <RefreshCw id={`${root}-refresh-icon`} size={13} className={runtimeLoading ? "animate-spin" : undefined} />
        </IconButton>
      </header>
      <div id={`${root}-tabs`} className="flex h-7 shrink-0 items-center border-b border-zinc-800/80 px-2" role="tablist" aria-label="ACPX Test">
        {ACPX_TABS.map((item) => (
          <button
            id={`${root}-tab-${item.id}`}
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              "flex h-full items-center border-b-2 px-2 text-[11px] font-medium tracking-wide uppercase",
              tab === item.id ? "border-sky-400 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div id={`${root}-body`} ref={bodyRef} className={cn("min-h-0 flex-1", tab === "commands" ? "flex" : "hidden", wide ? "flex-row" : "flex-col")}>
        <div
          id={`${root}-commands`}
          style={wide ? { width: commandsSize } : { height: commandsSize }}
          className={cn("flex min-h-0 min-w-0 shrink-0 flex-col gap-2 overflow-auto p-2", wide ? "border-r border-zinc-800/80" : "border-b border-zinc-800/80")}
        >
          <p id={`${root}-intro`} className="px-1 text-[11px] leading-4 text-zinc-500">
            Run acpx in this project and read the exit code. The test session stays separate from your chats.
          </p>
          <label id={`${root}-agent-label`} className="flex flex-col gap-1 px-1 text-[10px] font-medium tracking-wide text-zinc-500 uppercase">
            Agent
            <select id={`${root}-agent`} value={agent} onChange={(event) => setAgent(event.target.value)} className={fieldClass}>
              {agents.map((name) => (
                <option id={`${root}-agent-${domId("opt", name)}`} key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label id={`${root}-session-label`} className="flex flex-col gap-1 px-1 text-[10px] font-medium tracking-wide text-zinc-500 uppercase">
            Session
            <input id={`${root}-session`} value={session} spellCheck={false} onChange={(event) => setSession(event.target.value)} className={fieldClass} />
          </label>
          {agentProblem || sessionProblem ? (
            <p id={`${root}-token-error`} className="px-1 text-[11px] text-red-300">
              {agentProblem || sessionProblem}
            </p>
          ) : null}
          <div id={`${root}-presets`} className="flex flex-col">
            {ACPX_PRESETS.map((preset) => {
              const showGroup = preset.group !== group;
              group = preset.group;
              const problem = presetProblem(preset);
              const active = selected === preset.id;
              return (
                <div id={`${root}-preset-${preset.id}`} key={preset.id}>
                  {showGroup ? (
                    <p id={`${root}-group-${preset.group.toLowerCase()}`} className="px-1 pt-2 pb-0.5 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
                      {preset.group}
                    </p>
                  ) : null}
                  <div id={`${root}-preset-row-${preset.id}`} className={cn("flex items-center gap-1 rounded px-1", active && "bg-zinc-900")}>
                    <button
                      id={`${root}-preset-fill-${preset.id}`}
                      type="button"
                      title={problem ?? preset.detail}
                      disabled={Boolean(problem)}
                      onClick={() => fill(preset)}
                      className="min-w-0 flex-1 truncate py-1 text-left text-xs text-zinc-300 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30"
                    >
                      {preset.label}
                    </button>
                    <button
                      id={`${root}-preset-run-${preset.id}`}
                      type="button"
                      title={problem ?? `Run ${preset.label}`}
                      aria-label={`Run ${preset.label}`}
                      disabled={Boolean(problem) || !project || waiting}
                      onClick={() => runPreset(preset)}
                      className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:pointer-events-none disabled:opacity-30"
                    >
                      <Play id={`${root}-preset-run-icon-${preset.id}`} size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div id={`${root}-exits`} className="mt-1 flex flex-wrap gap-1 px-1">
            {ACPX_EXIT_GUIDE.map((item) => (
              <button
                id={`${root}-exit-${item.code}`}
                key={item.code}
                type="button"
                title={`${item.code}: ${item.label}`}
                onClick={() => setDiagnosis(explainAcpxExit(item.code))}
                className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                {item.code} {item.label}
              </button>
            ))}
          </div>
        </div>
        <Splitter
          id={`${root}-splitter`}
          orientation={wide ? "vertical" : "horizontal"}
          size={commandsSize}
          min={COMMANDS_MIN}
          max={commandsMax}
          label="Resize terminal"
          onResize={(next) => (wide ? setCommandsWidth(next) : setCommandsHeight(next))}
          onCommit={(next) => storePaneSize(wide ? WIDTH_KEY : HEIGHT_KEY, next)}
          onReset={() => {
            if (wide) setCommandsWidth(DEFAULT_COMMANDS);
            else setCommandsHeight(DEFAULT_COMMANDS);
            storePaneSize(wide ? WIDTH_KEY : HEIGHT_KEY, DEFAULT_COMMANDS);
          }}
        />
        <div id={`${root}-terminal-column`} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <form
            id={`${root}-command-form`}
            className="flex shrink-0 items-center gap-1 border-b border-zinc-800/80 p-2"
            onSubmit={(event) => {
              event.preventDefault();
              send(command);
            }}
          >
            <input
              id={`${root}-command`}
              value={command}
              spellCheck={false}
              placeholder="acpx --version"
              onChange={(event) => setCommand(event.target.value)}
              className={cn(fieldClass, "font-mono")}
            />
            <button
              id={`${root}-run`}
              type="submit"
              disabled={!project || !command.trim() || waiting}
              className="flex h-7 shrink-0 items-center gap-1 rounded bg-sky-700 px-2 text-xs text-white hover:bg-sky-600 disabled:pointer-events-none disabled:opacity-40"
            >
              <Play id={`${root}-run-icon`} size={11} />
              Run
            </button>
          </form>
          {ACPX_PRESETS.find((preset) => preset.id === selected)?.detail ? (
            <p id={`${root}-preset-detail`} className="shrink-0 px-3 pt-2 text-[11px] leading-4 text-zinc-500">
              {ACPX_PRESETS.find((preset) => preset.id === selected)?.detail}
            </p>
          ) : null}
          {diagnosis ? (
            <Diagnosis
              root={root}
              diagnosis={diagnosis}
              onClose={() => {
                dismissedRef.current = true;
                setDiagnosis(null);
              }}
              action={
                diagnosis.code === 4
                  ? {
                      label: "Create session",
                      disabled: waiting || !project || Boolean(agentProblem || sessionProblem),
                      onClick: () => {
                        const preset = ACPX_PRESETS.find((item) => item.id === "create");
                        if (preset) runPreset(preset);
                      },
                    }
                  : null
              }
            />
          ) : null}
          {waiting ? (
            <p id={`${root}-waiting`} className="shrink-0 px-3 pt-2 text-[11px] text-zinc-400">
              Running. The note appears when acpx exits.
            </p>
          ) : null}
          <div id={`${root}-terminal-toolbar`} className="flex h-7 shrink-0 items-center justify-end gap-0.5 px-1">
            <IconButton
              id={`${root}-interrupt`}
              label="Stop the running command"
              onClick={() => {
                if (ptyRef.current <= 0) return;
                void writeTerminal(ptyRef.current, "\x03").catch((caught: unknown) => {
                  setDiagnosis({
                    tone: "error",
                    code: null,
                    title: "Could not stop the command",
                    detail: messageOf(caught),
                    hint: "Restart the shell if acpx is still running.",
                  });
                });
                setWaiting(false);
              }}
            >
              <Square id={`${root}-interrupt-icon`} size={11} />
            </IconButton>
            <IconButton id={`${root}-clear`} label="Clear the terminal" onClick={() => setClearNonce((nonce) => nonce + 1)}>
              <Eraser id={`${root}-clear-icon`} size={13} />
            </IconButton>
            <IconButton id={`${root}-restart`} label="Restart the shell" onClick={() => setGeneration((value) => value + 1)}>
              <RotateCcw id={`${root}-restart-icon`} size={13} />
            </IconButton>
          </div>
          {project ? (
            <TerminalPanelView
              terminalKey={terminalKey}
              cwd={project}
              visible={visible && tab === "commands"}
              focusNonce={focusNonce}
              clearNonce={clearNonce}
              onOpened={(_key, id, openedShell) => {
                ptyRef.current = id;
                setShell(openedShell);
                shellRef.current = openedShell;
                const pending = pendingRef.current;
                pendingRef.current = null;
                if (pending) writeLine(pending);
              }}
              onExit={() => {
                ptyRef.current = 0;
                if (!waitingRef.current) return;
                setWaiting(false);
                setDiagnosis({
                  tone: "error",
                  code: null,
                  title: "The shell exited",
                  detail: "The terminal closed before acpx printed an exit code.",
                  hint: "Restart the shell and run the command again.",
                });
              }}
              onError={(message) => {
                setDiagnosis({
                  tone: "error",
                  code: null,
                  title: "The terminal could not start",
                  detail: message,
                  hint: "Open a project folder that still exists, then restart the shell.",
                });
              }}
            />
          ) : (
            <p id={`${root}-needs-project`} className="m-auto px-6 text-center text-xs text-zinc-500">
              Open a project to run acpx in that folder.
            </p>
          )}
        </div>
      </div>
      <SessionsPane
        root={root}
        project={project}
        active={visible && tab === "sessions"}
        providers={providers}
        labelOf={providerLabel}
        runtimeReady={runtime?.ready ?? false}
        runtimeLoading={runtimeLoading && !runtime}
        runtimeMessage={runtime?.message ?? null}
        selectedAgent={agent}
        selectedSession={session}
        onUse={(nextAgent, nextSession) => {
          setAgent(nextAgent);
          setSession(nextSession);
        }}
      />
    </div>
  );
}

function SessionsPane({
  root,
  project,
  active,
  providers,
  labelOf,
  runtimeReady,
  runtimeLoading,
  runtimeMessage,
  selectedAgent,
  selectedSession,
  onUse,
}: {
  root: string;
  project: string | null;
  active: boolean;
  providers: string[];
  labelOf: (name: string) => string;
  runtimeReady: boolean;
  runtimeLoading: boolean;
  runtimeMessage: string | null;
  selectedAgent: string;
  selectedSession: string;
  onUse: (agent: string, session: string) => void;
}) {
  const [rows, setRows] = useState<ProviderSessions[]>([]);
  const [loading, setLoading] = useState(false);
  const [killing, setKilling] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const ticket = useRef(0);
  const listed = useMemo(() => new Map(rows.map((row) => [row.name, row])), [rows]);

  const load = useCallback(() => {
    const request = ++ticket.current;
    if (!project || !runtimeReady || providers.length === 0) {
      setRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    void (async () => {
      const next = await Promise.all(
        providers.map(async (name) => {
          try {
            return { name, sessions: await agentSessions(project, name), error: null };
          } catch (caught) {
            return { name, sessions: [] as AgentSession[], error: messageOf(caught) };
          }
        }),
      );
      if (ticket.current !== request) return;
      setRows(next);
      setLoading(false);
    })();
  }, [project, providers, runtimeReady]);

  const kill = async (agent: string, names: string[], all = false) => {
    if (!project || killing) return;
    const targets = names.map((name) => name.trim()).filter(Boolean);
    if (targets.length === 0) return;
    setKilling(all || targets.length !== 1 ? `${agent}:*` : `${agent}:${targets[0]}`);
    setNotice(null);
    const result = await useAgents.getState().closeChats(project, agent, targets);
    if (result.closed.length > 0) closeAgentEditorTabs(project, agent, result.closed);
    setNotice(result.error);
    setKilling(null);
    load();
  };

  useEffect(() => {
    if (!active) return;
    load();
  }, [active, load]);

  return (
    <div id={`${root}-sessions`} className={cn("min-h-0 min-w-0 flex-1 flex-col", active ? "flex" : "hidden")}>
      <div id={`${root}-sessions-toolbar`} className="flex shrink-0 items-center gap-2 border-b border-zinc-800/80 px-3 py-2">
        <p id={`${root}-sessions-intro`} className="min-w-0 flex-1 text-[11px] leading-4 text-zinc-500">
          Open sessions in this project for each selected provider. Choose one to use it on the Commands tab, or kill it to close it.
        </p>
        <IconButton id={`${root}-sessions-refresh`} label="Refresh sessions" onClick={load}>
          <RefreshCw id={`${root}-sessions-refresh-icon`} size={13} className={loading ? "animate-spin" : undefined} />
        </IconButton>
      </div>
      {!project ? (
        <p id={`${root}-sessions-needs-project`} className="px-3 py-2 text-xs text-zinc-500">
          Open a project to list sessions.
        </p>
      ) : null}
      {project && runtimeLoading ? (
        <p id={`${root}-sessions-checking`} className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-500">
          <Loader2 id={`${root}-sessions-checking-icon`} size={12} className="animate-spin" />
          Checking for acpx…
        </p>
      ) : null}
      {project && !runtimeLoading && !runtimeReady ? (
        <p id={`${root}-sessions-runtime`} className="px-3 py-2 text-xs leading-5 text-amber-200">
          {runtimeMessage ?? "acpx is not ready. Sessions load once it is available."}
        </p>
      ) : null}
      {project && runtimeReady && providers.length === 0 ? (
        <p id={`${root}-sessions-none-enabled`} className="px-3 py-2 text-xs leading-5 text-zinc-500">
          No providers are selected. Turn one on in agent settings to list its sessions.
        </p>
      ) : null}
      {notice ? (
        <p id={`${root}-sessions-notice`} className="px-3 py-2 text-xs leading-5 text-red-300">
          {notice}
        </p>
      ) : null}
      {project && runtimeReady && providers.length > 0 && loading && rows.length === 0 ? (
        <p id={`${root}-sessions-loading`} className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-500">
          <Loader2 id={`${root}-sessions-loading-icon`} size={12} className="animate-spin" />
          Loading sessions…
        </p>
      ) : null}
      <div id={`${root}-sessions-list`} className="min-h-0 flex-1 overflow-y-auto pb-2">
        {project && runtimeReady
          ? providers.map((name) => {
              const row = listed.get(name);
              const sessions = row?.sessions ?? [];
              const providerId = `${root}-provider-${domId("agent", name)}`;
              return (
                <section id={providerId} key={name}>
                  <div id={`${providerId}-row`} className="flex h-6 items-center gap-1.5 px-2 text-xs text-zinc-300">
                    {hasAgentBrand(name) ? (
                      <AgentBrandIcon id={`${providerId}-icon`} agent={name} />
                    ) : (
                      <Sparkles id={`${providerId}-icon`} size={13} className="shrink-0 text-violet-300" />
                    )}
                    <span id={`${providerId}-name`} className="min-w-0 flex-1 truncate">
                      {labelOf(name)}
                    </span>
                    {sessions.length > 0 ? (
                      <button
                        id={`${providerId}-kill`}
                        type="button"
                        title={`Kill all ${labelOf(name)} sessions`}
                        aria-label={`Kill all ${labelOf(name)} sessions`}
                        disabled={Boolean(killing)}
                        onClick={() => void kill(name, sessions.map((session) => session.name), true)}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-red-500/15 hover:text-red-300 disabled:pointer-events-none disabled:opacity-40"
                      >
                        {killing === `${name}:*` ? (
                          <Loader2 id={`${providerId}-kill-icon`} size={11} className="animate-spin" />
                        ) : (
                          <X id={`${providerId}-kill-icon`} size={11} />
                        )}
                      </button>
                    ) : null}
                    <span id={`${providerId}-count`} className="shrink-0 pr-1 text-[10px] text-zinc-600 tabular-nums">
                      {row ? sessions.length : "…"}
                    </span>
                  </div>
                  {row?.error ? (
                    <p id={`${providerId}-error`} className="px-7 pb-1 text-[11px] leading-4 text-red-300">
                      {row.error}
                    </p>
                  ) : null}
                  {sessions.map((session, index) => {
                    const sessionId = `${providerId}-session-${index}`;
                    const title = session.title?.trim();
                    const primary = title || session.name || "Session";
                    const when = session.lastUsedAt ? relativeTime(session.lastUsedAt) : "";
                    const selected = selectedAgent === name && selectedSession === session.name;
                    const detail = [session.name, session.recordId, session.cwd, session.lastUsedAt ? absoluteTime(session.lastUsedAt) : ""].filter(Boolean).join(" · ");
                    const meta = title ? [session.name, session.recordId].filter(Boolean).join(" · ") : session.recordId;
                    const killKey = `${name}:${session.name}`;
                    const canKill = Boolean(session.name.trim());
                    return (
                      <div
                        id={sessionId}
                        key={`${session.recordId}:${session.name}:${index}`}
                        className={cn("flex items-start pr-1", selected ? "bg-zinc-800/80 text-zinc-100" : "text-zinc-300 hover:bg-zinc-800/60")}
                      >
                        <button
                          id={`${sessionId}-open`}
                          type="button"
                          title={detail}
                          onClick={() => onUse(name, session.name)}
                          className="flex min-w-0 flex-1 flex-col gap-0.5 py-1 pl-7 text-left"
                        >
                          <span id={`${sessionId}-line`} className="flex min-w-0 items-center gap-2">
                            <span id={`${sessionId}-title`} className="min-w-0 flex-1 truncate text-xs">
                              {primary}
                            </span>
                            {when ? (
                              <span id={`${sessionId}-time`} className="shrink-0 text-[10px] text-zinc-600">
                                {when}
                              </span>
                            ) : null}
                          </span>
                          {meta ? (
                            <span id={`${sessionId}-meta`} className="truncate font-mono text-[10px] text-zinc-500">
                              {meta}
                            </span>
                          ) : null}
                        </button>
                        <button
                          id={`${sessionId}-kill`}
                          type="button"
                          title={canKill ? "Kill session" : "This session has no name"}
                          aria-label={canKill ? `Kill ${primary}` : "This session has no name"}
                          disabled={!canKill || Boolean(killing)}
                          onClick={() => void kill(name, [session.name])}
                          className="mt-1 flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-red-500/15 hover:text-red-300 disabled:pointer-events-none disabled:opacity-40"
                        >
                          {killing === killKey ? (
                            <Loader2 id={`${sessionId}-kill-icon`} size={12} className="animate-spin" />
                          ) : (
                            <X id={`${sessionId}-kill-icon`} size={12} />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </section>
              );
            })
          : null}
      </div>
    </div>
  );
}

function RuntimeBadge({ root, ready, loading, viaNpx, version, message }: { root: string; ready: boolean; loading: boolean; viaNpx: boolean; version: string | null; message: string | null }) {
  const label = loading ? "Checking" : ready ? (viaNpx ? "npx" : version || "Ready") : "Not found";
  return (
    <span
      id={`${root}-runtime`}
      title={message ?? (ready ? "acpx is ready" : "acpx was not found")}
      className={cn("truncate rounded px-1.5 py-0.5 text-[10px] tracking-wide uppercase", ready ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300")}
    >
      {label}
    </span>
  );
}

function Diagnosis({ root, diagnosis, onClose, action }: { root: string; diagnosis: AcpxDiagnosis; onClose: () => void; action: { label: string; disabled: boolean; onClick: () => void } | null }) {
  const tone = diagnosis.tone === "ok" ? "border-emerald-900/80 bg-emerald-950/40" : diagnosis.tone === "info" ? "border-sky-900/80 bg-sky-950/30" : "border-red-900/80 bg-red-950/40";
  return (
    <section id={`${root}-diagnosis`} className={cn("mx-2 mt-2 shrink-0 rounded border px-2.5 py-2", tone)}>
      <div id={`${root}-diagnosis-heading`} className="flex items-start gap-2">
        <h3 id={`${root}-diagnosis-title`} className="min-w-0 flex-1 text-xs font-medium text-zinc-100">
          {diagnosis.title}
          {diagnosis.code !== null ? <span id={`${root}-diagnosis-code`} className="ml-1.5 font-mono text-[10px] text-zinc-400">exit {diagnosis.code}</span> : null}
        </h3>
        <button id={`${root}-diagnosis-close`} type="button" aria-label="Dismiss" onClick={onClose} className="text-[11px] text-zinc-500 hover:text-zinc-200">
          Dismiss
        </button>
      </div>
      <p id={`${root}-diagnosis-detail`} className="mt-1 text-[11px] leading-4 break-words text-zinc-300">
        {diagnosis.detail}
      </p>
      <p id={`${root}-diagnosis-hint`} className="mt-1 text-[11px] leading-4 text-zinc-400">
        {diagnosis.hint}
      </p>
      {action ? (
        <button
          id={`${root}-diagnosis-action`}
          type="button"
          disabled={action.disabled}
          onClick={action.onClick}
          className="mt-2 flex h-7 items-center gap-1 rounded bg-sky-700 px-2 text-xs text-white hover:bg-sky-600 disabled:pointer-events-none disabled:opacity-40"
        >
          <Play id={`${root}-diagnosis-action-icon`} size={11} />
          {action.label}
        </button>
      ) : null}
    </section>
  );
}

function IconButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}
