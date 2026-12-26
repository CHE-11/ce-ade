import { listen } from "@tauri-apps/api/event";
import { Check, CircleCheck, CircleX, Copy, FlaskConical, Loader2, Play, Square } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { CompatMatrixCaseResult, CompatMatrixProgress, CompatMatrixResult } from "../../../../../types/agents";
import { cancelAgentServiceMatrix, testAgentServiceMatrix } from "../../../lib/agent-client";
import { builtinAgentLabel, DAEMON_AGENTS } from "../../../lib/agent-models";
import { AGENT_PERMISSIONS } from "../../../lib/agent-security";
import { WORK_MODES } from "../../../lib/agent-work-modes";
import { cn } from "../../../lib/cn";
import {
  COMPAT_TIMEOUT_SECS,
  compatCaseKey,
  compatCaseLabel,
  compatMatrixCases,
  formatCompatReport,
} from "../../../lib/compat-matrix";
import { messageOf } from "../../../lib/tree";
import { Button } from "../../Button";

type CellState = "idle" | "running" | "pass" | "fail" | "skip";

function cellState(result: CompatMatrixCaseResult | undefined, runningKey: string | null, key: string): CellState {
  if (result?.skipped) return "skip";
  if (result?.ok) return "pass";
  if (result) return "fail";
  if (runningKey === key) return "running";
  return "idle";
}

function cellClass(state: CellState) {
  if (state === "pass") return "bg-emerald-500/20 text-emerald-300";
  if (state === "fail") return "bg-red-500/20 text-red-300";
  if (state === "skip") return "bg-zinc-800 text-zinc-500";
  if (state === "running") return "bg-sky-500/20 text-sky-300";
  return "bg-zinc-900 text-zinc-600";
}

