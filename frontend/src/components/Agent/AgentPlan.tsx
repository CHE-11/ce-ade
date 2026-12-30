import { ChevronDown, ChevronRight, FileText, Loader2, Play, X } from "lucide-react";
import { useState } from "react";
import { useAgents, type SessionState } from "../../lib/stores/agents";
import { planDetails } from "../../lib/agent-plan";
import { planBuildAction, type WorkModeId } from "../../lib/agent-work-modes";
import { AgentMarkdown } from "./AgentMarkdown";

type Props = {
  id: string;
  project: string | null;
  markdown: string;
  busy: boolean;
  building: boolean;
  updating?: boolean;
  workMode: WorkModeId;
  disabled: boolean;
  filename: string;
  isolated?: boolean;
  onEdit: () => void;
  onDiscard: () => void;
  onBuild: () => void;
};

const action = "rounded px-2 py-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40";

export function AgentPlan({ id, isolated = false, project, markdown, busy, building, updating = false, workMode, disabled, filename, onEdit, onDiscard, onBuild }: Props) {
  const build = planBuildAction(workMode);
  const [open, setOpen] = useState(false);
  const [discard, setDiscard] = useState<Pick<SessionState, "key" | "plan">[] | null>(null);
  const { name, done, total, next } = planDetails(markdown);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section id={id} className="mb-2 min-w-0 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 text-xs">
      <div className="flex flex-wrap items-center gap-1 p-1.5">
        <button id={`${id}-toggle`} type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          title="Expand or collapse the current plan" className="flex min-w-0 flex-1 items-center gap-1.5 text-zinc-200">
          <Chevron size={13} /><FileText size={14} className="text-yellow-400" />
          <span className="truncate" title={name + " · " + filename}>{name}</span>
          {updating ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              <Loader2 size={10} className="animate-spin" />
              {workMode === "plan" && !building ? "Updating…" : "Live"}
            </span>
          ) : null}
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
            <button id={`${id}-build`} type="button" disabled={build.disabled || disabled || busy || !markdown.trim()}
              title={build.title}
              className="flex items-center gap-1 rounded bg-sky-600 px-2 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
              onClick={onBuild}>
              <Play size={12} /> {building ? "Building…" : done && next ? "Resume" : "Build"}
            </button>
            <button type="button" className={action} aria-label="Discard plan" title={isolated ? "Discard this plan" : "Discard plan or clean up idle drafts"} disabled={busy}
              onClick={() => setDiscard(isolated ? [] : Object.values(useAgents.getState().states)
                .filter((chat) => chat.plan && !chat.running && !chat.queue.length)
                .map(({ key, plan }) => ({ key, plan })))}><X size={13} /></button>
          </>
        )}
      </div>
      {total > 0 && (
        <div className="flex items-center gap-2 px-3 pb-2 text-[11px] text-zinc-400" role="status">
          <progress aria-label="Plan steps completed" className="h-1.5 w-16 shrink-0 accent-sky-400" value={done} max={total} />
          <span className="shrink-0 tabular-nums">{done}/{total}</span>
          <span className="truncate" title={next}>{next ? "Next · " + next : "Awaiting final verification"}</span>
        </div>
      )}
      {open && (
        <div className="max-h-[32vh] overflow-auto border-t border-zinc-700 p-3">
          <AgentMarkdown id={`${id}-preview`} source={markdown} project={project} />
        </div>
      )}
    </section>
  );
}
