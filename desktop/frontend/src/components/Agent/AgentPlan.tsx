import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { ChevronDown, ChevronRight, FilePlus2, FileText, ListChecks, Loader2, Play, RefreshCw, X } from "lucide-react";
import { cn } from "../../lib/cn";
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
  onReload?: () => void;
  onEdit: () => void;
  onDiscard: () => void;
  onBuild: () => void;
};

const action = "rounded px-2 py-1 text-zinc-300 hover:bg-zinc-700 disabled:opacity-40";

export function AgentPlanDrop({ id, project, chatKey, highlighted, busy }: {
  id: string; project: string; chatKey: string; highlighted: boolean; busy: boolean;
}) {
  async function choose() {
    try {
      const path = await pickFile({ title: "Attach plan", defaultPath: project, multiple: false,
        filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdown"] }] });
      const store = useAgents.getState();
      if (path && store.project === project) await store.attachPlan(chatKey, path);
    } catch (error) { useAgents.getState().showNotice(String(error)); }
  }
  return (
    <div id={`${id}-row`} className="mb-2 flex min-w-0 items-stretch gap-1 text-xs">
      <button id={id} type="button" data-agent-composer="" data-plan-drop="" disabled={busy} onClick={choose}
        className={cn("flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-dashed px-2 focus-visible:outline-sky-400 disabled:opacity-50 data-[project-over]:border-sky-400 data-[project-over]:bg-sky-500/10",
          highlighted ? "border-sky-400 bg-sky-500/10 text-sky-200" : "border-zinc-700 text-zinc-400 enabled:hover:border-zinc-500 enabled:hover:text-zinc-200")}
        title="Link one Markdown file from this project. Every turn reads it. You and the agent can edit the original in any mode.">
        <ListChecks id={`${id}-icon`} size={14} className="shrink-0" />
        <span id={`${id}-label`} className="shrink-0 font-medium">Attach plan</span>
        <span id={`${id}-hint`} className="truncate text-[11px]">Drop Markdown · included every turn</span>
      </button>
      <button id={`${id}-new`} type="button" className={cn(action, "flex shrink-0 items-center gap-1")}
        title="Create a Markdown plan in .ce-ade/plans/ and open it in the editor" disabled={busy}
        onClick={() => void useAgents.getState().attachPlan(chatKey, null)}>
        <FilePlus2 id={`${id}-new-icon`} size={13} /> New plan
      </button>
    </div>
  );
}

export function AgentPlan({ id, isolated = false, project, markdown, busy, building, updating = false, workMode, disabled, filename, onReload, onEdit, onDiscard, onBuild }: Props) {
  const build = planBuildAction(workMode);
  const [open, setOpen] = useState(false);
  const [discard, setDiscard] = useState<Pick<SessionState, "key" | "plan">[] | null>(null);
  const { name, done, total, next } = planDetails(markdown);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section id={id} className="mb-2 min-w-0 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 text-xs">
      <div id={`${id}-toolbar`} className="flex flex-wrap items-center gap-1 p-1.5">
        <button id={`${id}-toggle`} type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          title="Expand or collapse the current plan" className="flex min-w-0 flex-1 items-center gap-1.5 text-zinc-200">
          <Chevron size={13} /><FileText size={14} className="text-yellow-400" />
          <span id={`${id}-title`} className="truncate" title={name + " · " + filename}>{name}</span>
          {updating ? (
            <span id={`${id}-live`} className="inline-flex shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              <Loader2 size={10} className="animate-spin" /> Live
            </span>
          ) : null}
        </button>
        {discard ? (
          <>
            <button id={`${id}-cancel`} type="button" className={action} onClick={() => setDiscard(null)}>Cancel</button>
            <button id={`${id}-confirm`} type="button" className="rounded bg-red-900 px-2 py-1 text-white" disabled={busy} onClick={onDiscard}>{onReload ? "Unlink plan" : "Archive draft"}</button>
            {discard.length > 1 && (
              <button id={`${id}-clear-all`} type="button" className={action} disabled={busy} onClick={() => {
                const store = useAgents.getState();
                for (const { key, plan } of discard) {
                  if (store.states[key]?.plan === plan) store.editPlan(key, null);
                }
                setDiscard(null);
              }}>Archive all {discard.length} idle drafts in this project</button>
            )}
          </>
        ) : (
          <>
            {onReload && <button id={`${id}-reload`} type="button" className={action} disabled={busy} onClick={onReload}
              title="Reload the original file" aria-label="Reload linked plan"><RefreshCw size={12} /></button>}
            <button id={`${id}-edit`} type="button" className={action} disabled={disabled} onClick={onEdit}>Edit</button>
            <button id={`${id}-build`} type="button" disabled={build.disabled || disabled || busy || !markdown.trim()}
              title={build.title}
              className="flex items-center gap-1 rounded bg-sky-600 px-2 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
              onClick={onBuild}>
              <Play size={12} /> {building ? "Building…" : done && next ? "Resume" : "Build"}
            </button>
            <button id={`${id}-clear`} type="button" className={action} aria-label="Clear plan" title={onReload ? "Clear plan, keeping the original file" : "Clear plan and archive draft"} disabled={busy}
              onClick={() => setDiscard(isolated || onReload ? [] : Object.values(useAgents.getState().states)
                .filter((chat) => chat.plan && !chat.plan.linkedPath && !chat.running && !chat.queue.length)
                .map(({ key, plan }) => ({ key, plan })))}><X size={13} /></button>
          </>
        )}
      </div>
      {onReload && <div id={`${id}-source`} className="truncate px-3 pb-1.5 text-[11px] text-zinc-400" title={filename}>
        {discard ? "The original file stays in place." : `Linked · edits save to ${filename}`}
      </div>}
      {total > 0 && (
        <div id={`${id}-progress`} className="flex items-center gap-2 px-3 pb-2 text-[11px] text-zinc-400" role="status">
          <progress id={`${id}-bar`} aria-label="Plan steps completed" className="h-1.5 w-16 shrink-0 accent-sky-400" value={done} max={total} />
          <span id={`${id}-count`} className="shrink-0 tabular-nums">{done}/{total}</span>
          <span id={`${id}-next`} className="truncate" title={next}>{next ? "Next · " + next : "Awaiting final verification"}</span>
        </div>
      )}
      {open && (
        <div id={`${id}-body`} className="max-h-[32vh] overflow-auto border-t border-zinc-700 p-3">
          <AgentMarkdown id={`${id}-preview`} source={markdown} project={project} />
        </div>
      )}
    </section>
  );
}
