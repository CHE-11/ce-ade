import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  FileCode2,
  Globe,
  Loader2,
  Paperclip,
  Play,
  RefreshCw,
  ScrollText,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { DiscoveredTask, ValidationCheckStatus } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { formatDiagnosticsForAgent } from "../../lib/agent/diagnostics";
import { useProjectDiagnostics } from "../../lib/agent/diagnostics-store";
import { recommendValidationChecks, selectValidationChecks } from "../../lib/agent/validation-policy";
import { restartServers } from "../../lib/lsp/manager";
import { fileName, projectKey } from "../../lib/paths";
import { focusOrOpenBrowser } from "../../lib/browser-agent";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { useEditor, type BrowserEditorTab } from "../../lib/stores/editor";
import { useLsp } from "../../lib/stores/lsp";
import { useTasks, type TaskRunState } from "../../lib/stores/tasks";
import { loadValidationPrefs, useWorkspace } from "../../lib/stores/workspace";
import { messageOf, normalizePath } from "../../lib/tree";
import { runDiscoveredTask } from "../../lib/workbench-client";

import { openTaskConfiguration } from "../../lib/open-task-configuration";

export type WorkspaceDrawerTab = "checks" | "tasks" | "diagnostics" | "workspace";

type Props = {
  scope: string;
  project: string;
  agent: string;
  sessionName: string;
  open: boolean;
  tab: WorkspaceDrawerTab;
  onToggleOpen: (nextTab?: WorkspaceDrawerTab) => void;
  onTabChange: (tab: WorkspaceDrawerTab) => void;
};

function checkIcon(status: ValidationCheckStatus) {
  switch (status) {
    case "passed":
      return <CheckCircle2 size={12} className="shrink-0 text-emerald-400" />;
    case "failed":
      return <XCircle size={12} className="shrink-0 text-red-400" />;
    case "running":
      return <Loader2 size={12} className="shrink-0 animate-spin text-sky-400" />;
    case "timedOut":
    case "error":
    case "cancelled":
      return <AlertCircle size={12} className="shrink-0 text-amber-400" />;
    default:
      return <Activity size={12} className="shrink-0 text-zinc-500" />;
  }
}

