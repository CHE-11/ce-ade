import { memo, useEffect, useMemo, useState } from "react";
import { CheckCircle2, CircleAlert, Loader2 } from "lucide-react";
import { commandDetails, type Command } from "../../lib/agent-commands";
import { formatDuration } from "../../lib/chat-stats";
import { cn } from "../../lib/cn";
import { fileName } from "../../lib/paths";
import { useCommands } from "../../lib/stores/commands";

export function useCommandClock(enabled: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return now;
}

const CommandRow = memo(function CommandRow({ command, id, now }: { command: Command; id: string; now: number }) {
  const { tool, title, session, project, startedAt, key } = command;
  return (
    <button id={id} type="button" onClick={() => useCommands.getState().inspect(key)}
      className="flex w-full items-start gap-2 border-b border-zinc-800/70 px-3 py-2 text-left hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500">
      {command.endedAt == null ? <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-sky-400" />
        : tool.status === "completed" ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-400" />
        : <CircleAlert size={13} className={cn("mt-0.5 shrink-0", tool.status === "failed" ? "text-red-400" : "text-amber-400")} />}
      <span id={`${id}-info`} className="min-w-0 flex-1">
        <span id={`${id}-text`} className="block truncate font-mono text-xs text-zinc-200">{commandDetails(tool).summary}</span>
        <span id={`${id}-owner`} className="mt-1 flex gap-2 text-[11px] text-zinc-400">
          <span id={`${id}-project`} className="max-w-1/2 shrink-0 truncate text-sky-300" title={project}>{fileName(project) || project}</span>
          <span id={`${id}-chat`} className="truncate" title={session}>{title ? `${title} · ` : ""}{session}</span>
        </span>
      </span>
      <span id={`${id}-status`} className="shrink-0 text-right text-[11px] text-zinc-400 capitalize tabular-nums">
        {command.endedAt == null ? "Running" : tool.status}
        <span id={`${id}-duration`} className="mt-1 block normal-case">{formatDuration(now - startedAt)}</span>
      </span>
    </button>
  );
});

const control = "min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 focus-visible:outline-sky-500";

export function CommandsPanel({ visible, instance }: { visible: boolean; instance?: string }) {
  const running = useCommands(state => visible ? state.running : null);
  const history = useCommands(state => visible ? state.history : null);
  const storageError = useCommands(state => state.storageError);
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("");
  const [status, setStatus] = useState("");
  const [confirm, setConfirm] = useState(false);
  const all = useMemo(() => [
    ...Object.values(running ?? {}).reverse(),
    ...Object.values(history ?? {}).reverse(),
  ], [running, history]);
  const projects = useMemo(() => [...new Set(all.map(item => item.project))].sort(), [all]);
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return all.filter(item => {
      if ((project && item.project !== project) || (status && item.tool.status !== status)) return false;
      if (!term) return true;
      const { summary, command, purpose } = commandDetails(item.tool);
      return [item.project, item.session, item.title, item.tool.title, summary, command, purpose]
        .some(value => value?.toLowerCase().includes(term));
    });
  }, [all, project, status, query]);
  const now = useCommandClock(rows.some(item => item.endedAt == null));
  if (!visible) return null;
  const id = instance ? `${instance}-commands` : "commands";
  return (
    <div id={`${id}-panel`} data-text-find="" className="flex min-h-0 flex-1 flex-col">
      <div id={`${id}-header`} className="flex h-8 shrink-0 items-center gap-2 px-3 text-[11px] text-zinc-400">
        <span id={`${id}-count`} className="mr-auto font-semibold tracking-wide uppercase">Commands {rows.length}</span>
        {confirm && <button id={`${id}-cancel`} onClick={() => setConfirm(false)}>Cancel</button>}
        <button id={`${id}-clear`} disabled={!Object.keys(history ?? {}).length}
          title="Clear finished commands from all projects" className="hover:text-red-400 disabled:opacity-40"
          onClick={() => {
            if (!confirm) return setConfirm(true);
            useCommands.getState().clearHistory();
            setProject("");
            setConfirm(false);
          }}>{confirm ? "Clear all projects?" : "Clear history"}</button>
      </div>
      {storageError && <div id={`${id}-error`} role="alert" className="px-3 pb-2 text-xs text-amber-400">Could not sync command history with local storage.</div>}
      <div id={`${id}-filters`} className="flex flex-wrap gap-1.5 px-3 pb-2">
        <input id={`${id}-search`} type="search" aria-label="Search commands, projects or chats" placeholder="Search command, project or chat"
          className={cn(control, "grow basis-52")} value={query} onChange={event => setQuery(event.target.value)} />
        <select id={`${id}-project`} aria-label="Project" className={cn(control, "flex-1 basis-24 truncate")}
          value={project} onChange={event => setProject(event.target.value)}>
          <option id={`${id}-all-projects`} value="">All projects</option>
          {[...new Set([...projects, project])].filter(Boolean).map((path, index) =>
            <option id={`${id}-project-${index}`} key={path} value={path} title={path}>{fileName(path) || path}</option>)}
        </select>
        <select id={`${id}-status`} aria-label="Status" className={cn(control, "grow basis-24")}
          value={status} onChange={event => setStatus(event.target.value)}>
          <option id={`${id}-all`} value="">All statuses</option>
          {["in_progress", "completed", "failed", "cancelled", "interrupted"].map(value =>
            <option id={`${id}-filter-${value}`} key={value} value={value}>{value === "in_progress" ? "Running" : value[0].toUpperCase() + value.slice(1)}</option>)}
        </select>
      </div>
      {rows.length ? (
        <div id={`${id}-list`} className="min-h-0 flex-1 overflow-auto">
          {rows.map(command => <CommandRow key={command.key} command={command} now={command.endedAt ?? now}
            id={`${id}-row-${encodeURIComponent(command.key)}`} />)}
        </div>
      ) : (
        <div id={`${id}-empty`} className="m-auto px-4 text-xs text-zinc-500">{all.length ? "No matching commands" : "No commands yet"}</div>
      )}
    </div>
  );
}
