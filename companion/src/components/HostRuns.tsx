import { useContext, useEffect, useRef, useState } from "react";
import type { Control, Runs, Session } from "../lib/daemon";
import { WorkspaceUI } from "./WorkspaceFiles";

export function HostRuns({ session, workspace, terminal }: { session: Session; workspace: string; terminal: boolean }) {
  const { Button } = useContext(WorkspaceUI);
  const { online, client } = session;
  const [data, setData] = useState<Runs>();
  const [error, setError] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState("");
  const [version, reload] = useState(0);
  const output = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  const active = data?.runs.find(run => run.id === selected) ?? data?.runs.at(-1);
  useEffect(() => {
    if (!online) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await client.call("runs", { workspace });
        if (live) setData(next);
      } catch (e) {
        if (live) setError(String(e));
      }
      if (live) timer = setTimeout(read, document.hidden ? 8000 : 1200);
    }
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [online, client, workspace, version]);
  useEffect(() => {
    if (output.current && pinned.current) output.current.scrollTop = output.current.scrollHeight;
  }, [active?.text]);
  const disabled = busy || !online;
  async function perform(fn: () => Promise<unknown>) {
    if (disabled) return;
    setBusy(true);
    setError("");
    try { await fn(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); reload(n => n + 1); }
  }
  const launch = (task?: Runs["tasks"][number]) => perform(async () => {
    const run = await client.call("launch", { workspace, task: task?.name, revision: task?.revision });
    select(run.id);
    setInput("");
  });
  const control = (action: Control) => active && perform(async () => {
    await client.call("control", { workspace, run: active.id, action });
    if (action.kind === "input") setInput("");
  });

  return <section id="host-runs" className="grid min-w-0 gap-2">
    {error && <p id="host-run-error" role="alert" className="text-red-400">{error}</p>}
    {data?.tasks.map((task, i) => <details id={"host-task-"+i} key={task.revision + task.name}>
      <summary id={"host-task-label-"+i} className="cursor-pointer py-1">{task.name}</summary>
      <pre id={"host-task-command-"+i} className="max-h-36 overflow-auto whitespace-pre-wrap py-2">{task.command}</pre>
      <Button id={"host-task-start-"+i} size="sm" disabled={disabled} onClick={() => launch(task)}>Run on host</Button>
    </details>)}
    {terminal && <Button id="host-run-shell" size="sm" disabled={disabled} onClick={() => launch()}>Open host terminal</Button>}
    {!data ? <p id="host-runs-loading">Loading host runs…</p> : !active ? <p id="host-runs-empty">No runs in this workspace.</p> : <>
      <select id="host-run" aria-label="Host run" className="h-8 min-w-0 rounded bg-zinc-900 px-2"
        value={active.id} onChange={e => { select(e.target.value); setInput(""); pinned.current = true; }}>
        {data.runs.map((run,i) => <option id={"host-run-"+i} key={run.id} value={run.id}>
          {run.task || "Terminal"} · {i+1} · {run.exit === null ? "Running" : "Exit " + run.exit}
        </option>)}
      </select>
      <pre id="host-output" ref={output} tabIndex={0} aria-label="Host output"
        className="min-h-24 max-h-[46vh] select-text overflow-auto whitespace-pre-wrap break-all border-y border-zinc-800 py-2 font-mono text-xs"
        onScroll={e => {
          const el = e.currentTarget;
          pinned.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
        }}>{active.text}</pre>
      {active.exit === null && (!active.mine ?
        <Button id="host-take" size="sm" disabled={disabled} onClick={() => control({ kind: "take" })}>Take control</Button> :
        <>
          {!active.task && terminal && <form id="host-command" className="flex min-w-0 gap-1" onSubmit={e => {
            e.preventDefault();
            if (input.trim()) void control({ kind: "input", text: input + "\r" });
          }}>
            <input id="host-input" aria-label="Host shell input" className="min-w-0 flex-1 rounded bg-zinc-900 px-2" value={input}
              disabled={busy} spellCheck={false} autoComplete="off" onChange={e => setInput(e.target.value)}/>
            <Button id="host-send" type="submit" size="sm" disabled={disabled || !input.trim()}>Send</Button>
          </form>}
          <div id="host-control" className="flex flex-wrap gap-1">
            <Button id="host-fit" size="xs" disabled={disabled} onClick={() => control({ kind:"resize", rows:30,
              cols:Math.floor((output.current?.clientWidth ?? 800)/8) })}>Fit width</Button>
            <Button id="host-interrupt" size="xs" disabled={disabled} onClick={() => control({ kind:"interrupt" })}>Interrupt</Button>
            <Button id="host-stop" size="xs" disabled={disabled} onClick={() => control({ kind:"stop" })}>Stop</Button>
          </div>
        </>)}
    </>}
  </section>;
}