export const AgentWorkspaceStrip = memo(function AgentWorkspaceStrip({
  scope,
  project,
  agent,
  sessionName,
  open,
  tab,
  onToggleOpen,
  onTabChange,
}: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const pKey = projectKey(project);
  const sKey = sessionKey(agent, sessionName);

  const profile = useWorkspace((state) => state.profiles[pKey]);
  const discovering = useWorkspace((state) => Boolean(state.loading[pKey]));
  const tasksFile = useTasks((state) => state.loaded[pKey]?.tasksFile);
  const hasYamlTasks = Boolean(profile?.taskConfigFile || tasksFile);
  const showAutomation = Boolean(profile) && !discovering && !hasYamlTasks;
  const storedPrefs = useWorkspace((state) => state.prefs[pKey]);
  const prefs = useMemo(
    () => storedPrefs ?? loadValidationPrefs(project, profile),
    [storedPrefs, project, profile],
  );
  const verification = useWorkspace((state) => {
    const result = state.verifications[sKey];
    return result?.project && projectKey(result.project) !== pKey ? undefined : result;
  });

  const diagnostics = useProjectDiagnostics(project);
  const errorCount = useMemo(() => diagnostics.filter((d) => d.severity === "error").length, [diagnostics]);
  const warningCount = useMemo(() => diagnostics.filter((d) => d.severity === "warning").length, [diagnostics]);

  const changedMap = useAgents((state) => state.states[sKey]?.changed);
  const editedSet = useMemo(
    () => new Set(Object.keys(changedMap ?? {}).map((p) => normalizePath(p).toLowerCase())),
    [changedMap],
  );
  const editedErrorCount = useMemo(
    () => diagnostics.filter((d) => d.severity === "error" && editedSet.has(normalizePath(d.path).toLowerCase())).length,
    [diagnostics, editedSet],
  );

  const runsByName = useTasks(
    useShallow((state) => {
      const prefix = `${pKey}\n`;
      const map: Record<string, TaskRunState> = {};
      for (const [k, run] of Object.entries(state.runs)) {
        if (k.startsWith(prefix)) {
          map[k.slice(prefix.length)] = run;
        }
      }
      return map;
    }),
  );

  const lspServers = useLsp(
    useShallow((state) => Object.values(state.servers).filter((srv) => projectKey(srv.project) === pKey)),
  );

  const [startingTask, setStartingTask] = useState<string | null>(null);

  const activeRuns = useMemo(
    () =>
      Object.entries(runsByName)
        .filter(([, run]) => run.running)
        .map(([name, run]) => ({ name, run })),
    [runsByName],
  );
  const detectedUrls = useMemo(() => {
    const out: Array<{ url: string; task: string }> = [];
    for (const item of activeRuns) {
      for (const url of item.run.urls) {
        if (!out.some((u) => u.url === url)) out.push({ url, task: item.name });
      }
    }
    return out;
  }, [activeRuns]);

  const openBrowsers = useEditor(
    useShallow((state) =>
      Object.values(state.tabs).filter((tab): tab is BrowserEditorTab => tab.kind === "browser" && Boolean(tab.url)),
    ),
  );

  const attachBrowserTab = (url: string, title = "") => {
    useAgents.getState().addPageContext(
      {
        url,
        title,
        selector: "body",
        name: title.trim() || url.replace(/^https?:\/\//, ""),
        role: "page",
        text: "",
        html: "",
      },
      { agent, session: sessionName },
    );
  };

  const validationTasks = useMemo(
    () => (profile?.tasks ?? []).filter((t) => !t.persistent && (t.category === "validate" || t.category === "test" || t.inBeforeTurnComplete)),
    [profile?.tasks],
  );
  const recommendations = useMemo(() => new Set(profile ? recommendValidationChecks(profile, [...editedSet]).map(c => c.id) : []), [profile, editedSet]);
  const selectedIds = useMemo(() => {
    if (!profile) return new Set<string>();
    if (prefs.selectedCheckIds == null) return recommendations;
    return new Set(selectValidationChecks(profile, [], prefs.selectedCheckIds).map((c) => c.id));
  }, [prefs.selectedCheckIds, profile, recommendations]);

  const toggleCheckSelection = (taskId: string) => {
    if (!profile) return;
    const next = new Set(selectedIds);
    if (next.has(taskId)) next.delete(taskId);
    else next.add(taskId);
    useWorkspace.getState().setPrefs(project, { selectedCheckIds: [...next] });
  };

  const launchTask = async (task: DiscoveredTask) => {
    setStartingTask(task.id);
    try {
      if (task.source === "ce-ade") {
        await useTasks.getState().run(project, task.name);
      } else {
        await runDiscoveredTask(project, task.name, task.command, task.cwd, task.persistent);
      }
      await useTasks.getState().load(project);
    } catch (caught) {
      useAgents.getState().showNotice(messageOf(caught));
    } finally {
      setStartingTask(null);
    }
  };

  const openOrFocusTab = (target: WorkspaceDrawerTab) => {
    if (open && tab === target) {
      onToggleOpen();
    } else {
      onTabChange(target);
      if (!open) onToggleOpen(target);
    }
  };

  const sendDiagnosticsToAgent = () => {
    const errors = diagnostics.filter((d) => d.severity === "error");
    const list = errors.length > 0 ? errors : diagnostics;
    if (list.length === 0) return;
    const prompt = `Fix these editor diagnostics in the workspace:\n\n${formatDiagnosticsForAgent(list, 25)}`;
    useAgents.getState().send(prompt, { agent, session: sessionName, workMode: "agent" });
  };

  const isRunningValidation = verification?.status === "running";
  const usingRecommendations = Boolean(profile && !profile.hooks.configured && prefs.selectedCheckIds === null);

  const verificationLabel = verification?.status === "running"
    ? "Validating…"
    : verification?.status === "verified"
      ? "Verified"
      : verification?.status === "failed"
        ? "Checks failed"
        : verification?.status === "inconclusive"
          ? "Inconclusive"
          : verification?.status === "cancelled"
            ? "Cancelled"
            : selectedIds.size > 0
              ? usingRecommendations
                ? `${selectedIds.size} recommended`
                : `${selectedIds.size} selected`
              : validationTasks.length ? "None selected" : "No checks";

  const verificationTone = verification?.status === "running"
    ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
    : verification?.status === "verified"
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
      : verification?.status === "failed"
        ? "border-red-500/40 bg-red-500/10 text-red-300"
        : verification?.status === "inconclusive" || verification?.status === "cancelled"
          ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
          : "border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-zinc-200";

  return (
    <div id={sid("agent-workspace-strip")} className="shrink-0 border-b border-zinc-800 bg-zinc-950/60">
      <div id={sid("agent-workspace-bar")} className="flex min-h-8 flex-wrap items-center gap-1 px-2 py-1 text-[11px]">
        <button
          id={sid("agent-ws-stack-pill")}
          type="button"
          onClick={() => openOrFocusTab("workspace")}
          title={profile ? `${profile.frameworks.join(", ") || "Workspace"} (${profile.packageManager ?? "detected"})` : "Inspect workspace configuration"}
          className={cn(
            "flex h-5 items-center gap-1 rounded border px-1.5 transition-colors",
            open && tab === "workspace"
              ? "border-zinc-600 bg-zinc-800 text-zinc-100"
              : "border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
          )}
        >
          {discovering ? <Loader2 size={10} className="animate-spin text-sky-400" /> : <Cpu size={10} className="text-zinc-500" />}
          <span className="max-w-36 truncate font-medium">
            {profile?.packageManager ?? "ade"}
            {profile?.frameworks.length ? ` · ${profile.frameworks.slice(0, 2).join(" · ")}` : ""}
          </span>
        </button>

        {activeRuns.slice(0, 2).map(({ name, run }) => (
          <button
            key={name}
            id={sid(`agent-ws-server-${name.replace(/[^\w-]+/g, "_")}`)}
            type="button"
            onClick={() => useTasks.getState().show(project, name)}
            title={`Reveal terminal for ${name} (${run.state})`}
            className="flex h-5 items-center gap-1 rounded border border-zinc-800 bg-zinc-900/80 px-1.5 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800"
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                run.ready ? "bg-emerald-400" : run.error ? "bg-red-400" : "animate-pulse bg-sky-400",
              )}
            />
            <span className="max-w-24 truncate">{name}</span>
          </button>
        ))}

        {detectedUrls.slice(0, 2).map(({ url, task }) => {
          const matchingTab = openBrowsers.find((tab) => tab.url.replace(/\/+$/, "") === url.replace(/\/+$/, ""));
          return (
            <div key={url} className="flex items-center">
              <button
                id={sid(`agent-ws-url-${url.replace(/[^\w-]+/g, "_")}`)}
                type="button"
                onClick={() => focusOrOpenBrowser(url)}
                title={matchingTab ? `Focus ${url} in editor browser` : `Open ${url} (from ${task}) in editor browser`}
                className={cn(
                  "flex h-5 items-center gap-1 border border-sky-500/30 bg-sky-500/10 px-1.5 font-mono text-[10px] text-sky-300 hover:bg-sky-500/20",
                  matchingTab ? "rounded-l" : "rounded",
                )}
              >
                <Globe size={10} />
                <span className="max-w-32 truncate">{url.replace(/^https?:\/\//, "")}</span>
              </button>
              {matchingTab ? (
                <button
                  id={sid(`agent-ws-attach-url-${url.replace(/[^\w-]+/g, "_")}`)}
                  type="button"
                  onClick={() => attachBrowserTab(matchingTab.url, matchingTab.title)}
                  title={`Attach ${matchingTab.url} to this chat`}
                  aria-label={`Attach ${matchingTab.url} to this chat`}
                  className="flex h-5 items-center justify-center rounded-r border border-l-0 border-sky-500/30 bg-sky-500/10 px-1 text-sky-300 hover:bg-sky-500/20"
                >
                  <Paperclip size={9} />
                </button>
              ) : null}
            </div>
          );
        })}

        {openBrowsers
          .filter((tab) => !detectedUrls.some((d) => d.url.replace(/\/+$/, "") === tab.url.replace(/\/+$/, "")))
          .slice(0, 2)
          .map((tab) => (
            <div key={tab.id} className="flex items-center">
              <button
                id={sid(`agent-ws-browser-${tab.key}`)}
                type="button"
                onClick={() => focusOrOpenBrowser(tab.url)}
                title={`Focus browser tab: ${tab.title || tab.url}`}
                className="flex h-5 items-center gap-1 rounded-l border border-zinc-700/80 bg-zinc-900/90 px-1.5 font-mono text-[10px] text-zinc-300 hover:border-zinc-600 hover:bg-zinc-800"
              >
                <Globe size={10} className="text-sky-400" />
                <span className="max-w-32 truncate">{tab.url.replace(/^https?:\/\//, "")}</span>
              </button>
              <button
                id={sid(`agent-ws-attach-browser-${tab.key}`)}
                type="button"
                onClick={() => attachBrowserTab(tab.url, tab.title)}
                title={`Attach ${tab.url} to this chat`}
                aria-label={`Attach ${tab.url} to this chat`}
                className="flex h-5 items-center justify-center rounded-r border border-l-0 border-zinc-700/80 bg-zinc-900/90 px-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <Paperclip size={9} />
              </button>
            </div>
          ))}

        <div className="flex-1" />

        <button
          id={sid("agent-ws-diag-pill")}
          type="button"
          onClick={() => openOrFocusTab("diagnostics")}
          title={`${errorCount} errors, ${warningCount} warnings across LSP & editor`}
          className={cn(
            "flex h-5 items-center gap-1 rounded border px-1.5 tabular-nums transition-colors",
            errorCount > 0
              ? "border-red-500/35 bg-red-500/10 text-red-300 hover:bg-red-500/15"
              : warningCount > 0
                ? "border-amber-500/25 bg-amber-500/5 text-amber-300 hover:bg-amber-500/10"
                : "border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-zinc-200",
          )}
        >
          {errorCount > 0 ? <AlertCircle size={10} /> : <CheckCircle2 size={10} className="text-emerald-400" />}
          <span>{errorCount}</span>
          {editedErrorCount > 0 ? (
            <span className="rounded bg-red-500/20 px-1 text-[9.5px] text-red-200">
              {editedErrorCount} edited
            </span>
          ) : null}
        </button>

        <div className="flex items-center gap-0.5">
          <button
            id={sid("agent-ws-checks-pill")}
            type="button"
            onClick={() => openOrFocusTab("checks")}
            title="Review recommended checks, selections and execution results"
            className={cn("flex h-5 items-center gap-1 rounded-l border px-1.5 transition-colors", verificationTone)}
          >
            {isRunningValidation ? <Loader2 size={10} className="animate-spin" /> : <ShieldCheck size={10} />}
            <span className="max-w-28 truncate">{verificationLabel}</span>
          </button>
          <button
            id={sid("agent-ws-run-checks")}
            type="button"
            disabled={selectedIds.size === 0 && !isRunningValidation}
            onClick={() => {
              if (isRunningValidation) void useWorkspace.getState().cancelChecks(sKey);
              else void useWorkspace.getState().runChecks(project, sKey, { editedFiles: [...editedSet], checkIds: [...selectedIds] });
            }}
            title={isRunningValidation ? "Cancel running validation checks" : "Run deterministic validation checks now"}
            aria-label={isRunningValidation ? "Cancel validation" : "Run validation checks"}
            className="flex h-5 items-center justify-center rounded-r border border-l-0 border-zinc-800 bg-zinc-900/80 px-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40"
          >
            {isRunningValidation ? <Square size={9} fill="currentColor" /> : <Play size={9} fill="currentColor" />}
          </button>
        </div>

        <button
          id={sid("agent-ws-drawer-toggle")}
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse workspace cockpit" : "Expand workspace cockpit"}
          onClick={() => onToggleOpen()}
          className="flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>

      {open ? (
        <div id={sid("agent-workspace-drawer")} className="flex max-h-72 flex-col border-t border-zinc-800/80 bg-zinc-950/90 text-xs">
          <div id={sid("agent-ws-tabs")} className="flex items-center gap-1 border-b border-zinc-800/80 px-2 py-1">
            {(
              [
                { id: "checks", label: "Checks", count: selectedIds.size },
                { id: "tasks", label: "Tasks & Servers", count: activeRuns.length || undefined },
                { id: "diagnostics", label: "Diagnostics", count: errorCount || undefined },
                { id: "workspace", label: "Workspace", count: undefined },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                id={sid(`agent-ws-tab-${item.id}`)}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={cn(
                  "flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition-colors",
                  tab === item.id
                    ? "bg-zinc-800 font-medium text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
                )}
              >
                <span>{item.label}</span>
                {item.count != null && item.count > 0 ? (
                  <span className="rounded bg-zinc-900 px-1 text-[10px] text-zinc-300 tabular-nums">{item.count}</span>
                ) : null}
              </button>
            ))}
            <div className="flex-1" />
            <button
              id={sid("agent-ws-refresh")}
              type="button"
              onClick={() => {
                void useWorkspace.getState().discover(project, true);
                void useTasks.getState().load(project);
              }}
              title="Re-scan workspace configuration and tasks"
              className="flex size-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RefreshCw size={11} className={discovering ? "animate-spin" : ""} />
            </button>
          </div>

          <div id={sid("agent-ws-tab-body")} className="min-h-0 flex-1 overflow-y-auto p-2">
            {tab === "checks" ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2 rounded border border-zinc-800/80 bg-zinc-900/50 px-2 py-1.5 text-[11px]">
                  {showAutomation ? (
                    <>
                  <label className="flex cursor-pointer items-center gap-1.5 text-zinc-300">
                    <input
                      id={sid("agent-ws-auto-validate")}
                      type="checkbox"
                      checked={prefs.autoValidate}
                      onChange={(e) => useWorkspace.getState().setPrefs(project, { autoValidate: e.target.checked })}
                      className="accent-sky-500"
                    />
                    <span>Auto-validate edits</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-zinc-300" title="Automatically send failed check diagnostics back to the agent within retry budget">
                    <input
                      id={sid("agent-ws-auto-fix")}
                      type="checkbox"
                      checked={prefs.autoFix}
                      onChange={(e) => useWorkspace.getState().setPrefs(project, { autoFix: e.target.checked })}
                      className="accent-sky-500"
                    />
                    <span>Auto-fix loop</span>
                  </label>
                  <label className="flex items-center gap-1 text-zinc-400">
                    <span>Retries</span>
                    <select
                      id={sid("agent-ws-retries")}
                      value={prefs.maxRetries}
                      onChange={(e) => useWorkspace.getState().setPrefs(project, { maxRetries: Number(e.target.value) })}
                      className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-[11px] text-zinc-200 outline-none"
                    >
                      {[0, 1, 2, 3, 5].map((n) => (
                        <option key={n} value={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                    </>
                  ) : null}
                  <div className="flex-1" />
                  <button
                    id={sid("agent-ws-edit-tasks")}
                    type="button"
                    title={profile?.taskConfigFile ? `Edit ${profile.taskConfigFile}` : "Edit Tasks"}
                    onClick={() => void openTaskConfiguration(project)}
                    className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white"
                  >
                    <FileCode2 size={11} />
                    <span id={sid("agent-ws-edit-tasks-label")}>Edit Tasks</span>
                  </button>
                  <button
                    id={sid("agent-ws-run-all-checks")}
                    type="button"
                    disabled={selectedIds.size === 0 && !isRunningValidation}
                    onClick={() => {
                      if (isRunningValidation) void useWorkspace.getState().cancelChecks(sKey);
                      else void useWorkspace.getState().runChecks(project, sKey, { editedFiles: [...editedSet], checkIds: [...selectedIds] });
                    }}
                    className="flex items-center gap-1 rounded bg-sky-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    {isRunningValidation ? <Square size={10} fill="currentColor" /> : <Play size={10} fill="currentColor" />}
                    <span>{isRunningValidation ? "Cancel" : "Run checks"}</span>
                  </button>
                </div>

                {profile?.warnings.map((warning, i) => <p id={sid("agent-ws-warning-" + i)} key={i} className="text-xs text-amber-400">{warning}</p>)}
                {validationTasks.length === 0 ? (
                  <p className="py-2 text-center text-[11px] text-zinc-500">
                    {discovering ? "Looking for checks…" : "No checks discovered. Use Edit Tasks to define a test or validation task."}
                  </p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {profile && !profile.hooks.configured && recommendations.size > 0 ? (
                      <p id={sid("agent-ws-recommendations")} className="px-2 py-1 text-[11px] text-zinc-400">
                        Recommended checks are inferred from this project. Select checks to run together or run one individually.
                      </p>
                    ) : null}
                    {validationTasks.map((task) => {
                      const checked = selectedIds.has(task.id);
                      const recommended = !profile?.hooks.configured && recommendations.has(task.id);
                      const lastResult = verification?.checks.find((c) => c.id === task.id && c.command === task.command && c.cwd === task.cwd);
                      return (
                        <div
                          key={task.id}
                          className="flex items-center gap-2 rounded border border-zinc-800/70 bg-zinc-900/40 px-2 py-1 text-[11px]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCheckSelection(task.id)}
                            aria-label={`Include ${task.name} in validation`}
                            className="accent-sky-500"
                          />
                          {lastResult ? (
                            <span id={sid(`agent-ws-check-status-${task.id}`)} className="flex shrink-0 items-center gap-1 text-[10px] text-zinc-400" title={lastResult.summary}>
                              {checkIcon(lastResult.status)}
                              {lastResult.status === "timedOut" ? "Timed out" : lastResult.status}
                            </span>
                          ) : <Wrench size={11} className="shrink-0 text-zinc-500" />}
                          {recommended ? (
                            <span id={sid(`agent-ws-recommended-${task.id}`)} className="rounded bg-sky-500/10 px-1 text-[10px] text-sky-300">Recommended</span>
                          ) : null}
                          <span className="font-medium text-zinc-200">{task.name}</span>
                          <span className="rounded bg-zinc-800 px-1 py-0.2 text-[9.5px] text-zinc-400">{task.source}</span>
                          {task.filePatterns.length > 0 ? (
                            <span className="truncate font-mono text-[10px] text-zinc-500" title={task.filePatterns.join(", ")}>
                              {task.filePatterns.slice(0, 2).join(", ")}
                            </span>
                          ) : null}
                          <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-zinc-500" title={task.command}>
                            {task.command}
                          </code>
                          {lastResult && lastResult.durationMs > 0 ? (
                            <span className="shrink-0 text-[10px] text-zinc-500 tabular-nums">
                              {(lastResult.durationMs / 1000).toFixed(1)}s
                            </span>
                          ) : null}
                          <button
                            type="button"
                            disabled={isRunningValidation}
                            onClick={() => void useWorkspace.getState().runChecks(project, sKey, { checkIds: [task.id] })}
                            title={`Run ${task.name}`}
                            className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
                          >
                            <Play size={10} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}

            {tab === "tasks" ? (
              <div className="flex flex-col gap-1">
                {(profile?.tasks ?? []).length === 0 ? (
                  <p className="py-2 text-center text-[11px] text-zinc-500">No tasks or dev servers discovered.</p>
                ) : (
                  [...(profile?.tasks ?? [])]
                    .sort((a, b) => Number(b.persistent) - Number(a.persistent) || a.name.localeCompare(b.name))
                    .map((task) => {
                      const run = runsByName[task.name];
                      const active = Boolean(run?.running);
                      const urls = active ? run?.urls ?? [] : [];
                      const phase = run?.state ?? "idle";
                      const transitioning = phase === "starting" || phase === "stopping" || phase === "restarting";
                      return (
                        <div
                          key={task.id}
                          className="flex flex-wrap items-center gap-1.5 rounded border border-zinc-800/70 bg-zinc-900/40 px-2 py-1 text-[11px]"
                        >
                          {task.persistent ? (
                            <Server size={11} className={active ? (run?.ready ? "text-emerald-400" : "text-sky-400") : "text-zinc-500"} />
                          ) : (
                            <Terminal size={11} className={active ? "text-sky-400" : "text-zinc-500"} />
                          )}
                          <span className="font-medium text-zinc-200">{task.name}</span>
                          <span className="rounded bg-zinc-800 px-1 text-[9.5px] text-zinc-400">{task.source}</span>
                          {run && phase !== "idle" ? (
                            <span
                              id={sid(`agent-ws-task-status-${task.id}`)}
                              title={run.error ?? (run.exitCode == null ? phase : `Exit code ${run.exitCode}`)}
                              className={cn("shrink-0 text-[10px]", phase === "failed" ? "text-red-300" : phase === "ready" ? "text-emerald-300" : "text-zinc-400")}
                            >
                              {phase}
                            </span>
                          ) : null}
                          {task.persistent ? (
                            <span className="rounded bg-violet-500/10 px-1 text-[9.5px] text-violet-300">server</span>
                          ) : null}
                          <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-zinc-500" title={task.command}>
                            {task.command}
                          </code>
                          {urls.map((url) => (
                            <button
                              key={url}
                              type="button"
                              onClick={() => focusOrOpenBrowser(url)}
                              className="flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-sky-500/25"
                            >
                              <ExternalLink size={9} />
                              {url.replace(/^https?:\/\//, "")}
                            </button>
                          ))}
                          {active ? (
                            <>
                              <button
                                type="button"
                                onClick={() => useTasks.getState().show(project, task.name)}
                                title="Show terminal"
                                className="rounded px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800"
                              >
                                Terminal
                              </button>
                              <button
                                type="button"
                                onClick={() => void useTasks.getState().stop(project, task.name)}
                                title="Stop task"
                                className="flex size-5 items-center justify-center rounded text-red-300 hover:bg-zinc-800"
                              >
                                <Square size={10} fill="currentColor" />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={startingTask === task.id || transitioning}
                              onClick={() => void launchTask(task)}
                              title={`Start ${task.name}`}
                              className="flex size-5 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40"
                            >
                              {startingTask === task.id ? <Loader2 size={10} className="animate-spin" /> : <Play size={10} />}
                            </button>
                          )}
                        </div>
                      );
                    })
                )}
              </div>
            ) : null}

            {tab === "diagnostics" ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-zinc-400">
                    {diagnostics.length === 0
                      ? "No active LSP or editor diagnostics."
                      : `${errorCount} ${errorCount === 1 ? "error" : "errors"}, ${warningCount} ${warningCount === 1 ? "warning" : "warnings"}`}
                  </span>
                  {diagnostics.length > 0 ? (
                    <button
                      id={sid("agent-ws-fix-diagnostics")}
                      type="button"
                      onClick={sendDiagnosticsToAgent}
                      className="flex items-center gap-1 rounded bg-sky-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-sky-500"
                    >
                      <Sparkles size={10} />
                      <span>Fix with agent</span>
                    </button>
                  ) : null}
                </div>
                {diagnostics.slice(0, 40).map((diag, idx) => {
                  const isEdited = editedSet.has(normalizePath(diag.path).toLowerCase());
                  return (
                    <button
                      key={`${diag.path}:${diag.line}:${diag.column}:${idx}`}
                      type="button"
                      onClick={() => useEditor.getState().openFile(diag.path, { line: diag.line, column: diag.column })}
                      className="flex w-full items-start gap-2 rounded border border-zinc-800/70 bg-zinc-900/40 px-2 py-1 text-left text-[11px] hover:bg-zinc-800/70"
                    >
                      <AlertCircle size={12} className={cn("mt-0.5 shrink-0", diag.severity === "error" ? "text-red-400" : "text-amber-400")} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-mono text-[10.5px] text-sky-300">
                            {fileName(diag.path)}:{diag.line}:{diag.column}
                          </span>
                          {isEdited ? (
                            <span className="rounded bg-amber-500/15 px-1 text-[9.5px] text-amber-300">edited</span>
                          ) : null}
                          {diag.source ? <span className="text-[10px] text-zinc-500">{diag.source}</span> : null}
                        </div>
                        <p className="truncate text-zinc-300" title={diag.message}>
                          {diag.message}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {tab === "workspace" ? (
              <div className="flex flex-col gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-zinc-500">Stack:</span>
                  {profile?.packageManager ? (
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-zinc-200">{profile.packageManager}</span>
                  ) : null}
                  {(profile?.frameworks ?? []).map((fw) => (
                    <span key={fw} className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-zinc-300">{fw}</span>
                  ))}
                  {profile?.packages.length ? (
                    <span className="text-zinc-500">· {profile.packages.length} packages</span>
                  ) : null}
                </div>

                {profile?.ruleFiles.length ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-zinc-500">Rules:</span>
                    {profile.ruleFiles.map((file) => (
                      <button
                        key={file}
                        type="button"
                        onClick={() => useEditor.getState().openFile(file)}
                        className="flex items-center gap-1 rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 hover:bg-zinc-800 hover:text-white"
                      >
                        <ScrollText size={10} className="text-zinc-500" />
                        {file}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="flex flex-col gap-1">
                  <span className="text-zinc-500">Language servers:</span>
                  {lspServers.length === 0 ? (
                    <span className="text-zinc-500">Open a source file in the editor to start its LSP server.</span>
                  ) : (
                    lspServers.map((srv) => (
                      <div key={srv.key} className="flex items-center gap-2 rounded border border-zinc-800/70 bg-zinc-900/40 px-2 py-1">
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            srv.state === "ready" ? "bg-emerald-400" : srv.state === "starting" ? "animate-pulse bg-sky-400" : "bg-amber-400",
                          )}
                        />
                        <span className="font-medium text-zinc-200">{srv.label}</span>
                        <span className="text-zinc-500">{srv.progress || srv.message || srv.state}</span>
                        <div className="flex-1" />
                        <button
                          type="button"
                          onClick={() => void restartServers(project, srv.serverId)}
                          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          <RefreshCw size={10} />
                          Restart
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
});
