import { ChevronDown, ChevronRight, FileText, Play, X } from "lucide-react";
import { useState } from "react";
import { useAgents, type SessionState } from "../../lib/stores/agents";
import { AgentMarkdown } from "./AgentMarkdown";

type Props = {
  id: string;
  project: string | null;
  markdown: string;
  busy: boolean;
  building: boolean;
  disabled: boolean;
  filename: string;
  onEdit: () => void;
  onDiscard: () => void;
  onBuild: () => void;
};

const action = "rounded px-2 py-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40";

export function AgentPlan({ id, project, markdown, busy, building, disabled, filename, onEdit, onDiscard, onBuild }: Props) {
  const [open, setOpen] = useState(true);
  const [discard, setDiscard] = useState<Pick<SessionState, "key" | "plan">[] | null>(null);
  if (building) {
    return <div id={id} role="status" className="mb-2 px-2 py-1.5 text-xs text-zinc-300">Building plan</div>;
  }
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
            <button type="button" className={action} onClick={() => setDiscard(null)}>Cancel</button>
            <button type="button" className="rounded bg-red-900 px-2 py-1 text-white" disabled={busy} onClick={onDiscard}>Discard draft</button>
            {discard.length > 1 && (
              <button type="button" className={action} disabled={busy} onClick={() => {
                const store = useAgents.getState();
                for (const { key, plan } of discard) {
                  if (store.states[key]?.plan === plan) store.editPlan(key, null);
                }
                setDiscard(null);
              }}>Discard all {discard.length} idle drafts in this project</button>
            )}
          </>
        ) : (
          <>
            <button id={`${id}-edit`} type="button" className={action} onClick={onEdit}>Edit</button>
            <button id={`${id}-build`} type="button" disabled={disabled || busy || !markdown.trim()}
              title="Send this draft in Agent mode using your configured permissions"
              className="flex items-center gap-1 rounded bg-sky-600 px-2 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
              onClick={onBuild}>
              <Play size={12} /> Build
            </button>
            <button type="button" className={action} aria-label="Discard plan" title="Discard plan or clean up idle drafts" disabled={busy}
              onClick={() => setDiscard(Object.values(useAgents.getState().states)
                .filter((chat) => chat.plan && !chat.running && !chat.queue.length)
                .map(({ key, plan }) => ({ key, plan })))}><X size={13} /></button>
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
