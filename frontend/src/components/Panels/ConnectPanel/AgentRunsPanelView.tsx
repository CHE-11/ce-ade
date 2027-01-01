import { Monitor, Plus, RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ConnectDevice } from "../../../../../types/git";
import { useComputers } from "@/lib/connect/computers";
import { useAgentRuns, type AgentRun, type AgentRuns } from "@/lib/connect/runs";
import { useLayout } from "@/lib/stores/layout";
import { fileName } from "@/lib/paths";
import { Button } from "../../Button";
import { Combobox } from "../../Combobox";

export function AgentRunsPanelView({ computer, tasks = false }: { computer: ConnectDevice; tasks?: boolean }) {
  const link = useComputers(state => state[computer.id]);
  const current = useAgentRuns(state => state.current);
  const runs = current?.host === computer.id ? current : undefined;
  const catalog = link?.catalog;
  const space = catalog?.workspaces?.find(item => item.id === runs?.workspace);
  const project = space && catalog?.projects[space.main];
  const target = [computer.name, project && fileName(project), space?.managed && space.name].filter(Boolean).join(" · ");
  const id = tasks ? "agent-tasks" : "agent-runs";
  const available = tasks ? catalog?.execution?.tasks.length : catalog?.execution?.terminal;
  const reason = !link?.session?.online ? link?.status ?? "Connecting…"
    : !catalog ? link.error || "Loading shared projects…"
    : !available ? "Terminals and tasks require Full control. You can change access in Connect on the Agent."
    : !space || !runs ? "Select a shared project on the Agent." : "";

  return <section id={id} aria-label={tasks ? "Agent tasks" : "Agent terminal"} className="flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-auto p-2 text-xs">
    <div id={id + "-header"} className="flex shrink-0 items-center gap-1">
      <Monitor id={id + "-icon"} size={14} className="shrink-0 text-zinc-400"/>
      <span id={id + "-target"} className="min-w-0 flex-1 truncate text-zinc-300" title={target}>{target}</span>
      {runs && !reason && <Button id={id + "-refresh"} size="xs" variant="ghost" aria-label="Refresh runs" title="Refresh runs"
        disabled={runs.busy} onClick={runs.refresh}><RefreshCw id={id + "-refresh-icon"} size={13}/></Button>}
    </div>
    {reason ? <p id={id + "-access"} role="status" className="m-auto max-w-sm p-2 text-center text-zinc-400">{reason}</p>
      : runs && <>
        {runs.error && <p id={id + "-error"} role="alert" className="break-words text-red-400">{runs.error}</p>}
        {!runs.data ? !runs.error && <p id={id + "-loading"} role="status">Loading runs…</p>
          : tasks ? <AgentTasks state={runs}/> : <AgentTerminal key={computer.id + runs.workspace} state={runs}/>}
      </>}
  </section>;
}

function AgentTasks({ state }: { state: AgentRuns }) {
  const tasks = state.data!.tasks;
  return tasks.length ? tasks.map((task, index) => {
    const running = state.list.find(run => run.task === task.name && run.exit === null);
    return <details id={"host-task-" + index} key={task.name + task.revision} className="shrink-0">
      <summary id={"host-task-label-" + index} className="cursor-pointer rounded px-1 py-1 break-words hover:bg-zinc-800">
        {task.name}{running && " · Running"}
      </summary>
      <pre id={"host-task-command-" + index} className="max-h-36 overflow-auto px-1 py-2 break-all whitespace-pre-wrap text-zinc-400">{task.command}</pre>
      <Button id={"host-task-start-" + index} size="xs" disabled={state.busy}
        onClick={() => running ? state.show(running.id) : state.launch(task)}>
        {running ? "Show terminal" : "Run on Agent"}
      </Button>
    </details>;
  }) : <p id="agent-tasks-empty" className="m-auto text-center text-zinc-400">No shared tasks in this workspace.</p>;
}

function AgentTerminal({ state }: { state: AgentRuns }) {
  const { runs, tasks } = state.data!;
  const active = runs.find(run => run.id === state.selected);
  if (!active && state.selected) return <p id="host-run-opening" role="status">Opening terminal…</p>;
  return <>
    <div id="host-run-controls" className="flex shrink-0 items-center gap-1">
      {active && <Combobox id="host-run" aria-label="Agent terminal" className="min-w-0 flex-1"
        value={active.id} onValueChange={state.show}>
        {runs.map((run, index) => <option id={"host-run-" + index} key={run.id} value={run.id}>
          {run.task || "Terminal"} · {index + 1} · {run.exit === null ? "Running" : "Exit " + run.exit}
        </option>)}
      </Combobox>}
      <Button id="host-run-shell" size="xs" title="New terminal on Agent" aria-label="New terminal on Agent"
        disabled={state.busy} onClick={() => state.launch()}>
        <Plus id="host-run-shell-icon" size={14}/>{!active && "New terminal"}
      </Button>
      {!!tasks.length && <Button id="host-run-tasks" size="xs" variant="ghost" onClick={() => useLayout.getState().showTool("tasks")}>Tasks</Button>}
    </div>
    {active ? <RunOutput key={active.id} run={active} state={state}/>
      : <p id="host-runs-empty" className="m-auto text-zinc-400">No terminals in this workspace.</p>}
  </>;
}

function RunOutput({ state, run }: { state: AgentRuns; run: AgentRun }) {
  const output = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  const [input, setInput] = useState("");
  useLayoutEffect(() => {
    if (output.current && pinned.current) output.current.scrollTop = output.current.scrollHeight;
  }, [run.text]);
  return <>
    <pre id="host-output" ref={output} tabIndex={0} aria-label="Agent terminal output"
      className="min-h-12 flex-1 overflow-auto py-1 font-mono break-all whitespace-pre-wrap select-text"
      onScroll={event => {
        const el = event.currentTarget;
        pinned.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
      }}>{run.text}</pre>
    {run.exit === null && (!run.mine ?
      <Button id="host-take" size="xs" disabled={state.busy} onClick={() => void state.control(run.id, { kind: "take" })}>Take control</Button>
      : <>
        {!run.task && <form id="host-command" className="flex shrink-0 gap-1" onSubmit={async event => {
          event.preventDefault();
          if (input.trim() && await state.control(run.id, { kind: "input", text: input + "\r" })) setInput("");
        }}>
          <input id="host-input" aria-label="Agent shell input" placeholder="Command on Agent" className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 font-mono"
            readOnly={state.busy} spellCheck={false} autoComplete="off" value={input} onChange={event => setInput(event.target.value)}/>
          <Button id="host-send" type="submit" size="xs" disabled={state.busy || !input.trim()}>Send</Button>
        </form>}
        <div id="host-control" className="flex shrink-0 flex-wrap gap-1">
          <Button id="host-fit" size="xs" variant="ghost" disabled={state.busy} onClick={() => void state.control(run.id,
            { kind: "resize", rows: 30, cols: Math.floor((output.current?.clientWidth ?? 800) / 8) })}>Fit width</Button>
          <Button id="host-interrupt" size="xs" variant="ghost" disabled={state.busy} onClick={() => void state.control(run.id, { kind: "interrupt" })}>Interrupt</Button>
          <Button id="host-stop" size="xs" variant="ghost" disabled={state.busy} onClick={() => void state.control(run.id, { kind: "stop" })}>Stop</Button>
        </div>
      </>)}
  </>;
}
