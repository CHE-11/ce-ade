import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { commandDirectory, commandResult, commandText, type Command } from "../../lib/agent-commands";
import { formatDuration } from "../../lib/chat-stats";
import { useCommands } from "../../lib/stores/commands";
import { Dialog } from "../Dialogs/Dialog";
import { useCommandClock } from "./CommandsPanel";

function closeViewer() {
  useCommands.getState().inspect(null);
}

function Section({ label, text, id }: { label: string; text: string; id: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <div className="flex items-center justify-between text-xs font-medium text-zinc-400">
      {label}
      <button id={id} type="button" disabled={!text} className="rounded px-2 py-1 hover:bg-zinc-800 disabled:opacity-40"
        onBlur={() => setFeedback("")}
        onClick={() => navigator.clipboard.writeText(text).then(() => setFeedback("Copied"), () => setFeedback("Copy failed"))}>
        {feedback || "Copy"}
      </button>
    </div>
  );
}

function Details({ command }: { command: Command }) {
  const { tool, startedAt, endedAt, agent, project, session, title } = command;
  const now = useCommandClock(endedAt === undefined);
  const full = commandText(tool.rawInput);
  const cwd = commandDirectory(tool);
  const { output, exitCode } = useMemo(() => commandResult(tool), [tool]);
  const scroll = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [output]);
  const block = "select-text overflow-auto rounded border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-zinc-200";
  return (
    <div className="flex flex-col gap-2 text-xs text-zinc-400">
      <div id="command-status" className="flex flex-wrap gap-3 text-zinc-200">
        <span className="capitalize">{endedAt === undefined ? "Running" : tool.status}</span>
        <span>{formatDuration((endedAt ?? now) - startedAt)}</span>
        {exitCode !== null && <span>Exit code {exitCode}</span>}
      </div>
      <div className="select-text space-y-1 break-all">
        <div>{agent} / {title || session}</div>
        <div>Project {project}</div>
        {cwd && <div>Working directory {cwd}</div>}
      </div>
      <Section label={full ? "Command" : "Description (full command unavailable)"} text={full ?? tool.title} id="command-copy" />
      <pre id="command-text" className={block + " max-h-[20vh]"}>{full ?? tool.title}</pre>
      <Section label="Output" text={output} id="command-output-copy" />
      <pre id="command-output" ref={scroll} className={block + " max-h-[34vh] min-h-24"}
        onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 8; }}>
        {output || (endedAt === undefined ? "Waiting for output\u2026" : "No output available")}
      </pre>
    </div>
  );
}

export function CommandViewer() {
  const selected = useCommands(state => state.selected);
  if (!selected) return null;
  return (
    <Dialog id="command-viewer" title="Command details" open onClose={closeViewer}
      headerActions={<button autoFocus id="command-close" aria-label="Close command viewer" onClick={closeViewer}
        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"><X size={16} /></button>}>
      <Details key={selected.key} command={selected} />
    </Dialog>
  );
}
