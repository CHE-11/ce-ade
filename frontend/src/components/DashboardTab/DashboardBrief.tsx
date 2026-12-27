import { ArrowRight, Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { useSettings } from "../../lib/stores/settings";
import { Button } from "../Button";
import { useProjectsTreeView } from "../Panels/ProjectsPanel/useProjectsTreeView";
import { CompletionModelSelector } from "../Settings/CompletionModelSelector";
import { briefRows, type BriefRow } from "./brief";
import type { FilteredDashboard } from "./dashboard-filter";
import { closeBrief, requestBrief, useDashboardState } from "./dashboard-state";
import { Age, IconButton } from "./DashboardParts";

type Props = {
  id: string;
  visible: FilteredDashboard;
  onJump: (target: BriefRow["target"]) => void;
  onClose: () => void;
};

/** Briefs are a snapshot. A link stays actionable only while its original item is still shown. */
export function DashboardBrief({ id, visible, onJump, onClose }: Props) {
  const brief = useDashboardState((state) => state.brief);
  const { focusModel } = useProjectsTreeView();
  const fallback = useSettings((state) => state.aiChat.models.vercel || state.editor.completionModel);
  const [model, setModel] = useState(brief.status === "busy" || brief.status === "done" ? brief.model : focusModel || fallback);
  const rows = briefRows(visible.reviews, visible.cards, Date.now());
  const busy = brief.status === "busy";
  const done = brief.status === "done";
  const run = () => void requestBrief(rows, model);
  const close = () => {
    closeBrief();
    onClose();
  };
  return (
    <section id={id} aria-label="AI brief" className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
      <header id={id + "-header"} className="flex items-center gap-2">
        <Sparkles id={id + "-icon"} size={14} className="text-sky-300" />
        <h2 id={id + "-title"} className="text-[13px] font-medium text-zinc-100">AI brief</h2>
        {done ? <Age id={id + "-age"} at={brief.at} /> : null}
        <span id={id + "-model"} title={busy || done ? brief.model : model} className="min-w-0 flex-1 truncate text-xs text-zinc-400">
          {(busy || done ? brief.model : model).split("/").at(-1)}
        </span>
        {done ? <IconButton id={id + "-refresh"} label="Refresh brief for visible chats" icon={RefreshCw} onClick={run} disabled={!rows.length || !model} /> : null}
        <IconButton id={id + "-close"} label={busy ? "Cancel brief" : "Close brief"} icon={X} onClick={close} />
      </header>
      {busy ? (
        <p id={id + "-busy"} role="status" className="flex items-center gap-2 py-2 text-xs text-zinc-400">
          <Loader2 id={id + "-spinner"} size={13} className="motion-safe:animate-spin" /> Preparing your brief…
        </p>
      ) : done ? (
        <>
          <p id={id + "-headline"} role="status" className="my-2 text-[13px] text-zinc-200 select-text">{brief.brief.headline}</p>
          {brief.brief.lines.map(({ row, text }, index) => {
            const current = rows.find((item) => item.key === row.key && item.state === row.state);
            return (
              <button id={id + "-link-" + index} type="button" key={row.key}
                disabled={!current} title={current ? row.title : "This item has changed or is filtered out"}
                onClick={() => onJump(row.target)}
                className="flex w-full items-center gap-2 rounded py-1.5 text-left text-xs text-zinc-300 enabled:hover:text-sky-300 focus-visible:outline-1 focus-visible:outline-sky-500 disabled:opacity-50">
                <ArrowRight id={id + "-arrow-" + index} size={12} className="shrink-0" />
                <span id={id + "-item-" + index} className="min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</span>
                <span id={id + "-project-" + index} className="max-w-[30%] truncate text-zinc-400">{current ? row.project : "Out of date"}</span>
              </button>
            );
          })}
        </>
      ) : (
        <div id={id + "-options"} className="mt-1.5 space-y-2 text-xs text-zinc-400">
          {brief.status === "error" ? <p id={id + "-error"} role="alert" className="text-red-300 [overflow-wrap:anywhere]">{brief.message}</p> : null}
          {rows.length === 0 ? <p id={id + "-empty"}>A brief is available when you have requests, results or work in progress.</p> : (
            <>
              <p id={id + "-disclosure"}>Summarize {rows.length} visible {rows.length === 1 ? "item" : "items"}. Sends project names, chat titles, states and wait times to the selected model.</p>
              <CompletionModelSelector id={id + "-picker"} dense value={model} disabled={false} onChange={setModel} />
              <Button id={id + "-generate"} size="sm" variant="primary" disabled={!model.trim()} onClick={run}>{brief.status === "error" ? "Try again" : "Generate brief"}</Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
