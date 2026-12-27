import { CircleAlert, GitBranch, Search, Sparkles, X } from "lucide-react";
import { fileName } from "../../lib/paths";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import type { Filters } from "./dashboard-filter";
import { useDashboardState } from "./dashboard-state";
import { IconButton } from "./DashboardParts";
import type { DashboardLayout } from "./dashboard-view";
import type { Dashboard } from "./useDashboard";

type Props = {
  filters: Filters;
  data: Dashboard;
  view: DashboardLayout;
  briefOpen: boolean;
  onBrief: () => void;
};

export function DashboardFilters({ filters: { query, projectId, filter }, data, view, briefOpen, onBrief }: Props) {
  const insights = view === "insights";
  const update = useDashboardState.setState;
  const clear = () => {
    update({ query: "" });
    document.getElementById("dashboard-search")?.focus();
  };
  return (
    <div id="dashboard-filters" className="flex flex-wrap items-center gap-2">
      {!insights ? (
        <div id="dashboard-find" className="flex h-8 min-w-0 flex-[1_1_13rem] items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/50 px-2 focus-within:border-sky-500">
          <Search id="dashboard-search-icon" size={14} className="shrink-0 text-zinc-400" />
          <input
            id="dashboard-search"
            type="text"
            value={query}
            placeholder="Find a chat, command or question"
            aria-label="Find a chat, command or question"
            aria-keyshortcuts="/"
            onChange={(event) => update({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              if (query) clear();
              else document.getElementById("dashboard-toolbar-view-" + view)?.focus();
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-100 outline-none placeholder:text-zinc-500"
          />
          {query ? <IconButton id="dashboard-search-clear" icon={X} label="Clear search" className="size-5" onClick={clear} />
            : <kbd id="dashboard-search-key" className="rounded border border-zinc-700 px-1 font-sans text-[11px] text-zinc-400">/</kbd>}
        </div>
      ) : null}
      <select
        id="dashboard-project"
        aria-label="Filter by project"
        title={data.places.find((p) => p.id === projectId)?.path ?? "All projects"}
        value={projectId ?? ""}
        onChange={(event) => update({ projectId: event.target.value || null })}
        className={cn("h-8 min-w-0 max-w-48 truncate rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:border-zinc-700 focus-visible:outline-1 focus-visible:outline-sky-500", projectId && "border-sky-500/60 text-sky-300")}
      >
        <option id="dashboard-project-all" value="">All projects</option>
        {data.places.map(({ id, name, path }) => (
          <option id={"dashboard-project-" + id} key={id} value={id} title={path}>{data.projects.some((p) => p.id === id) ? name || fileName(path) : "Workspace · " + name}</option>
        ))}
      </select>
      {!insights ? (
        <div id="dashboard-quick-filters" className="flex gap-0.5">
          <IconButton id="dashboard-show-edited" icon={GitBranch} label="Edited projects only" aria-pressed={filter === "edited"}
            className="size-8 aria-pressed:bg-sky-500/15 aria-pressed:text-sky-300"
            onClick={() => update({ filter: filter === "edited" ? "all" : "edited" })} />
          <IconButton id="dashboard-needs-attention" icon={CircleAlert} label="Needs attention only" aria-pressed={filter === "attention"}
            className="size-8 aria-pressed:bg-sky-500/15 aria-pressed:text-sky-300"
            onClick={() => update({ filter: filter === "attention" ? "all" : "attention" })} />
        </div>
      ) : null}
      {view === "dashboard" ? (
        <Button id="dashboard-brief-toggle" size="sm" variant="secondary" aria-expanded={briefOpen}
          aria-controls={briefOpen ? "dashboard-brief" : undefined} onClick={onBrief} className="ml-auto h-8">
          <Sparkles id="dashboard-brief-icon" size={13} /> AI brief
        </Button>
      ) : null}
    </div>
  );
}
