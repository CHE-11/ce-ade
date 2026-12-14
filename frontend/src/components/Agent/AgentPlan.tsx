import { ChevronDown, ChevronRight, FileText, Play, X } from "lucide-react";
import { useState } from "react";
import { AgentMarkdown } from "./AgentMarkdown";

type Props = {
  id: string;
  project: string | null;
  markdown: string;
  busy: boolean;
  disabled: boolean;
  filename: string;
  onEdit: () => void;
  onDiscard: () => void;
  onBuild: () => void;
};

const action = "rounded px-2 py-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40";

export function AgentPlan({ id, project, markdown, busy, disabled, filename, onEdit, onDiscard, onBuild }: Props) {
  const [open, setOpen] = useState(true);
  const [discard, setDiscard] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section id={id} className="mb-2 min-w-0 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 text-xs">
      <div className="flex flex-wrap items-center gap-1 p-1.5">
        <button id={`${id}-toggle`} type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          title="Temporary Markdown draft in this chat" className="flex min-w-0 flex-1 items-center gap-1.5 text-zinc-200">
          <Chevron size={13} /><FileText size={14} className="text-yellow-400" />
          <span className="truncate" title={filename}>{filename}</span>
        </button>
        {discard ? (
          <>
            <button type="button" className={action} onClick={() => setDiscard(false)}>Cancel</button>
            <button type="button" className="rounded bg-red-900 px-2 py-1 text-white" disabled={busy} onClick={onDiscard}>Discard draft</button>
          </>
        ) : (
          <>
            <button id={`${id}-edit`} type="button" className={action} onClick={onEdit}>Edit</button>
            <button id={`${id}-build`} type="button" disabled={disabled || busy || !markdown.trim()}
              title="Send this draft in Agent mode using your configured permissions"
              className="flex items-center gap-1 rounded bg-sky-600 px-2 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
              onClick={() => { onBuild(); setOpen(false); }}>
              <Play size={12} /> Build
            </button>
            <button type="button" className={action} aria-label="Discard plan" disabled={busy} onClick={() => setDiscard(true)}><X size={13} /></button>
          </>
        )}
      </div>
      {open && (
        <div className="max-h-[32vh] overflow-auto border-t border-zinc-700 p-3">
          <AgentMarkdown id={`${id}-preview`} source={markdown} project={project} />
        </div>
      )}
    </section>
  );
}