export function CompatMatrixPanelView({ scope, project, disabled }: {
  scope: string;
  project: string | null;
  disabled?: boolean;
}) {
  const prefix = `${scope}compat-matrix`;
  const cases = useMemo(() => compatMatrixCases(), []);
  const [timeoutSecs, setTimeoutSecs] = useState(COMPAT_TIMEOUT_SECS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<CompatMatrixProgress | null>(null);
  const [result, setResult] = useState<CompatMatrixResult | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stop: (() => void) | undefined;
    void listen<CompatMatrixProgress>("compat-matrix", (event) => setProgress(event.payload)).then((unlisten) => {
      stop = unlisten;
    });
    return () => stop?.();
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const byKey = useMemo(() => {
    const map = new Map<string, CompatMatrixCaseResult>();
    for (const row of result?.cases ?? []) map.set(compatCaseKey(row.provider, row.workMode, row.permissionMode), row);
    if (progress?.latest) map.set(compatCaseKey(progress.latest.provider, progress.latest.workMode, progress.latest.permissionMode), progress.latest);
    return map;
  }, [progress?.latest, result?.cases]);

  const runningKey = progress?.current
    ? compatCaseKey(progress.current.provider, progress.current.workMode, progress.current.permissionMode)
    : null;

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    setProgress({
      running: true,
      cancelled: false,
      done: 0,
      total: cases.length,
      passed: 0,
      failed: 0,
      skipped: 0,
      current: null,
      latest: null,
    });
    try {
      const next = await testAgentServiceMatrix({ cwd: project, timeoutSecs, cases });
      setResult(next);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    try {
      await cancelAgentServiceMatrix();
    } catch (caught) {
      setError(messageOf(caught));
    }
  }

  const summary = result?.summary
    ?? (progress ? `${progress.done} / ${progress.total} · ${progress.passed} passed · ${progress.failed} failed · ${progress.skipped} skipped` : `${cases.length} combinations`);
  const failures = (result?.cases ?? []).filter((row) => !row.ok && !row.skipped);

  return (
    <section id={prefix} className="space-y-2.5 border-t border-zinc-800 pt-3">
      <div id={`${prefix}-header`} className="flex flex-wrap items-center justify-between gap-2">
        <div id={`${prefix}-title-group`} className="min-w-0">
          <h3 id={`${prefix}-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Compatibility matrix</h3>
          <p id={`${prefix}-hint`} className="mt-0.5 text-[11px] text-zinc-500">
            One run checks every provider, chat mode and security level. Plan and Ask still run as Read Only.
          </p>
        </div>
        <div id={`${prefix}-actions`} className="flex flex-wrap items-center gap-1.5">
          <label id={`${prefix}-timeout-label`} htmlFor={`${prefix}-timeout`} className="text-[10px] text-zinc-500 uppercase">Timeout (s)</label>
          <input
            id={`${prefix}-timeout`}
            type="number"
            min={15}
            max={180}
            value={timeoutSecs}
            disabled={busy || disabled}
            onChange={(event) => setTimeoutSecs(Math.max(15, Math.min(180, Number(event.target.value) || COMPAT_TIMEOUT_SECS)))}
            className="h-7 w-16 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs tabular-nums text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
          />
          <Button id={`${prefix}-run`} size="xs" variant="primary" type="button" disabled={busy || disabled} onClick={() => void run()}>
            {busy ? <Loader2 id={`${prefix}-run-spin`} size={12} className="animate-spin" /> : <Play id={`${prefix}-run-icon`} size={11} />}
            Test all combinations
          </Button>
          <Button id={`${prefix}-stop`} size="xs" variant="ghost" type="button" disabled={!busy} onClick={() => void stop()}>
            <Square id={`${prefix}-stop-icon`} size={11} />
            Stop
          </Button>
          <Button
            id={`${prefix}-copy`}
            size="xs"
            variant="ghost"
            type="button"
            disabled={!result}
            onClick={() => {
              if (!result) return;
              void navigator.clipboard?.writeText(formatCompatReport(result.cases, result.summary)).then(() => setCopied(true));
            }}
          >
            {copied ? <Check id={`${prefix}-copy-icon`} size={12} className="text-emerald-400" /> : <Copy id={`${prefix}-copy-icon`} size={12} />}
            {copied ? "Copied" : "Copy matrix"}
          </Button>
        </div>
      </div>

      {error ? (
        <div id={`${prefix}-error`} role="alert" className="rounded-md border border-red-900/70 bg-red-950/30 px-3 py-2 text-red-200 whitespace-pre-wrap">
          {error}
        </div>
      ) : null}

      <div id={`${prefix}-status`} className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
        <FlaskConical id={`${prefix}-status-icon`} size={12} className="text-sky-400" />
        <span id={`${prefix}-status-text`}>{summary}</span>
        {progress?.current ? (
          <span id={`${prefix}-current`} className="truncate text-zinc-300">
            Running {compatCaseLabel(progress.current)}
          </span>
        ) : null}
      </div>

      <div id={`${prefix}-grid-wrap`} className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950/60">
        <table id={`${prefix}-grid`} className="min-w-full border-collapse text-[10px]">
          <thead id={`${prefix}-grid-head`}>
            <tr id={`${prefix}-grid-head-row`}>
              <th id={`${prefix}-grid-corner`} className="sticky left-0 bg-zinc-950 px-2 py-1.5 text-left font-medium text-zinc-500">Provider</th>
              {WORK_MODES.map((mode) => (
                <th id={`${prefix}-grid-mode-${mode.id}`} key={mode.id} colSpan={AGENT_PERMISSIONS.length} className="border-l border-zinc-800 px-1 py-1.5 text-center font-medium text-zinc-400">
                  {mode.label}
                </th>
              ))}
            </tr>
            <tr id={`${prefix}-grid-perm-row`}>
              <th id={`${prefix}-grid-perm-corner`} className="sticky left-0 bg-zinc-950 px-2 py-1" />
              {WORK_MODES.map((mode) => AGENT_PERMISSIONS.map((permission) => (
                <th
                  id={`${prefix}-grid-perm-${mode.id}-${permission.mode}`}
                  key={`${mode.id}-${permission.mode}`}
                  title={`${mode.label} · ${permission.label}`}
                  className="border-l border-zinc-900 px-1 py-1 font-medium text-zinc-600"
                >
                  {permission.label.split(" ")[0]}
                </th>
              )))}
            </tr>
          </thead>
          <tbody id={`${prefix}-grid-body`}>
            {DAEMON_AGENTS.map((provider) => (
              <tr id={`${prefix}-grid-row-${provider}`} key={provider}>
                <th id={`${prefix}-grid-provider-${provider}`} className="sticky left-0 bg-zinc-950 px-2 py-1 text-left font-medium text-zinc-200">
                  {builtinAgentLabel(provider)}
                </th>
                {WORK_MODES.map((mode) => AGENT_PERMISSIONS.map((permission) => {
                  const key = compatCaseKey(provider, mode.id, permission.mode);
                  const state = cellState(byKey.get(key), runningKey, key);
                  const row = byKey.get(key);
                  return (
                    <td id={`${prefix}-grid-cell-${provider}-${mode.id}-${permission.mode}`} key={key} className="border-l border-zinc-900 px-0.5 py-0.5">
                      <span
                        id={`${prefix}-grid-mark-${provider}-${mode.id}-${permission.mode}`}
                        title={row ? `${compatCaseLabel(row)} · ${row.summary}` : `${builtinAgentLabel(provider)} · ${mode.label} · ${permission.label}`}
                        className={cn("flex h-5 min-w-5 items-center justify-center rounded", cellClass(state))}
                      >
                        {state === "pass" ? <CircleCheck id={`${prefix}-grid-pass-${provider}-${mode.id}-${permission.mode}`} size={10} />
                          : state === "fail" ? <CircleX id={`${prefix}-grid-fail-${provider}-${mode.id}-${permission.mode}`} size={10} />
                          : state === "running" ? <Loader2 id={`${prefix}-grid-run-${provider}-${mode.id}-${permission.mode}`} size={10} className="animate-spin" />
                          : state === "skip" ? "–"
                          : "·"}
                      </span>
                    </td>
                  );
                }))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {failures.length > 0 ? (
        <ul id={`${prefix}-failures`} className="space-y-1.5">
          {failures.map((row) => (
            <li id={`${prefix}-fail-${row.provider}-${row.workMode}-${row.permissionMode}`} key={compatCaseKey(row.provider, row.workMode, row.permissionMode)} className="rounded-md border border-red-900/60 bg-red-950/20 px-3 py-2">
              <div id={`${prefix}-fail-${row.provider}-${row.workMode}-${row.permissionMode}-title`} className="font-medium text-red-200">{compatCaseLabel(row)}</div>
              <p id={`${prefix}-fail-${row.provider}-${row.workMode}-${row.permissionMode}-summary`} className="mt-0.5 text-zinc-300">{row.summary}</p>
              {row.error ? (
                <pre id={`${prefix}-fail-${row.provider}-${row.workMode}-${row.permissionMode}-error`} className="mt-1 max-h-24 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-all text-red-200">{row.error}</pre>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <p id={`${prefix}-note`} className="text-[10px] text-zinc-500">
        Uses a throwaway folder, temporary chats and unattended turns. Missing provider CLIs are skipped. Cheap and Swarm still run their real coordinators.
      </p>
    </section>
  );
}
