import { useEffect, useState } from "react";
import type { CodeProgress } from "../../../../../types/git";
import { codeDecide, codeProgress } from "../../../lib/git-client";
import { useEditor } from "../../../lib/stores/editor";
import { useSettings } from "../../../lib/stores/settings";

export function CodeModeCard({ turnId, project }: { turnId: string; project: string }) {
  const enabled = useSettings(s => s.agents.codeMode !== "off");
  const [row, setRow] = useState<CodeProgress>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const rows = await codeProgress(turnId);
        if (!closed) setRow(rows.find(r => r.turnId === turnId));
      } catch {
        if (!closed) setRow(undefined);
      }
      if (!closed) timer = setTimeout(refresh, 400);
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [turnId, enabled]);
  if (!enabled || !row || row.turnId !== turnId) return null;
  const current = row;
  const preview = row.preview;
  async function decide(allow: boolean) {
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
  return <section aria-label="Code Mode" className="mx-3 mb-2 max-h-[45%] shrink-0 overflow-auto rounded border border-zinc-700 p-3 text-xs">
    <details>
      <summary className="cursor-pointer font-medium">{preview ? "Review change" : "Running Code Mode"} · {row.operations.length} operations · {Math.max(0, Math.floor((Date.now() - row.started) / 1000))}s</summary>
      <code className="break-all">{row.id}</code>
      <pre className="overflow-auto">{row.code}</pre>
      <ol>{row.operations.map((name, i) => <li key={i}>{name}</li>)}</ol>
    </details>
    {preview && <div className="my-2">
      <strong className="break-all">{preview.reconcile ? "Review interrupted change" : preview.recovery ? "Resume workflow" : row.operations.at(-1)} · {preview.path ?? preview.branch}</strong>
      {preview.message && <p className="whitespace-pre-wrap">{preview.message}</p>}
      {preview.recovery ? <pre className="overflow-auto">{preview.after}</pre> : preview.entries ? preview.entries.map(e => <div key={e.path}>
        <span className="break-all">{e.path}</span><pre className="overflow-auto">{e.diff}</pre>
      </div>) : <><p>Before</p><pre className="overflow-auto">{preview.before}</pre>
        <p>After</p><pre className="overflow-auto">{preview.after}</pre></>}
    </div>}
    {error && <p role="alert">{error}</p>}
    <div className="mt-2 flex justify-end gap-3">
      <button onClick={() => void decide(false)}>{preview ? "Deny" : "Cancel"}</button>
      {preview && <button className="rounded bg-sky-700 px-2 py-1 text-white" onClick={() => void decide(true)}>{preview.reconcile ? "I verified the outcome" : preview.recovery ? "Resume" : "Allow once"}</button>}
    </div>
  </section>;
}
