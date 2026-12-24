import { memo, useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { CheckCircle2, CircleAlert, Clock3, Loader2 } from "lucide-react";
import { isRunTask, matchesLiveRun, outputText, commandClipboard, commandDetails, commandStatus, commandStatusLabel, formatCommandPreview, selectCommand, type Command, type CommandSelection } from "../../../lib/agent-commands";
import { formatDuration } from "../../../lib/chat-stats";
import { cn } from "../../../lib/cn";
import { fileName, sameProject } from "../../../lib/paths";
import { useActiveProject } from "../../../lib/stores/projects";
import { taskProgressFrom } from "../../../lib/agent-task-progress";
import { taskRunKey, useTasks } from "../../../lib/stores/tasks";
import { stopTask } from "../../../lib/workbench-client";
import { denyCommand, reconcileCommands } from "../../../lib/stores/agents";
import { useCommands } from "../../../lib/stores/commands";

import { useCommandClock } from "../../../lib/useCommandClock";
import { ContextMenu, ContextMenuItem } from "../../ContextMenu";
import { MoreHorizontal } from "lucide-react";

const CommandRow = memo(function CommandRow({ command, task, id, now, selected, onSelect }: {
  command: Command; task?: { name: string; runId: number }; id: string; now: number; selected: boolean;
  onSelect: (key: string, event: MouseEvent) => void;
}) {
  const { tool, title, session, project, startedAt, key } = command;
  const { summary, command: full } = commandDetails(tool);
  const preview = useMemo(() => full === summary ? formatCommandPreview(summary) : summary, [full, summary]);
  const live = !!task;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = live ? "in_progress" : commandStatus(command);
  const action = live ? "Stop task" : status === "approval" ? "Deny" : null;
  async function stop() {
    setBusy(true);
    setError("");
    try {
      if (task) await stopTask(project, task.name, task.runId);
      else if (status === "approval") await denyCommand(command);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div id={`${id}-container`} className={cn("flex items-center border-b border-zinc-800/70 pl-3 select-none",
      selected ? "bg-sky-500/15 hover:bg-sky-500/20" : "hover:bg-zinc-800")}>
    <input id={`${id}-select`} type="checkbox" checked={selected} readOnly aria-label={`Select ${summary}`}
      title="Toggle selection · Shift-click for a range · Ctrl/Cmd-click to toggle individual rows"
      className="cursor-pointer accent-sky-500" onClick={event => onSelect(key, event)} />
    <button id={id} type="button" title={!action && !command.endedAt ? "No individual stop handle is available for this command." : undefined} onClick={event => {
      if (event.shiftKey || event.ctrlKey || event.metaKey) return onSelect(key, event);
      useCommands.getState().inspect(key);
    }}
      className="flex min-w-0 flex-1 items-start gap-1.5 px-1.5 py-2 text-left focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500">
      {status === "approval" || status === "pending" ? <Clock3 size={16} className="mt-0.5 shrink-0 text-amber-400" />
        : status === "in_progress" ? <Loader2 size={16} className="mt-0.5 shrink-0 motion-safe:animate-spin text-sky-400" />
        : tool.status === "completed" ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-400" />
        : <CircleAlert size={16} className={cn("mt-0.5 shrink-0", tool.status === "failed" ? "text-red-400" : "text-amber-400")} />}
      <span id={`${id}-info`} className="min-w-0 flex-1">
        <span id={`${id}-text`} className="line-clamp-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-zinc-200">{preview}</span>
        <span id={`${id}-owner`} className="mt-1 flex gap-2 text-xs text-zinc-400">
          <span id={`${id}-project`} className="max-w-1/2 shrink-0 truncate text-sky-300" title={project}>{fileName(project) || project}</span>
          <span id={`${id}-chat`} className="truncate" title={session}>{title ? `${title} · ` : ""}{session}</span>
        </span>
        {error && action && <span id={`${id}-stop-error`} role="alert" className="block text-sm wrap-anywhere text-amber-400">{error}</span>}
      </span>
      <span id={`${id}-status`} className="shrink-0 text-right text-[11px] text-zinc-400 tabular-nums">
        {commandStatusLabel(status)}
        <span id={`${id}-duration`} className="mt-1 block normal-case">{formatDuration(now - startedAt)}</span>
      </span>
    </button>
    {action && <button id={`${id}-stop`} type="button" disabled={busy} onClick={stop}
      title={live ? `Stop ${task?.name} (#${task?.runId})` : "Deny this command request"}
      aria-label={`${action} · ${task?.name ?? summary}`}
      className="mr-2 shrink-0 rounded px-2 py-1 text-xs text-red-400 hover:bg-red-500/10 focus-visible:outline-sky-500 disabled:opacity-50">
      {busy ? (live ? "Stopping…" : "Denying…") : action}
    </button>}
    </div>
  );
});

const CURRENT_PROJECT = ":current-project:";
const control = "min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 h-7 py-1 text-xs text-zinc-200 focus-visible:outline-sky-500";
const emptySelection: CommandSelection = { keys: new Set(), anchor: null };

export function CommandsPanelView({ visible, instance }: { visible: boolean; instance?: string }) {
  useEffect(() => {
    if (visible) reconcileCommands();
  }, [visible]);
  const running = useCommands(state => visible ? state.running : null);
  const history = useCommands(state => visible ? state.history : null);
  const storageError = useCommands(state => state.storageError);
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const activeProject = useActiveProject();
  const projectPath = project === CURRENT_PROJECT ? activeProject?.path : project;
  const [status, setStatus] = useState("");
  const [menu, setMenu] = useState<{x:number;y:number;anchorRight:number} | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    setMenu(null);
    setConfirm(false);
  }, [activeProject?.path, project, query, status]);
  const [selection, setSelection] = useState(emptySelection);
  const [feedback, setFeedback] = useState("");
  const all = useMemo(() => [
    ...Object.values(running ?? {}).reverse(),
    ...Object.values(history ?? {}).reverse(),
  ], [running, history]);
  // A run_task call can finish while its background task keeps running.
  const runs = useTasks(state => visible ? state.runs : null);
  const tasks = useMemo(() => all.flatMap(row => {
    if (!isRunTask(row.tool)) return [];
    const task = taskProgressFrom(row.tool.rawOutput) ?? taskProgressFrom(outputText(row.tool.content));
    return task?.runId ? [{ row, name: task.name, runId: task.runId }] : [];
  }), [all]);
  const liveTasks = useMemo(() => new Map(tasks.filter(({ row, name, runId }) =>
    matchesLiveRun(row, runId, runs?.[taskRunKey(row.project, name)])
  ).map(task => [task.row.key, task])), [tasks, runs]);
  const projects = useMemo(() => [...new Set(all.map(item => item.project))].sort(), [all]);
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return all.filter(item => {
      if (projectPath !== "" && (!projectPath || !sameProject(item.project, projectPath))) return false;
      if (status && (liveTasks.has(item.key) ? "in_progress" : commandStatus(item)) !== status) return false;
      if (!term) return true;
      const { summary, command, purpose } = commandDetails(item.tool);
      return [item.project, item.session, item.title, item.tool.title, summary, command, purpose]
        .some(value => value?.toLowerCase().includes(term));
    });
  }, [all, projectPath, status, query, liveTasks]);
  const selected = useMemo(() => rows.filter(row => selection.keys.has(row.key)), [rows, selection]);
  useEffect(() => {
    if (selected.length !== selection.keys.size || (selection.anchor && !rows.some(row => row.key === selection.anchor))) {
      setSelection({ keys: new Set(selected.map(row => row.key)), anchor: null });
    }
  }, [rows, selected, selection]);
  const onSelect = useCallback((key: string, event: MouseEvent) => {
    const { shiftKey, ctrlKey, metaKey } = event;
    setSelection(current => selectCommand(rows, current, key, shiftKey, ctrlKey || metaKey));
  }, [rows]);
  useEffect(() => {
    setFeedback("");
  }, [selection]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 1800);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  async function copy(withOutput: boolean) {
    try {
      await navigator.clipboard.writeText(commandClipboard(selected, withOutput));
      setFeedback("Copied");
    } catch {
      setFeedback("Copy failed");
    }
  }
  const now = useCommandClock(rows.some(item => item.endedAt == null || liveTasks.has(item.key)));
  if (!visible) return null;
  const id = instance ? `${instance}-commands` : "commands";
  return (
    <div id={`${id}-panel`} data-text-find="" className="flex min-h-0 flex-1 flex-col">
      <div id={`${id}-header`} className="flex min-h-8 shrink-0 flex-wrap items-center gap-2 px-3 text-xs text-zinc-400">
        <span id={`${id}-count`} className="mr-auto tabular-nums">{rows.length} {rows.length === 1 ? "command" : "commands"}</span>
        {selected.length < rows.length && <button id={`${id}-select-all`} className="hover:text-sky-300"
          onClick={() => setSelection({ keys: new Set(rows.map(row => row.key)), anchor: rows[0].key })}>Select All</button>}
        {confirm && <button id={`${id}-cancel`} autoFocus onClick={() => setConfirm(false)}>Cancel</button>}
        <button id={id+"-actions"} title="Command actions" aria-label="Command actions" aria-haspopup="menu" aria-expanded={!!menu}
          className="absolute top-1 right-2 grid size-7 place-items-center rounded hover:bg-zinc-800"
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({x:rect.left,y:rect.bottom+4,anchorRight:rect.right});
          }}><MoreHorizontal size={16}/></button>
        {menu && <ContextMenu id={id+"-menu"} label="Command actions" {...menu} onClose={()=>{setMenu(null); document.getElementById(id+"-actions")?.focus();}}>
          <ContextMenuItem id={id+"-clear-history"} label="Clear history..." danger disabled={!Object.keys(history ?? {}).length}
            onClick={()=>{setMenu(null); setConfirm(true);}}/>
        </ContextMenu>}
        {confirm && <button id={id+"-clear"} disabled={!Object.keys(history ?? {}).length}
          title="Clear finished commands from all projects" className="text-red-400 hover:underline disabled:opacity-40"
          onClick={() => {

            useCommands.getState().clearHistory();
            if (project !== CURRENT_PROJECT) setProject("");
            setConfirm(false);
          }}>Clear finished commands from all projects?</button>}
      </div>
      {storageError && <div id={`${id}-error`} role="alert" className="px-3 pb-2 text-sm text-amber-400">Could not sync command history with local storage.</div>}
      <div id={`${id}-filters`} className="flex flex-wrap gap-1.5 px-3 pb-2">
        <input id={`${id}-search`} type="search" aria-label="Search commands, projects or chats" placeholder="Search command, project or chat"
          className={cn(control, "w-full basis-full")} value={query} onChange={event => setQuery(event.target.value)} />
        <select id={`${id}-project`} aria-label="Project" className={cn(control, "flex-1 basis-24 truncate")}
          title={projectPath || undefined} value={project} onChange={event => setProject(event.target.value)}>
          <option id={`${id}-all-projects`} value="">All projects</option>
          <option id={`${id}-current-project`} value={CURRENT_PROJECT}>Current Selected Project</option>
          {[...new Set([...projects, project === CURRENT_PROJECT ? "" : project])].filter(Boolean).map((path, index) =>
            <option id={`${id}-project-${index}`} key={path} value={path} title={path}>{fileName(path) || path}</option>)}
        </select>
        <select id={`${id}-status`} aria-label="Status" className={cn(control, "grow basis-24")}
          value={status} onChange={event => setStatus(event.target.value)}>
          <option id={`${id}-all`} value="">All statuses</option>
          {["in_progress", "approval", "pending", "completed", "failed", "cancelled", "interrupted"].map(value =>
            <option id={`${id}-filter-${value}`} key={value} value={value}>{commandStatusLabel(value)}</option>)}
        </select>
      </div>
      {selected.length > 0 && (
        <div id={`${id}-batch`} className="flex flex-wrap items-center gap-1.5 px-3 pb-2 text-sm text-zinc-300">
          <span id={`${id}-selected`} className="text-sky-300">{selected.length} selected</span>
          <button id={`${id}-copy`} className={cn(control, "hover:bg-zinc-800")} onClick={() => copy(false)}>Copy Commands</button>
          <button id={`${id}-copy-output`} className={cn(control, "hover:bg-zinc-800")} onClick={() => copy(true)}>Copy with Output</button>
          {selected.some(row => row.tool.status === "interrupted") && (
            <button id={`${id}-clear-interrupted`} type="button" className={cn(control, "hover:bg-zinc-800")}
              title="Remove only selected interrupted entries from history. No processes will be stopped."
              onClick={() => useCommands.getState().clearInterrupted(selected.map(row => row.key))}>
              Clear interrupted
            </button>
          )}
          <button id={`${id}-deselect`} className="hover:text-white" onClick={() => setSelection(emptySelection)}>Deselect All</button>
          <span id={`${id}-feedback`} role="status">{feedback}</span>
        </div>
      )}
      {rows.length ? (
        <div id={`${id}-list`} className="min-h-0 flex-1 overflow-auto">
          {rows.map(command => <CommandRow key={command.key} command={command} task={liveTasks.get(command.key)}
            now={liveTasks.has(command.key) ? now : command.endedAt ?? now}
            selected={selection.keys.has(command.key)} onSelect={onSelect}
            id={`${id}-row-${encodeURIComponent(command.key)}`} />)}
        </div>
      ) : (
        <div id={`${id}-empty`} className="m-auto px-4 text-sm text-zinc-500">{project === CURRENT_PROJECT && !projectPath ? "Select a project in the Projects tree" : all.length ? "No matching commands" : "No commands yet"}</div>
      )}
    </div>
  );
}
