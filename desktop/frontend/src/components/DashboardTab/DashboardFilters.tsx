import { Bot, FolderGit2, GitBranch, Search, Sparkles, X } from "lucide-react";
import { useMemo } from "react";
import { cn } from "../../lib/cn";
import { fileName } from "../../lib/paths";
import { Button } from "../Button";
import { Combobox } from "../Combobox";
import { cardWaiting } from "./dashboard-cards";
import { clearFilters, type DashboardFilter, type Filters } from "./dashboard-filter";
import { useDashboardState } from "./dashboard-state";
import { IconButton, ProviderIcon } from "./DashboardParts";
import type { DashboardLayout } from "./dashboard-view";
import type { Dashboard } from "./useDashboard";

type Props = {
  filters: Filters;
  data: Dashboard;
  view: DashboardLayout;
  briefOpen: boolean;
  onBrief: () => void;
};

export function DashboardFilters({ filters: { query, projectId, filter, provider = null }, data, view, briefOpen, onBrief }: Props) {
  const insights = view === "insights";
  const runs = view === "runs";
  const update = useDashboardState.setState;
  const clearSearch = () => {
    update({ query: "" });
    document.getElementById("dashboard-search")?.focus();
  };

  const providers = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of data.cards) {
      const key = card.agent.trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, card.agentLabel || card.agent);
    }
    for (const item of data.reviews) {
      const key = item.chat.agent?.trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, item.chat.agentLabel || item.chat.agent || key);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" }));
  }, [data.cards, data.reviews]);

  const counts = useMemo(() => {
    const attention = data.reviews.length + data.cards.filter((c) => !c.approval && !c.question && (cardWaiting(c) || c.kind === "failure")).length;
    const edited = data.projects.filter((p) => p.git?.dirty).length;
    return { attention, edited };
  }, [data.cards, data.projects, data.reviews]);

  const activeFilters = Boolean(query.trim() || projectId || provider || filter !== "all");
  const chips: { id: DashboardFilter; label: string; count?: number }[] = [
    { id: "all", label: "All" },
    { id: "attention", label: "Needs attention", count: counts.attention },
    { id: "edited", label: "Dirty repos", count: counts.edited },
  ];

  return (
    <div id="dashboard-filters" className="flex flex-wrap items-center gap-2">
      {!insights ? (
        <div
          id="dashboard-find"
          className="flex h-8 min-w-0 flex-[1_1_13rem] items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/50 px-2 focus-within:border-sky-500"
        >
          <Search id="dashboard-search-icon" size={14} className="shrink-0 text-zinc-400" />
          <input
            id="dashboard-search"
            type="text"
            value={query}
            placeholder={runs ? "Filter swarms, runaway tasks or terminal runs" : "Find a chat, command or question"}
            aria-label={runs ? "Filter runs and tasks" : "Find a chat, command or question"}
            aria-keyshortcuts="/"
            onChange={(event) => update({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              if (query) clearSearch();
              else document.getElementById("dashboard-toolbar-view-" + view)?.focus();
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-100 outline-none placeholder:text-zinc-500"
          />
          {query ? (
            <IconButton id="dashboard-search-clear" icon={X} label="Clear search" className="size-5" onClick={clearSearch} />
          ) : (
            <kbd id="dashboard-search-key" className="rounded border border-zinc-700 px-1 font-sans text-[11px] text-zinc-400">/</kbd>
          )}
        </div>
      ) : null}

      <Combobox
        id="dashboard-project"
        aria-label="Filter by project"
        searchLabel="Search projects"
        searchable={data.places.length >= 6}
        title={data.places.find((p) => p.id === projectId)?.path ?? "All projects"}
        value={projectId ?? ""}
        onValueChange={(value) => update({ projectId: value || null })}
        placeholderIcon={<FolderGit2 id="dashboard-project-placeholder-icon" size={13} className="shrink-0 text-zinc-400" />}
        iconFor={(value) => {
          if (!value) return <FolderGit2 id="dashboard-project-all-icon" size={13} className="shrink-0 text-zinc-400" />;
          const proj = data.projects.find((p) => p.id === value);
          return proj?.git && !proj.git.error
            ? <GitBranch id={`dashboard-project-${value}-icon`} size={13} className={cn("shrink-0", proj.git.dirty ? "text-amber-300" : "text-zinc-400")} />
            : <FolderGit2 id={`dashboard-project-${value}-icon`} size={13} className="shrink-0 text-zinc-400" />;
        }}
        className={cn(
          "h-8 max-w-52 border-zinc-800 bg-zinc-950 font-normal text-zinc-300 hover:border-zinc-700",
          projectId && "border-sky-500/60 bg-sky-500/5 text-sky-300",
        )}
      >
        <option id="dashboard-project-all" value="">All projects</option>
        {data.places.map(({ id, name, path }) => {
          const proj = data.projects.find((p) => p.id === id);
          const label = proj ? name || fileName(path) : "Workspace · " + name;
          return (
            <option id={"dashboard-project-" + id} key={id} value={id}>
              {label}
            </option>
          );
        })}
      </Combobox>

      {!insights && !runs && providers.length > 1 ? (
        <Combobox
          id="dashboard-provider"
          aria-label="Filter by provider"
          title={provider ? `Provider: ${providers.find(([k]) => k === provider)?.[1] ?? provider}` : "All providers"}
          value={provider ?? ""}
          onValueChange={(value) => update({ provider: value || null })}
          iconFor={(value) => value
            ? <ProviderIcon id={`dashboard-provider-${value}-icon`} agent={value} className="size-3.5" />
            : <Bot id="dashboard-provider-all-icon" size={13} className="shrink-0 text-zinc-400" />}
          className={cn(
            "h-8 max-w-44 border-zinc-800 bg-zinc-950 font-normal text-zinc-300 hover:border-zinc-700",
            provider && "border-sky-500/60 bg-sky-500/5 text-sky-300",
          )}
        >
          <option id="dashboard-provider-all" value="">All providers</option>
          {providers.map(([key, label]) => (
            <option id={"dashboard-provider-" + key} key={key} value={key}>{label}</option>
          ))}
        </Combobox>
      ) : null}

      {!insights && !runs ? (
        <div id="dashboard-status-chips" role="group" aria-label="Quick status filters" className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/40 p-0.5">
          {chips.map((chip) => {
            const active = filter === chip.id;
            return (
              <button
                id={`dashboard-filter-${chip.id}`}
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => update({ filter: chip.id })}
                className={cn(
                  "flex h-6 items-center gap-1.5 rounded px-2 text-xs whitespace-nowrap focus-visible:outline-1 focus-visible:outline-sky-500",
                  active ? "bg-zinc-800 font-medium text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                <span id={`dashboard-filter-${chip.id}-label`}>{chip.label}</span>
                {chip.count !== undefined && chip.count > 0 ? (
                  <span
                    id={`dashboard-filter-${chip.id}-count`}
                    className={cn(
                      "text-[11px] tabular-nums",
                      chip.id === "attention" ? "text-amber-300" : active ? "text-zinc-200" : "text-zinc-500",
                    )}
                  >
                    {chip.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {activeFilters && !insights ? (
        <button
          id="dashboard-filters-reset"
          type="button"
          onClick={() => update(clearFilters)}
          className="flex h-8 items-center gap-1 rounded-md px-2 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500"
        >
          <X id="dashboard-filters-reset-icon" size={12} />
          <span id="dashboard-filters-reset-label">Reset</span>
        </button>
      ) : null}

      {view === "dashboard" ? (
        <Button
          id="dashboard-brief-toggle"
          size="sm"
          variant="secondary"
          aria-expanded={briefOpen}
          aria-controls={briefOpen ? "dashboard-brief" : undefined}
          onClick={onBrief}
          className="ml-auto h-8"
        >
          <Sparkles id="dashboard-brief-icon" size={13} /> AI brief
        </Button>
      ) : null}
    </div>
  );
}
