import { useEffect, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import { invoke } from "../../lib/performance/ipc";
import { messageOf } from "../../lib/tree";

const panels = ["Elements", "Console", "Network"] as const;
type Row = { text: string; selector?: string };
type Snapshot = { rows: Row[]; styles?: string };

type Props = {
  label: string;
  initialSelector?: string;
  close: () => void;
  float: () => void;
};

export function BrowserInspector({ label, initialSelector, close, float }: Props) {
  const [panel, setPanel] = useState<typeof panels[number]>("Elements");
  const [selector, setSelector] = useState(initialSelector);
  const [snapshot, setSnapshot] = useState<Snapshot>({ rows: [] });
  const [error, setError] = useState("");

  useEffect(() => {
    let disposed = false;
    let timer: number;
    setSnapshot({ rows: [] });
    const refresh = async () => {
      try {
        const data = await invoke<Snapshot>("browser_devtools", { label, panel, selector });
        // The inspected site controls the response. Render only plain text.
        if (!Array.isArray(data?.rows) || data.rows.some(row =>
          typeof row?.text !== "string" || (row.selector !== undefined && typeof row.selector !== "string")
        )) throw new Error("The page returned invalid inspector data.");
        if (disposed) return;
        setSnapshot(data);
        setError("");
      } catch (caught) {
        if (!disposed) setError(messageOf(caught));
      }
      if (!disposed) timer = window.setTimeout(refresh, 1000);
    };
    void refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [label, panel, selector]);

  return (
    <section id={`browser-inspector-${label}`} className="flex h-2/5 min-h-0 shrink-0 flex-col border-t border-zinc-700 bg-zinc-950 text-xs text-zinc-300">
      <div className="flex items-center gap-1 overflow-x-auto border-b border-zinc-800 px-1">
        {panels.map(name => (
          <button key={name} type="button" aria-pressed={panel === name} onClick={() => setPanel(name)}
            className="border-b-2 border-transparent px-2 py-1.5 hover:bg-zinc-800 aria-pressed:border-sky-400 aria-pressed:text-sky-300">
            {name}
          </button>
        ))}
        <button type="button" title="Open full DevTools in a separate window" aria-label="Open floating DevTools"
          onClick={float} className="ml-auto rounded p-1 hover:bg-zinc-800"><ExternalLink size={14} /></button>
        <button type="button" title="Close inspector" aria-label="Close inspector" onClick={close}
          className="rounded p-1 hover:bg-zinc-800"><X size={14} /></button>
      </div>
      <div className="flex min-h-0 flex-1 font-mono">
        <div key={panel + selector} className="min-w-0 flex-1 overflow-auto p-1">
          {error || (snapshot.rows.length ? snapshot.rows.map((row, index) => row.selector ? (
            <button type="button" key={index} onClick={() => setSelector(row.selector)}
              className="block w-full min-w-max whitespace-pre px-1 text-left text-sky-300 hover:bg-zinc-800">{row.text}</button>
          ) : (
            <div key={index} className="whitespace-pre-wrap break-all px-1">{row.text}</div>
          )) : panel === "Network" ? "No fetch or XHR requests" : panel === "Console" ? "No messages" : "Loading…")}
        </div>
        {typeof snapshot.styles === "string" && (
          <div className="w-1/3 overflow-auto whitespace-pre-wrap break-words border-l border-zinc-800 p-2">
            <div className="mb-1 text-zinc-400">Computed</div>
            {snapshot.styles}
          </div>
        )}
      </div>
    </section>
  );
}
