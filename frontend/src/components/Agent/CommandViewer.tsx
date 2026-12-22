import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { commandDirectory, commandResult, commandDetails, commandStatus, commandStatusLabel, formatCommandPreview, type Command } from "../../lib/agent-commands";
import { formatDuration } from "../../lib/chat-stats";
import { useCommands } from "../../lib/stores/commands";
import { Dialog } from "../Dialogs/Dialog";
import { useCommandClock } from "../Panels/CommandsPanel/CommandsPanel";

function closeViewer() {
  useCommands.getState().inspect(null);
}

function Section({ label, text, id }: { label: string; text: string; id: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <div id={`${id}-section`} className="flex items-center justify-between text-sm font-medium text-zinc-400">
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
  const status = commandStatus(command);
  const now = useCommandClock(endedAt === undefined);
  const { summary, command: full, purpose, args } = useMemo(() => commandDetails(tool), [tool]);
  const details = full ?? (Object.keys(args).length ? JSON.stringify(args, null, 2) : tool.title);
  const preview = useMemo(() => full ? formatCommandPreview(full) : details, [full, details]);
  const cwd = commandDirectory(tool);
  const { output, exitCode } = useMemo(() => commandResult(tool), [tool]);
  const scroll = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [output]);
  const block = "select-text overflow-auto rounded border border-zinc-800 bg-zinc-950 p-3 font-mono text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-zinc-200";
  return (
    <div id="command-details" className="flex flex-col gap-2 text-sm text-zinc-400">
      <div id="command-status" className="flex flex-wrap gap-3 text-zinc-200">
        <span id="command-state">{commandStatusLabel(status)}</span>
        <span id="command-duration">{formatDuration((endedAt ?? now) - startedAt)}</span>
        {exitCode !== null && <span id="command-exit-code">Exit code {exitCode}</span>}
      </div>
      <div className="select-text space-y-1 break-all">
        <div id="command-agent">{agent}{title && ` / ${title}`}</div>
        <div id="command-chat">Chat ID {session}</div>
        {summary !== full && summary !== tool.title && <div id="command-action" className="font-medium text-zinc-100">{summary}</div>}
        {purpose && purpose !== summary && <div id="command-purpose">{purpose}</div>}
        <div>Project {project}</div>
        {cwd && <div>Working directory {cwd}</div>}
      </div>
      <Section label={full ? "Command" : details === tool.title ? "Tool (no arguments received)" : tool.title + " arguments"} text={details} id="command-copy" />
      <pre id="command-text" className={block + " max-h-[32vh]"}>{preview}</pre>
      <Section label="Output" text={output} id="command-output-copy" />
      <pre id="command-output" ref={scroll} className={block + " max-h-[34vh] min-h-24"}
        onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 8; }}>
        {output || (status === "approval" ? "Awaiting approval in the chat." : status === "pending" ? "Waiting to start."
          : endedAt === undefined ? "Waiting for output\u2026" : "No output available")}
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
