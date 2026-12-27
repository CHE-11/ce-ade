import { useEffect, useMemo, useState } from "react";
import type { CodeProgress } from "../../../../../types/git";
import { codeModeCalls, codeModeLabel } from "../../../lib/code-mode";
import { codeDecide, codeProgress } from "../../../lib/git-client";
import { useEditor } from "../../../lib/stores/editor";
import { useSettings } from "../../../lib/stores/settings";
import type { TranscriptItem } from "../../../lib/stores/agents";

export function CodeModeCard({
  id,
  turnId,
  project,
  items,
  writable,
  running,
}: {
  id: string;
  turnId: string;
  project: string;
  items: readonly TranscriptItem[];
  writable: boolean;
  running: boolean;
}) {
  const enabled = useSettings(s => s.agents.codeMode !== "off");
  const [rows, setRows] = useState<CodeProgress[]>([]);
  const [error, setError] = useState("");
  const calls = useMemo(() => codeModeCalls(items, turnId), [items, turnId]);
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await codeProgress(turnId);
        if (!closed) setRows(next.filter(row => row.turnId === turnId));
      } catch {
        if (!closed) setRows([]);
      }
      if (!closed && running) timer = setTimeout(refresh, 400);
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [turnId, enabled, running]);
  const live = rows.find(row => row.live !== false && row.turnId === turnId);
  const finished = rows.filter(row => row.live === false);
  const row = live ?? finished.at(-1);
  if (!enabled || (!row && calls.length === 0)) return null;
  const preview = live?.preview;
  const current = live;
  async function decide(allow: boolean) {
    if (!current) return;
    setError("");
    const docs = useEditor.getState().docs;
    const normalize = (p: string) => p.replaceAll("\\", "/").toLowerCase();
    const paths = preview?.entries?.map(e => e.path) ?? [preview?.path ?? ""];
    if (allow && Object.entries(docs).some(([key, doc]) =>
      doc.dirty && paths.some(p => normalize(key) === normalize(project + "/" + p)))) {
      setError("Save your editor changes and request a fresh preview.");
      return;
    }
    try {
      await codeDecide(turnId, current.id, current.request, allow);
    } catch (e) {
      setError(String(e));
    }
  }
  const operations = row?.operations.length ?? 0;
  const summary = preview
    ? "Review Code Mode change"
    : live
      ? "Running Code Mode"
      : `Code Mode · ${Math.max(calls.length, finished.length)} ${Math.max(calls.length, finished.length) === 1 ? "call" : "calls"}`;
  return <section id={id} aria-label="Code Mode" className="mx-3 mb-2 max-h-[45%] shrink-0 overflow-auto rounded-lg border border-zinc-700 bg-zinc-950/80 p-3 text-xs text-zinc-200">
    <details id={id + "-details"} open={Boolean(live || preview)}>
      <summary id={id + "-summary"} className="cursor-pointer font-medium text-zinc-100">
        {summary}{row ? ` · ${operations} ${operations === 1 ? "operation" : "operations"}` : ""}
      </summary>
      {row && <>
        <code id={id + "-id"} className="mt-2 block break-all text-zinc-500">{row.id}</code>
        <pre id={id + "-code"} className="mt-1 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-zinc-300">{row.code}</pre>
        <ol id={id + "-operations"} className="mt-1 list-decimal pl-4 text-zinc-400">{row.operations.map((name, i) => <li id={id + "-operation-" + i} key={i}>{name}</li>)}</ol>
      </>}
      {finished.length > 1 && <ol id={id + "-runs"} className="mt-2 list-decimal pl-4 text-zinc-400">
        {finished.map((item, i) => <li id={id + "-run-" + i} key={item.id}>{item.operations.length} operations · {item.id}</li>)}
      </ol>}
      {calls.length > 0 && <ol id={id + "-calls"} className="mt-2 list-decimal pl-4 text-zinc-400">
        {calls.map(item => <li id={id + "-call-" + item.id} key={item.id}>{codeModeLabel(item)}</li>)}
      </ol>}
    </details>
    {preview && <div id={id + "-preview"} className="my-2">
      <strong id={id + "-preview-title"} className="break-all">{preview.reconcile ? "Review interrupted change" : preview.recovery ? "Resume workflow" : row?.operations.at(-1)} · {preview.path ?? preview.branch}</strong>
      {preview.message && <p id={id + "-preview-message"} className="whitespace-pre-wrap">{preview.message}</p>}
      {preview.recovery ? <pre id={id + "-preview-recovery"} className="overflow-auto">{preview.after}</pre> : preview.entries ? preview.entries.map(e => <div id={id + "-preview-" + e.path.replace(/[^\w-]/g, "_")} key={e.path}>
        <span id={id + "-preview-path-" + e.path.replace(/[^\w-]/g, "_")} className="break-all">{e.path}</span><pre id={id + "-preview-diff-" + e.path.replace(/[^\w-]/g, "_")} className="overflow-auto">{e.diff}</pre>
      </div>) : <><p id={id + "-preview-before-label"}>Before</p><pre id={id + "-preview-before"} className="overflow-auto">{preview.before}</pre>
        <p id={id + "-preview-after-label"}>After</p><pre id={id + "-preview-after"} className="overflow-auto">{preview.after}</pre></>}
    </div>}
    {error && <p id={id + "-error"} role="alert" className="mt-2 text-amber-300">{error}</p>}
    {writable && live && <div id={id + "-actions"} className="mt-2 flex justify-end gap-3">
      <button id={id + "-deny"} type="button" className="rounded px-2 py-1 text-zinc-300 hover:bg-zinc-800" onClick={() => void decide(false)}>{preview ? "Deny" : "Cancel"}</button>
      {preview && <button id={id + "-allow"} type="button" className="rounded bg-sky-700 px-2 py-1 text-white" onClick={() => void decide(true)}>{preview.reconcile ? "I verified the outcome" : preview.recovery ? "Resume" : "Allow once"}</button>}
    </div>}
  </section>;
}
