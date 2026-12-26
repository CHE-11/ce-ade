import {
  Activity,
  AlertCircle,
  Check,
  CircleCheck,
  CircleDashed,
  CircleX,
  Copy,
  ExternalLink,
  FlaskConical,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { AgentServiceDiagnostics, DaemonTestResult } from "../../../../../types/agents";
import {
  agentServiceDiagnostics,
  clearAgentServiceError,
  pingAgentService,
  startAgentService,
  stopAgentService,
  testAgentServiceModels,
  testAgentServicePrompt,
} from "../../../lib/agent-client";
import { builtinAgentLabel } from "../../../lib/agent-models";
import { cn } from "../../../lib/cn";
import { setAgentRuntime } from "../../../lib/git-client";
import { useEditor } from "../../../lib/stores/editor";
import { useLayout } from "../../../lib/stores/layout";
import { useSettings } from "../../../lib/stores/settings";
import { domId, messageOf } from "../../../lib/tree";
import { Button } from "../../Button";
import { Combobox } from "../../Combobox";

type RunEntry = DaemonTestResult & { id: string; at: number };

const DEFAULT_PROMPT = "Reply with the single word ok.";
const EFFORTS = ["", "low", "medium", "high"] as const;

const fieldClass =
  "h-7 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500 disabled:opacity-50";

function formatReport(diagnostics: AgentServiceDiagnostics | null, results: readonly RunEntry[]) {
  const lines: string[] = [
    "# ce-ade Runtime Diagnostics",
    `Generated: ${new Date().toISOString()}`,
    "",
  ];
  if (diagnostics) {
    lines.push(
      "## Status",
      `- Running: ${diagnostics.status.running}`,
      `- Selected runtime: ${diagnostics.selectedRuntime}`,
      `- PID: ${diagnostics.status.pid ?? "none"}`,
      `- Version: ${diagnostics.status.version ?? "none"}`,
      `- Outdated: ${diagnostics.status.outdated}`,
      `- Closing: ${diagnostics.closing}`,
      `- Active turns: ${diagnostics.activeTurns.length}`,
      `- Idle open chats: ${diagnostics.openChats.length}`,
      `- Ping: ${diagnostics.pingMs != null ? `${diagnostics.pingMs} ms` : "n/a"}`,
      `- Connect error: ${diagnostics.connectError ?? "none"}`,
      "",
      "## Paths & Build",
      `- Home: ${diagnostics.home}`,
      `- Chats dir: ${diagnostics.chatsDir}`,
      `- Control pipe: ${diagnostics.controlAddress}`,
      `- Tools pipe: ${diagnostics.toolsAddress}`,
      `- Current exe: ${diagnostics.currentExe ?? "unknown"}`,
      `- Current build: ${diagnostics.currentBuild ?? "unknown"}`,
      `- Installed exe: ${diagnostics.installedExe ?? "unknown"} (exists: ${diagnostics.installedExeExists})`,
      `- State file: ${diagnostics.stateFile}`,
      `- Error file: ${diagnostics.errorFile}`,
      "",
    );
    if (diagnostics.errorText) {
      lines.push("## daemon-error.txt", "```", diagnostics.errorText, "```", "");
    }
    if (diagnostics.hello) {
      lines.push("## Hello", "```json", JSON.stringify(diagnostics.hello, null, 2), "```", "");
    }
    if (diagnostics.stateJson != null) {
      lines.push("## daemon.json", "```json", JSON.stringify(diagnostics.stateJson, null, 2), "```", "");
    }
    lines.push("## Drivers");
    for (const driver of diagnostics.drivers) {
      lines.push(
        `- ${driver.provider}: enabled=${driver.enabled}, cliFound=${driver.cliFound}, path=${driver.cliPath ?? "missing"} (${driver.note})`,
      );
    }
    lines.push("");
  } else {
    lines.push("Diagnostics not loaded yet.", "");
  }
  if (results.length > 0) {
    lines.push("## Recent Test Results");
    for (const entry of results.slice(0, 12)) {
      lines.push(
        `- [${entry.ok ? "PASS" : "FAIL"}] ${entry.action}${entry.provider ? ` (${entry.provider})` : ""} - ${entry.durationMs} ms - ${entry.summary}`,
      );
      if (entry.error) lines.push(`  Error: ${entry.error}`);
      if (entry.reply) lines.push(`  Reply: ${entry.reply.slice(0, 300)}`);
    }
  }
  return lines.join("\n");
}

function MetricCard({ id, label, value, detail, title, tone }: {
  id: string;
  label: string;
  value: string;
  detail: string;
  title?: string;
  tone?: string;
}) {
  return (
    <div id={id} title={title} className="min-w-0 rounded-md border border-zinc-800 bg-zinc-950/60 px-2.5 py-2">
      <div id={`${id}-label`} className="text-[10px] font-medium tracking-wide text-zinc-500 uppercase">{label}</div>
      <div id={`${id}-value`} className={cn("mt-0.5 truncate text-xs font-medium tabular-nums text-zinc-100", tone)}>{value}</div>
      <div id={`${id}-detail`} className="mt-0.5 truncate text-[10px] text-zinc-500">{detail}</div>
    </div>
  );
}

function PathRow({ id, label, value, badge }: { id: string; label: string; value: string; badge?: { text: string; ok: boolean } }) {
  return (
    <div id={id} className="flex flex-col gap-0.5 py-1">
      <div id={`${id}-head`} className="flex items-center gap-2">
        <span id={`${id}-label`} className="text-[10px] font-medium text-zinc-500 uppercase">{label}</span>
        {badge ? (
          <span id={`${id}-badge`} className={cn("rounded px-1 py-px text-[10px]", badge.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300")}>
            {badge.text}
          </span>
        ) : null}
      </div>
      <span id={`${id}-value`} title={value} className="truncate font-mono text-[11px] text-zinc-300">{value}</span>
    </div>
  );
}

/** Dedicated diagnostics and live testing panel for the ce-ade daemon runtime. */
export function DaemonTestPanelView({ scope, project, inEditor = false }: {
  scope: string;
  project: string | null;
  inEditor?: boolean;
}) {
  const prefix = `${scope}daemon-test`;
  const [diagnostics, setDiagnostics] = useState<AgentServiceDiagnostics | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);
  const [results, setResults] = useState<RunEntry[]>([]);
  const [copied, setCopied] = useState(false);

  const [provider, setProvider] = useState("claude");
  const [providerPicked, setProviderPicked] = useState(false);
  const [access, setAccess] = useState<"none" | "read">("none");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [timeoutSecs, setTimeoutSecs] = useState(45);
  const [includeMcp, setIncludeMcp] = useState(false);
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);

  const appendResult = useCallback((result: DaemonTestResult) => {
    const entry: RunEntry = { ...result, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: Date.now() };
    setResults((current) => [entry, ...current].slice(0, 30));
    return entry;
  }, []);

  const refresh = useCallback(async () => {
    setBusy("refresh");
    setUiError(null);
    try {
      const next = await agentServiceDiagnostics();
      setDiagnostics(next);
      if (!providerPicked) {
        const preferred = next.drivers.find((d) => d.enabled && d.cliFound)
          ?? next.drivers.find((d) => d.enabled)
          ?? next.drivers[0];
        if (preferred) setProvider(preferred.provider);
      }
      return next;
    } catch (caught) {
      setUiError(messageOf(caught));
      return null;
    } finally {
      setBusy(null);
    }
  }, [providerPicked]);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function runAction(label: string, action: () => Promise<void>) {
    setBusy(label);
    setUiError(null);
    try {
      await action();
    } catch (caught) {
      setUiError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  }

  const doStart = () => runAction("start", async () => {
    appendResult(await startAgentService());
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doPing = () => runAction("ping", async () => {
    appendResult(await pingAgentService());
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doStop = () => runAction("stop", async () => {
    const started = performance.now();
    const status = await stopAgentService();
    appendResult({
      ok: !status.running,
      action: "stop",
      provider: null,
      durationMs: Math.round(performance.now() - started),
      connectMs: null,
      firstEventMs: null,
      status: status.running ? "running" : "stopped",
      stopReason: null,
      reply: null,
      thought: null,
      usage: null,
      summary: status.running ? "Daemon is still running." : "Daemon stopped.",
      error: status.error,
      data: status,
      events: [],
    });
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doRestart = () => runAction("restart", async () => {
    const started = performance.now();
    await stopAgentService();
    const startRes = await startAgentService();
    appendResult({
      ...startRes,
      action: "restart",
      durationMs: Math.round(performance.now() - started),
      summary: startRes.ok ? `Daemon restarted. ${startRes.summary}` : `Restart failed. ${startRes.summary}`,
    });
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doClearError = () => runAction("clear-error", async () => {
    setDiagnostics(await clearAgentServiceError());
  });

  const doSwitchRuntime = (next: "daemon" | "paseo") => runAction("runtime", async () => {
    await setAgentRuntime(next);
    useSettings.setState((state) => ({ agents: { ...state.agents, chatRuntime: next } }));
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doTestModels = (target = provider) => runAction(`models:${target}`, async () => {
    appendResult(await testAgentServiceModels(target));
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doTestPrompt = (target = provider, promptText = prompt) => runAction(`prompt:${target}`, async () => {
    const result = await testAgentServicePrompt({
      provider: target,
      cwd: project,
      prompt: promptText,
      model: model.trim() || null,
      effort: effort || null,
      access,
      timeoutSecs,
      includeMcp,
    });
    appendResult(result);
    setDiagnostics(await agentServiceDiagnostics());
  });

  const doFullSuite = () => runAction("suite", async () => {
    const next = await agentServiceDiagnostics();
    setDiagnostics(next);
    const startRes = appendResult(await startAgentService());
    if (!startRes.ok) {
      setDiagnostics(await agentServiceDiagnostics());
      return;
    }
    appendResult(await pingAgentService());
    appendResult(await testAgentServiceModels(provider));
    appendResult(await testAgentServicePrompt({
      provider,
      cwd: project,
      prompt,
      model: model.trim() || null,
      effort: effort || null,
      access,
      timeoutSecs,
      includeMcp,
    }));
    setDiagnostics(await agentServiceDiagnostics());
  });

  const copyReport = () => {
    void navigator.clipboard?.writeText(formatReport(diagnostics, results)).then(() => setCopied(true));
  };

  const openInTab = () => {
    useLayout.getState().update({ logsTab: "daemonTest" });
    useEditor.getState().openView("logs");
  };

  const status = diagnostics?.status;
  const running = Boolean(status?.running);
  const outdated = Boolean(status?.outdated);
  const hasError = Boolean(diagnostics?.errorText);
  const StatusIcon = !diagnostics ? CircleDashed : hasError && !running ? AlertCircle : running ? (outdated ? AlertCircle : CircleCheck) : CircleDashed;
  const statusTone = !diagnostics ? "text-zinc-400" : hasError && !running ? "text-amber-300" : running ? (outdated ? "text-amber-300" : "text-emerald-400") : "text-zinc-400";
  const statusLabel = !diagnostics ? "Checking..." : running ? (outdated ? `Outdated (PID ${status?.pid})` : `Running (PID ${status?.pid})`) : hasError ? "Error" : "Idle";
  const buildMatch = diagnostics?.currentBuild && diagnostics.hello?.build ? diagnostics.currentBuild === diagnostics.hello.build : null;
  const selectedRuntime = diagnostics?.selectedRuntime ?? useSettings.getState().agents.chatRuntime;

  return (
    <div id={prefix} className="@container flex min-h-0 min-w-0 flex-1 flex-col text-xs">
      <div id={`${prefix}-toolbar`} className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
        <div id={`${prefix}-title-group`} className="flex min-w-0 items-center gap-2">
          <FlaskConical id={`${prefix}-icon`} size={14} className="shrink-0 text-sky-400" />
          <span id={`${prefix}-title`} className="truncate font-medium text-zinc-100">ce-ade Runtime Tester</span>
          <span id={`${prefix}-status-pill`} className={cn("inline-flex shrink-0 items-center gap-1 text-[11px] font-medium", statusTone)}>
            <StatusIcon id={`${prefix}-status-icon`} size={12} className="shrink-0" />
            {statusLabel}
          </span>
        </div>
        <div id={`${prefix}-toolbar-actions`} className="flex shrink-0 items-center gap-1">
          <Button id={`${prefix}-refresh`} size="xs" variant="ghost" type="button" disabled={busy !== null} onClick={() => void refresh()}>
            {busy === "refresh" ? <Loader2 id={`${prefix}-refresh-spin`} size={12} className="animate-spin" /> : <RefreshCw id={`${prefix}-refresh-icon`} size={12} />}
            Refresh
          </Button>
          <Button id={`${prefix}-copy`} size="xs" variant="ghost" type="button" onClick={copyReport}>
            {copied ? <Check id={`${prefix}-copy-icon`} size={12} className="text-emerald-400" /> : <Copy id={`${prefix}-copy-icon`} size={12} />}
            {copied ? "Copied" : "Copy report"}
          </Button>
          {!inEditor && (
            <Button id={`${prefix}-open-tab`} size="xs" variant="ghost" type="button" title="Open Logs in an editor tab for more space" onClick={openInTab}>
              <ExternalLink id={`${prefix}-open-tab-icon`} size={12} />
              Open in tab
            </Button>
          )}
        </div>
      </div>

      <div id={`${prefix}-scroll`} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {uiError ? (
          <div id={`${prefix}-ui-error`} role="alert" className="rounded-md border border-red-900/70 bg-red-950/30 px-3 py-2 text-red-200 whitespace-pre-wrap">
            {uiError}
          </div>
        ) : null}

        {/* Section 1: Lifecycle & Connection */}
        <section id={`${prefix}-lifecycle`} className="space-y-2.5">
          <div id={`${prefix}-lifecycle-header`} className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={`${prefix}-lifecycle-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Daemon lifecycle</h3>
            <div id={`${prefix}-lifecycle-actions`} className="flex flex-wrap items-center gap-1.5">
              <Button id={`${prefix}-start`} size="xs" variant="primary" type="button" disabled={busy !== null} onClick={() => void doStart()}>
                {busy === "start" ? <Loader2 id={`${prefix}-start-spin`} size={12} className="animate-spin" /> : <Play id={`${prefix}-start-icon`} size={12} />}
                Start / Connect
              </Button>
              <Button id={`${prefix}-ping`} size="xs" variant="outline" type="button" disabled={busy !== null} onClick={() => void doPing()}>
                {busy === "ping" ? <Loader2 id={`${prefix}-ping-spin`} size={12} className="animate-spin" /> : <Activity id={`${prefix}-ping-icon`} size={12} />}
                Ping
              </Button>
              <Button id={`${prefix}-restart`} size="xs" variant="outline" type="button" disabled={busy !== null} onClick={() => void doRestart()}>
                {busy === "restart" ? <Loader2 id={`${prefix}-restart-spin`} size={12} className="animate-spin" /> : <RotateCcw id={`${prefix}-restart-icon`} size={12} />}
                Restart
              </Button>
              <Button id={`${prefix}-stop`} size="xs" variant="ghost" type="button" disabled={busy !== null || !running} onClick={() => void doStop()}>
                <Square id={`${prefix}-stop-icon`} size={11} />
                Stop
              </Button>
            </div>
          </div>

          <div id={`${prefix}-metrics`} className="grid grid-cols-2 gap-2 @min-[520px]:grid-cols-4">
            <MetricCard
              id={`${prefix}-metric-status`}
              label="Daemon"
              value={statusLabel}
              detail={diagnostics?.hello ? `proto v${diagnostics.hello.protocol} · ${diagnostics.hello.epoch.slice(0, 8)}` : "No live connection"}
              tone={statusTone}
            />
            <MetricCard
              id={`${prefix}-metric-build`}
              label="Build match"
              value={buildMatch === null ? "Unknown" : buildMatch ? "Match" : "Mismatch"}
              detail={diagnostics?.currentBuild ? `app ${diagnostics.currentBuild.split("-").slice(1).join("-") || diagnostics.currentBuild}` : "—"}
              title={diagnostics ? `App build: ${diagnostics.currentBuild ?? "unknown"}\nDaemon build: ${diagnostics.hello?.build ?? "none"}` : undefined}
              tone={buildMatch === true ? "text-emerald-400" : buildMatch === false ? "text-amber-300" : "text-zinc-400"}
            />
            <MetricCard
              id={`${prefix}-metric-runtime`}
              label="Selected runtime"
              value={selectedRuntime === "daemon" ? "ce-ade" : "Paseo"}
              detail={selectedRuntime === "daemon" ? "New chats use ce-ade" : "New chats use Paseo"}
              tone={selectedRuntime === "daemon" ? "text-sky-300" : "text-zinc-200"}
            />
            <MetricCard
              id={`${prefix}-metric-activity`}
              label="Activity"
              value={diagnostics ? `${diagnostics.activeTurns.length} turns · ${diagnostics.openChats.length} idle` : "—"}
              detail={diagnostics?.pingMs != null ? `ping ${diagnostics.pingMs} ms` : "Not connected"}
            />
          </div>

          {selectedRuntime !== "daemon" && (
            <div id={`${prefix}-runtime-notice`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-zinc-300">
              <span id={`${prefix}-runtime-notice-text`}>Selected runtime in Settings is currently Paseo. You can still test the ce-ade daemon here, or switch to it.</span>
              <Button id={`${prefix}-switch-daemon`} size="xs" variant="outline" type="button" disabled={busy !== null} onClick={() => void doSwitchRuntime("daemon")}>
                Switch to ce-ade
              </Button>
            </div>
          )}

          {diagnostics?.errorText ? (
            <div id={`${prefix}-error-banner`} role="alert" className="rounded-md border border-amber-900/70 bg-amber-950/30 px-3 py-2 text-amber-200">
              <div id={`${prefix}-error-banner-head`} className="flex items-center justify-between gap-2">
                <span id={`${prefix}-error-banner-title`} className="font-medium">daemon-error.txt</span>
                <Button id={`${prefix}-clear-error`} size="xs" variant="ghost" type="button" disabled={busy !== null} onClick={() => void doClearError()}>
                  <Trash2 id={`${prefix}-clear-error-icon`} size={11} />
                  Clear error log
                </Button>
              </div>
              <pre id={`${prefix}-error-banner-body`} className="mt-1 max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-all text-amber-100/90">
                {diagnostics.errorText}
              </pre>
            </div>
          ) : null}

          {diagnostics?.connectError && !running ? (
            <div id={`${prefix}-connect-error`} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-[11px] text-zinc-400">
              <span id={`${prefix}-connect-error-label`} className="font-medium text-zinc-300">Last read-only probe: </span>
              <span id={`${prefix}-connect-error-text`} className="font-mono break-all">{diagnostics.connectError}</span>
            </div>
          ) : null}

          <details id={`${prefix}-paths`} className="rounded-md border border-zinc-800 bg-zinc-950/40">
            <summary id={`${prefix}-paths-summary`} className="cursor-pointer select-none px-3 py-2 text-[11px] font-medium text-zinc-300 hover:bg-zinc-900/60">
              Paths &amp; raw daemon state
            </summary>
            {diagnostics ? (
              <div id={`${prefix}-paths-body`} className="space-y-2 border-t border-zinc-800 px-3 py-2">
                <div id={`${prefix}-paths-grid`} className="grid grid-cols-1 gap-x-4 divide-y divide-zinc-900 @min-[580px]:grid-cols-2">
                  <PathRow id={`${prefix}-path-home`} label="Daemon home" value={diagnostics.home} />
                  <PathRow id={`${prefix}-path-chats`} label="Chats dir" value={diagnostics.chatsDir} />
                  <PathRow id={`${prefix}-path-control`} label="Control pipe" value={diagnostics.controlAddress} />
                  <PathRow id={`${prefix}-path-tools`} label="Tools pipe" value={diagnostics.toolsAddress} />
                  <PathRow id={`${prefix}-path-current-exe`} label="Current exe" value={diagnostics.currentExe ?? "unknown"} />
                  <PathRow id={`${prefix}-path-current-build`} label="Current build ID" value={diagnostics.currentBuild ?? "unknown"} />
                  <PathRow
                    id={`${prefix}-path-installed-exe`}
                    label="Installed daemon copy"
                    value={diagnostics.installedExe ?? "unknown"}
                    badge={{ text: diagnostics.installedExeExists ? "Found" : "Missing", ok: diagnostics.installedExeExists }}
                  />
                  <PathRow id={`${prefix}-path-error-file`} label="Error log file" value={diagnostics.errorFile} />
                </div>
                {diagnostics.stateJson != null ? (
                  <div id={`${prefix}-state-json-wrap`} className="border-t border-zinc-800/80 pt-2">
                    <div id={`${prefix}-state-json-label`} className="mb-1 text-[10px] font-medium text-zinc-500 uppercase">daemon.json</div>
                    <pre id={`${prefix}-state-json`} className="max-h-40 overflow-auto rounded bg-zinc-900/70 p-2 font-mono text-[10px] text-zinc-300">
                      {JSON.stringify(diagnostics.stateJson, null, 2)}
                    </pre>
                  </div>
                ) : null}
                {diagnostics.activeTurns.length > 0 ? (
                  <div id={`${prefix}-active-turns`} className="border-t border-zinc-800/80 pt-2">
                    <div id={`${prefix}-active-turns-label`} className="mb-1 text-[10px] font-medium text-zinc-500 uppercase">Active turns</div>
                    <ul id={`${prefix}-active-turns-list`} className="space-y-1 font-mono text-[11px] text-zinc-300">
                      {diagnostics.activeTurns.map((turn) => (
                        <li id={domId(`${prefix}-turn`, turn.turn)} key={turn.turn} className="truncate" title={`${turn.provider} · ${turn.chat} · ${turn.cwd}`}>
                          {turn.provider} · {turn.turn} · {turn.cwd}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : (
              <p id={`${prefix}-paths-loading`} className="border-t border-zinc-800 px-3 py-2 text-zinc-500">Loading diagnostics...</p>
            )}
          </details>
        </section>

        {/* Section 2: Drivers & CLI detection */}
        <section id={`${prefix}-drivers`} className="space-y-2 border-t border-zinc-800 pt-3">
          <h3 id={`${prefix}-drivers-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Provider drivers</h3>
          <div id={`${prefix}-drivers-list`} className="divide-y divide-zinc-800 overflow-hidden rounded-md border border-zinc-800 bg-zinc-950/60">
            {(diagnostics?.drivers ?? []).map((driver) => {
              const rowId = domId(`${prefix}-driver`, driver.provider);
              const modelsBusy = busy === `models:${driver.provider}`;
              const promptBusy = busy === `prompt:${driver.provider}`;
              return (
                <div id={rowId} key={driver.provider} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div id={`${rowId}-info`} className="min-w-0 flex-1">
                    <div id={`${rowId}-title-row`} className="flex flex-wrap items-center gap-2">
                      <span id={`${rowId}-name`} className="font-medium text-zinc-100">{builtinAgentLabel(driver.provider)}</span>
                      <span id={`${rowId}-scope`} className={cn("rounded px-1.5 py-px text-[10px]", driver.enabled ? "bg-sky-500/15 text-sky-300" : "bg-zinc-800 text-zinc-400")}>
                        {driver.enabled ? "Active" : "Test only"}
                      </span>
                      <span id={`${rowId}-cli-state`} className={cn("inline-flex items-center gap-1 text-[11px]", driver.cliFound ? "text-emerald-400" : "text-amber-300")}>
                        {driver.cliFound ? <CircleCheck id={`${rowId}-cli-icon`} size={11} /> : <CircleX id={`${rowId}-cli-icon`} size={11} />}
                        {driver.cliFound ? "CLI found" : "CLI missing"}
                      </span>
                    </div>
                    <p id={`${rowId}-path`} title={driver.cliPath ?? driver.note} className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                      {driver.cliPath ?? driver.note}
                    </p>
                  </div>
                  <div id={`${rowId}-actions`} className="flex shrink-0 items-center gap-1">
                    <Button id={`${rowId}-models`} size="xs" variant="ghost" type="button" disabled={busy !== null} onClick={() => void doTestModels(driver.provider)}>
                      {modelsBusy ? <Loader2 id={`${rowId}-models-spin`} size={11} className="animate-spin" /> : null}
                      Models
                    </Button>
                    <Button id={`${rowId}-test`} size="xs" variant="outline" type="button" disabled={busy !== null} onClick={() => void doTestPrompt(driver.provider, DEFAULT_PROMPT)}>
                      {promptBusy ? <Loader2 id={`${rowId}-test-spin`} size={11} className="animate-spin" /> : null}
                      Test
                    </Button>
                  </div>
                </div>
              );
            })}
            {diagnostics && diagnostics.drivers.length === 0 ? (
              <p id={`${prefix}-drivers-empty`} className="px-3 py-2 text-zinc-500">No drivers reported.</p>
            ) : null}
          </div>
        </section>

        {/* Section 3: Interactive Test Runner */}
        <section id={`${prefix}-runner`} className="space-y-2.5 border-t border-zinc-800 pt-3">
          <div id={`${prefix}-runner-header`} className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={`${prefix}-runner-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Interactive test runner</h3>
            <span id={`${prefix}-runner-cwd`} title={project ?? "Uses daemon scratch folder (test-cwd)"} className="max-w-full truncate font-mono text-[10px] text-zinc-500">
              cwd: {project ?? `${diagnostics?.home ?? "<daemon>"}\\test-cwd`}
            </span>
          </div>
          <div id={`${prefix}-runner-grid`} className="grid grid-cols-2 gap-2 @min-[580px]:grid-cols-5">
            <div id={`${prefix}-field-provider`} className="min-w-0">
              <label id={`${prefix}-label-provider`} htmlFor={`${prefix}-select-provider`} className="mb-1 block text-[10px] text-zinc-500 uppercase">Provider</label>
              <Combobox
                id={`${prefix}-select-provider`}
                value={provider}
                disabled={busy !== null}
                onValueChange={(next) => { setProviderPicked(true); setProvider(next); }}
                className="w-full"
              >
                {(diagnostics?.drivers ?? [
                  { provider: "codex" },
                  { provider: "claude" },
                  { provider: "copilot" },
                  { provider: "opencode" },
                  { provider: "antigravity" },
                  { provider: "grok-build" },
                  { provider: "pi" },
                ]).map((d) => (
                  <option id={`${prefix}-option-provider-${d.provider}`} key={d.provider} value={d.provider}>
                    {builtinAgentLabel(d.provider)}
                  </option>
                ))}
              </Combobox>
            </div>
            <div id={`${prefix}-field-access`} className="min-w-0">
              <label id={`${prefix}-label-access`} htmlFor={`${prefix}-select-access`} className="mb-1 block text-[10px] text-zinc-500 uppercase">Access</label>
              <Combobox
                id={`${prefix}-select-access`}
                value={access}
                disabled={busy !== null}
                onValueChange={(next) => setAccess(next === "read" ? "read" : "none")}
                className="w-full"
              >
                <option id={`${prefix}-option-access-none`} value="none">No tools (none)</option>
                <option id={`${prefix}-option-access-read`} value="read">Read only (read)</option>
              </Combobox>
            </div>
            <div id={`${prefix}-field-model`} className="min-w-0">
              <label id={`${prefix}-label-model`} htmlFor={`${prefix}-input-model`} className="mb-1 block text-[10px] text-zinc-500 uppercase">Model (optional)</label>
              <input
                id={`${prefix}-input-model`}
                value={model}
                disabled={busy !== null}
                spellCheck={false}
                placeholder="default"
                onChange={(event) => setModel(event.target.value)}
                className={cn(fieldClass, "font-mono")}
              />
            </div>
            <div id={`${prefix}-field-effort`} className="min-w-0">
              <label id={`${prefix}-label-effort`} htmlFor={`${prefix}-select-effort`} className="mb-1 block text-[10px] text-zinc-500 uppercase">Effort</label>
              <Combobox
                id={`${prefix}-select-effort`}
                value={effort}
                disabled={busy !== null}
                onValueChange={setEffort}
                className="w-full"
              >
                {EFFORTS.map((level) => (
                  <option id={`${prefix}-option-effort-${level || "default"}`} key={level || "default"} value={level}>
                    {level || "Default"}
                  </option>
                ))}
              </Combobox>
            </div>
            <div id={`${prefix}-field-timeout`} className="min-w-0">
              <label id={`${prefix}-label-timeout`} htmlFor={`${prefix}-input-timeout`} className="mb-1 block text-[10px] text-zinc-500 uppercase">Timeout (s)</label>
              <input
                id={`${prefix}-input-timeout`}
                type="number"
                min={5}
                max={180}
                value={timeoutSecs}
                disabled={busy !== null}
                onChange={(event) => setTimeoutSecs(Math.max(5, Math.min(180, Number(event.target.value) || 45)))}
                className={cn(fieldClass, "tabular-nums")}
              />
            </div>
          </div>
          <div id={`${prefix}-field-prompt`} className="min-w-0">
            <label id={`${prefix}-label-prompt`} htmlFor={`${prefix}-input-prompt`} className="mb-1 block text-[10px] text-zinc-500 uppercase">Test prompt</label>
            <input
              id={`${prefix}-input-prompt`}
              value={prompt}
              disabled={busy !== null}
              placeholder={DEFAULT_PROMPT}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void doTestPrompt();
                }
              }}
              className={fieldClass}
            />
          </div>
          <label id={`${prefix}-mcp-toggle`} className="inline-flex cursor-pointer select-none items-center gap-2 text-[11px] text-zinc-300">
            <input
              id={`${prefix}-checkbox-mcp`}
              type="checkbox"
              checked={includeMcp}
              disabled={busy !== null}
              onChange={(event) => setIncludeMcp(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-950 text-sky-500 focus:ring-sky-500"
            />
            <span id={`${prefix}-mcp-toggle-text`}>Include configured MCP servers in test prompt (validates ACP McpServer handshake)</span>
          </label>
          <div id={`${prefix}-runner-actions`} className="flex flex-wrap items-center gap-1.5">
            <Button id={`${prefix}-run-suite`} size="xs" variant="primary" type="button" disabled={busy !== null} onClick={() => void doFullSuite()}>
              {busy === "suite" ? <Loader2 id={`${prefix}-run-suite-spin`} size={12} className="animate-spin" /> : <FlaskConical id={`${prefix}-run-suite-icon`} size={12} />}
              Run Full Suite
            </Button>
            <Button id={`${prefix}-run-models`} size="xs" variant="outline" type="button" disabled={busy !== null} onClick={() => void doTestModels()}>
              {busy === `models:${provider}` ? <Loader2 id={`${prefix}-run-models-spin`} size={12} className="animate-spin" /> : null}
              Probe Models
            </Button>
            <Button id={`${prefix}-run-prompt`} size="xs" variant="outline" type="button" disabled={busy !== null} onClick={() => void doTestPrompt()}>
              {busy === `prompt:${provider}` ? <Loader2 id={`${prefix}-run-prompt-spin`} size={12} className="animate-spin" /> : <Play id={`${prefix}-run-prompt-icon`} size={11} />}
              Run Test Prompt
            </Button>
            <span id={`${prefix}-runner-note`} className="text-[10px] text-zinc-500">
              Runs unattended &amp; temporary; never saves to chat history or modifies files.
            </span>
          </div>
        </section>

        {/* Section 4: Results & Event Timeline */}
        <section id={`${prefix}-results`} className="space-y-2 border-t border-zinc-800 pt-3">
          <div id={`${prefix}-results-header`} className="flex items-center justify-between gap-2">
            <h3 id={`${prefix}-results-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
              Results &amp; event timeline ({results.length})
            </h3>
            <Button id={`${prefix}-results-clear`} size="xs" variant="ghost" type="button" disabled={results.length === 0} onClick={() => setResults([])}>
              Clear
            </Button>
          </div>
          {results.length === 0 ? (
            <p id={`${prefix}-results-empty`} className="rounded-md border border-dashed border-zinc-800 px-3 py-4 text-center text-zinc-500">
              Run Start / Connect, Ping, Probe Models, or Run Full Suite to inspect daemon responses and raw events.
            </p>
          ) : (
            <div id={`${prefix}-results-list`} className="space-y-2">
              {results.map((entry) => {
                const entryId = `${prefix}-result-${entry.id}`;
                return (
                  <article id={entryId} key={entry.id} className={cn("rounded-md border px-3 py-2", entry.ok ? "border-zinc-800 bg-zinc-950/60" : "border-red-900/60 bg-red-950/20")}>
                    <div id={`${entryId}-head`} className="flex flex-wrap items-center justify-between gap-2">
                      <div id={`${entryId}-title`} className="flex flex-wrap items-center gap-2">
                        <span id={`${entryId}-badge`} className={cn("inline-flex items-center gap-1 rounded px-1.5 py-px text-[10px] font-semibold uppercase", entry.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/20 text-red-300")}>
                          {entry.ok ? <CircleCheck id={`${entryId}-badge-icon`} size={10} /> : <CircleX id={`${entryId}-badge-icon`} size={10} />}
                          {entry.ok ? "Pass" : "Fail"}
                        </span>
                        <span id={`${entryId}-action`} className="font-mono font-medium text-zinc-200">{entry.action}</span>
                        {entry.provider ? <span id={`${entryId}-provider`} className="text-zinc-400">{builtinAgentLabel(entry.provider)}</span> : null}
                      </div>
                      <div id={`${entryId}-timings`} className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500 tabular-nums">
                        <span id={`${entryId}-duration`}>{entry.durationMs} ms</span>
                        {entry.connectMs != null ? <span id={`${entryId}-connect`}>conn {entry.connectMs} ms</span> : null}
                        {entry.firstEventMs != null ? <span id={`${entryId}-first`}>1st {entry.firstEventMs} ms</span> : null}
                        <span id={`${entryId}-time`}>{new Date(entry.at).toLocaleTimeString()}</span>
                      </div>
                    </div>
                    <p id={`${entryId}-summary`} className="mt-1 text-zinc-300">{entry.summary}</p>
                    {entry.error ? (
                      <pre id={`${entryId}-error`} className="mt-1.5 max-h-40 overflow-auto rounded bg-red-950/40 p-2 font-mono text-[11px] whitespace-pre-wrap break-all text-red-200">
                        {entry.error}
                      </pre>
                    ) : null}
                    {entry.reply ? (
                      <div id={`${entryId}-reply`} className="mt-1.5 rounded bg-zinc-900/70 px-2.5 py-1.5">
                        <div id={`${entryId}-reply-label`} className="text-[10px] font-medium text-zinc-500 uppercase">Reply</div>
                        <pre id={`${entryId}-reply-text`} className="mt-0.5 max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-words text-zinc-100">{entry.reply}</pre>
                      </div>
                    ) : null}
                    {entry.thought ? (
                      <details id={`${entryId}-thought`} className="mt-1.5">
                        <summary id={`${entryId}-thought-summary`} className="cursor-pointer text-[10px] text-zinc-500 hover:text-zinc-300">Thought output</summary>
                        <pre id={`${entryId}-thought-text`} className="mt-1 max-h-32 overflow-auto rounded bg-zinc-900/50 p-2 font-mono text-[10px] whitespace-pre-wrap text-zinc-400">{entry.thought}</pre>
                      </details>
                    ) : null}
                    {entry.data != null ? (
                      <details id={`${entryId}-data`} className="mt-1.5">
                        <summary id={`${entryId}-data-summary`} className="cursor-pointer text-[10px] text-zinc-500 hover:text-zinc-300">Raw response JSON</summary>
                        <pre id={`${entryId}-data-text`} className="mt-1 max-h-56 overflow-auto rounded bg-zinc-900/70 p-2 font-mono text-[10px] whitespace-pre-wrap break-all text-zinc-300">
                          {JSON.stringify(entry.data, null, 2)}
                        </pre>
                      </details>
                    ) : null}
                    {entry.events.length > 0 ? (
                      <details id={`${entryId}-events`} className="mt-1.5" open={!entry.ok}>
                        <summary id={`${entryId}-events-summary`} className="cursor-pointer text-[10px] text-zinc-500 hover:text-zinc-300">
                          Daemon events ({entry.events.length})
                        </summary>
                        <div id={`${entryId}-events-list`} className="mt-1 max-h-60 space-y-1 overflow-auto rounded bg-zinc-900/70 p-2 font-mono text-[10px]">
                          {entry.events.map((event, idx) => (
                            <div id={`${entryId}-event-${idx}`} key={`${event.seq ?? idx}-${idx}`} className="flex gap-2">
                              <span id={`${entryId}-event-${idx}-ms`} className="w-12 shrink-0 text-right tabular-nums text-zinc-500">+{event.elapsedMs}ms</span>
                              <span id={`${entryId}-event-${idx}-kind`} className={cn("w-16 shrink-0", event.kind === "finished" ? "text-emerald-400" : event.kind === "update" ? "text-sky-300" : "text-zinc-400")}>{event.kind}</span>
                              <span id={`${entryId}-event-${idx}-data`} className="min-w-0 flex-1 break-all whitespace-pre-wrap text-zinc-300">{JSON.stringify(event.data)}</span>
                            </div>
                          ))}
                        </div>
                      </details>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
