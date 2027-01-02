import { Combobox } from "@/components/Combobox";
import { useMemo, useState } from "react";
import { create } from "zustand";
import { checklist, planDetails, toggleStep } from "../../../lib/agent-plan";
import { planBuildAction } from "../../../lib/agent-work-modes";
import { activityKey } from "../../../lib/agent-activity";
import { sameProject } from "../../../lib/paths";
import { clearPlanArchive, openPlansFolder } from "../../../lib/git-client";
import { latestTurnItem, savedPlans, sessionKey, useAgents } from "../../../lib/stores/agents";
import { useEditor } from "../../../lib/stores/editor";
import { AgentMarkdown } from "../../Agent/AgentMarkdown";
import { cn } from "../../../lib/cn";
import { planConflict } from "./sidekick-model";
import { useShallow } from "zustand/react/shallow";

type Draft = { base: string; value: string; turn: string };
const drafts = create<Record<string, Draft | undefined>>(() => ({}));
export const action = "min-h-7 rounded px-2 py-1 text-xs hover:bg-zinc-800 focus-visible:outline-sky-400 disabled:opacity-40 aria-pressed:bg-zinc-800 aria-pressed:text-sky-400";
type Props = { project: string; id: string; agent: string; name: string; title: string };

export function ProjectPlans({ project, id }: Pick<Props, "project" | "id">) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  async function manage(target: "plans" | "archive" | "clear") {
    if (pending) return;
    if (target === "clear" && !window.confirm(`Move all archived chat plans for ${project} to the trash? Active plans and standalone files will stay in place.`)) return;
    setPending(true);
    setMessage("");
    try {
      if (target === "clear") {
        const count = await clearPlanArchive(project);
        setMessage(count ? `Moved ${count} archived ${count === 1 ? "plan" : "plans"} to the trash.` : "No archived chat plans to clear.");
      } else await openPlansFolder(project, target === "archive");
    } catch (error) { setMessage(String(error)); }
    finally { setPending(false); }
  }
  return <section id={id} className="space-y-1 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
    <h3 id={id+"-title"} className="font-medium text-zinc-200">Project plans</h3>
    <p id={id+"-description"}>Saved in <code id={id+"-path"}>.ce-ade/plans/</code>. Completed plans move to the archive after 14 days. Archiving or deleting a chat moves its plans there immediately.</p>
    <div id={id+"-actions"} className="-mx-2 flex flex-wrap gap-x-1 text-zinc-300">
      <button id={id+"-open"} type="button" className={action} disabled={pending} onClick={() => void manage("plans")}>Open folder</button>
      <button id={id+"-archive"} type="button" className={action} disabled={pending} onClick={() => void manage("archive")}>Open archive</button>
      <button id={id+"-clear"} type="button" className={action} disabled={pending} onClick={() => void manage("clear")}>Clear archive…</button>
    </div>
    {message && <p id={id+"-status"} role="status" className="break-words">{message}</p>}
  </section>;
}

