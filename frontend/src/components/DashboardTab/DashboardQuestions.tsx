import { CircleCheck, CircleSlash, CircleX, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { relativeTo } from "@/lib/paths";
import { useChatQuestions, type ChatQuestion } from "../ChatMode/useChatQuestions";
import { matchesQuery } from "./dashboard-cards";
import type { Filters } from "./dashboard-filter";
import { Section } from "./DashboardParts";
import type { Dashboard } from "./useDashboard";

const marks = {
  Running: { icon: Loader2, color: "text-violet-300 motion-safe:animate-spin" },
  Finished: { icon: CircleCheck, color: "text-emerald-400" },
  Failed: { icon: CircleX, color: "text-red-300" },
  Stopped: { icon: CircleSlash, color: "text-zinc-400" },
};

export function useDashboardQuestions(data: Dashboard, { query, projectId, filter }: Filters) {
  const { local, managed } = useChatQuestions();
  const needle = query.trim().toLowerCase();
  return [...managed, ...local].filter(row => {
    if (filter === "attention" && row.status === "Running") return false;
    if (projectId || filter === "edited") {
      const path = row.path;
      if (!path || !data.projects.some(project => (!projectId || project.id === projectId)
        && (filter !== "edited" || project.git?.dirty) && relativeTo(project.path, path) !== null)) return false;
    }
    return matchesQuery(needle, row.prompt, row.source, row.path, row.model, row.status, row.status !== "Running" ? "unread" : "");
  }).sort((a, b) => Number(a.status === "Running") - Number(b.status === "Running"));
}

export function DashboardQuestions({ rows }: { rows: ChatQuestion[] }) {
  if (!rows.length) return null;
  return (
    <Section id="dashboard-questions" title="Chat questions" count={rows.length}>
      {rows.map(row => {
        const id = "dashboard-question-" + row.id;
        const { icon: Icon, color } = marks[row.status];
        const detail = [row.source, row.model].filter(Boolean).join(" · ");
        return (
          <button id={id} type="button" key={row.id} onClick={row.open}
            title={["Open in Chat", row.prompt, detail, row.path].filter(Boolean).join("\n")}
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-2 text-left hover:bg-zinc-900 focus-visible:bg-zinc-900">
            <Icon id={id + "-icon"} size={14} aria-hidden className={cn("shrink-0", color)} />
            <span id={id + "-body"} className="min-w-0 flex-1">
              <span id={id + "-prompt"} className="block truncate text-[13px] text-zinc-100">{row.prompt}</span>
              <span id={id + "-detail"} className="block truncate text-[11px] text-zinc-400">{detail}</span>
            </span>
            <span id={id + "-state"} className="flex shrink-0 flex-col items-end text-[11px] text-zinc-400 @sm:flex-row @sm:items-center @sm:gap-2">
              {row.status}
              {row.status !== "Running" && <span id={id + "-unread"} className="font-medium text-sky-300">Unread</span>}
            </span>
          </button>
        );
      })}
    </Section>
  );
}
