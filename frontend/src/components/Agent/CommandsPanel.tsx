import { memo, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { commandText, type Command } from "../../lib/agent-commands";
import { formatDuration } from "../../lib/chat-stats";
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
      <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-sky-400" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-xs text-zinc-200">{commandText(tool.rawInput) ?? tool.title}</span>
        <span className="mt-1 flex gap-2 text-[11px] text-zinc-400">
          <span className="truncate">{title || session}</span>
          <span className="max-w-1/2 truncate text-zinc-500" title={project}>{fileName(project) || project}</span>
        </span>
      </span>
      <span className="shrink-0 text-[11px] text-zinc-400 tabular-nums">{formatDuration(now - startedAt)}</span>
    </button>
  );
});

export function CommandsPanel({ visible, instance }: { visible: boolean; instance?: string }) {
  const running = useCommands(state => visible ? state.running : null);
  const rows = Object.values(running ?? {}).reverse().sort((a, b) => b.startedAt - a.startedAt);
  const now = useCommandClock(rows.length > 0);
  if (!visible) return null;
  const id = instance ? `${instance}-commands` : "commands";
  return (
    <div id={`${id}-panel`} data-text-find="" className="flex min-h-0 flex-1 flex-col">
      <div id={`${id}-header`} className="flex h-8 shrink-0 items-center gap-2 px-3 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
        Commands <span className="rounded bg-zinc-800 px-1.5 tabular-nums">{rows.length}</span>
      </div>
      {rows.length ? (
        <div id={`${id}-list`} className="min-h-0 flex-1 overflow-auto">
          {rows.map(command => <CommandRow key={command.key} command={command} now={now}
            id={`${id}-row-${encodeURIComponent(command.tool.turnId)}-${encodeURIComponent(command.tool.id)}`} />)}
        </div>
      ) : (
        <div id={`${id}-empty`} className="m-auto px-4 text-xs text-zinc-500">No commands running</div>
      )}
    </div>
  );
}