export function PlanPanelView({ project, id, agent, name, title }: Props) {
  const key = sessionKey(agent, name);
  const owner = activityKey(project, agent, name);
  const draft = drafts(s => s[owner]);
  const setDraft = (value?: Draft) => drafts.setState({ [owner]: value });
  const { plan, running, busy, mode, ready, current } = useAgents(useShallow(s => {
    const chat = s.states[key];
    const entry = latestTurnItem(chat,"plan");
    return { plan: chat?.plan ?? savedPlans(project, agent, name).active, running: chat?.running,
      busy: !!(chat?.running || chat?.queue.length), mode: chat?.workMode ?? "agent",
      ready: !!s.runtime?.ready,
      current: entry?.kind === "plan" ? entry.entries.find(e => e.status === "in_progress")?.content : undefined };
  }));
  const [full, setFull] = useState(false);
  const [filter, setFilter] = useState("All");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  function closeDraft() {
    setDraft();
    requestAnimationFrame(()=>document.getElementById(id+"-edit")?.focus());
  }
  const md = plan?.markdown ?? "";
  const steps = useMemo(() => checklist(md), [md]);
  const info = planDetails(md);
  const target = steps.find(s => !s.done && s.label === current) ?? steps.find(s => !s.done);
  const conflict = draft && planConflict(draft,plan);
  const build = planBuildAction(mode);
  async function apply(value: string | null | true) {
    setPending(true);
    setError("");
    try {
      const store = useAgents.getState();
      if (!store.project || !sameProject(project, store.project)) return;
      if (!store.states[key]) await store.prepareSession(agent, name);
      const latest = useAgents.getState();
      if (!latest.project || !sameProject(project, latest.project)) return;
      const chat = latest.states[key];
      if (!chat?.plan || chat.plan.markdown !== md || chat.plan.turnId !== plan?.turnId || chat.running || chat.queue.length)
        throw new Error("Plan changed or chat is busy. Review the latest plan and retry.");
      if (value === true) latest.usePlan(key, chat.plan.turnId, true);
      else {
        latest.editPlan(key, value);
        if (draft && drafts.getState()[owner] === draft) closeDraft();
      }
    } catch (e) { setError(String(e)); }
    finally { setPending(false); }
  }
  const files = <ProjectPlans id={id+"-files"} project={project}/>;
  if (!plan && !draft) return <div id={id}>
    <p id={id+"-empty"} className="py-2 text-zinc-400">No current plan. Ask the agent to save a plan or checklist in this chat.</p>
    {files}
  </div>;
  const locked = busy || pending || !plan;
  const visible = steps.filter(s => filter === "All" || s.done === (filter === "Completed"));
  return <section id={id} className="min-w-0 space-y-2 py-2 text-xs break-words">
    <h3 id={id+"-title"} className="font-medium text-zinc-200">{info.name}</h3>
    <div id={id+"-progress"} className="flex flex-wrap items-center gap-2 text-zinc-400">
      {!!info.total && <><progress id={id+"-bar"} className="h-1 min-w-12 flex-1 accent-sky-500" value={info.done} max={info.total}/>
        {info.done}/{info.total} · {Math.round(info.done*100/info.total)}%</>}
      {running && (running.buildPlan ? "Building…" : "Updating…")}
    </div>
    {current && <p id={id+"-current"} className="text-sky-400">Current · {current}</p>}
    {error && <p id={id+"-error"} role="alert">{error}</p>}
    <div id={id+"-actions"} className="flex flex-wrap gap-1">
      {!draft && <>
        <button id={id+"-edit"} className={action} onClick={() => setDraft({ base: md, value: md, turn: plan!.turnId })}>Edit</button>
        <button id={id+"-build"} className={action} disabled={locked || !ready || build.disabled || !md.trim()} title={build.title} onClick={() => void apply(true)}>{info.done ? "Continue" : "Build"}</button>
        <button id={id+"-discard"} className={action} disabled={locked} onClick={() => { if (window.confirm(`Clear the plan for ${title} (${agent} / ${name})? ${plan?.linkedPath ? "The original file stays in place." : "The draft moves to the archive."}`)) void apply(null); }}>Clear</button>
      </>}
      <button id={id+"-open"} className={action} disabled={!plan} onClick={() => useEditor.getState().openPlan(agent,name)}>Open in Plan Editor</button>
    </div>
    {draft && <div id={id+"-draft"}>
      <textarea id={id+"-input"} autoFocus aria-label="Plan Markdown" className="min-h-64 w-full resize-y rounded bg-zinc-900 p-2 font-mono" value={draft.value} onChange={e => setDraft({...draft,value:e.target.value})}/>
      {conflict && <div id={id+"-conflict"} role="alert">The saved plan changed. Compare it below. Your draft is preserved.
        {plan && <button id={id+"-keep"} className={action} onClick={() => setDraft({...draft, base:md,turn:plan.turnId})}>Keep draft against latest</button>}
      </div>}
      <button id={id+"-save"} className={action} disabled={locked || conflict || !draft.value.trim()} onClick={() => void apply(draft.value)}>Save</button>
      <button id={id+"-cancel"} className={action} onClick={() => { if (draft.value === draft.base || window.confirm("Discard unsaved edits for "+title+"?")) closeDraft(); }}>Cancel</button>
      {busy && "Save when the chat is idle."}
    </div>}
    {!!steps.length && <div id={id+"-options"} className="flex flex-wrap items-center gap-1">
      <button id={id+"-mode"} className={action} onClick={() => setFull(!full)}>{full ? "Checklist" : "Full plan"}</button>
      {!full && <Combobox id={id+"-filter"} aria-label="Step status" value={filter} onValueChange={setFilter}>
        {["All","Incomplete","Completed"].map(v => <option id={id+"-"+v} key={v}>{v}</option>)}
      </Combobox>}
      {target && !conflict && <button id={id+"-jump"} className={action} onClick={() => {
        setFull(false); setFilter("All");
        requestAnimationFrame(() => {
          const el = document.getElementById(id+"-step-"+target.offset);
          const section = el?.closest("details");
          if (section) section.open = true;
          el?.focus(); el?.scrollIntoView({block:"nearest"});
        });
      }}>{target.label === current ? "Current step" : "Next step"}</button>}
    </div>}
    {full || !steps.length || conflict ? <AgentMarkdown id={id+"-markdown"} source={md} project={project}/> :
      Array.from(new Set(visible.map(s => s.group))).map(group => {
        const rows = visible.filter(s => s.group === group);
        return <details id={id+"-group-"+group} key={group} open>
          <summary id={id+"-heading-"+group} className="cursor-pointer py-1 font-medium">{rows[0].section || "Steps"}</summary>
          {rows.map(s => <label id={id+"-step-"+s.offset} key={s.offset} tabIndex={-1} className={cn("flex items-start gap-2 rounded px-1 py-1.5",s.done && "text-zinc-500",s === target && "bg-sky-500/10 text-sky-400")}>
            <input id={id+"-check-"+s.offset} className="mt-0.5" type="checkbox" checked={s.done} disabled={locked || !!draft} onChange={() => void apply(toggleStep(md,s.offset))}/>
            {s.label}
          </label>)}
        </details>;
      })}
    {files}
  </section>;
}
