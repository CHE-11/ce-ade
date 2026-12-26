import { Columns3, LayoutDashboard, ListTree } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../../lib/cn";
import type { ProjectsBoardGroup, ProjectsTabLayout } from "./projects-tab-view";

const VIEWS: { id: ProjectsTabLayout; label: string; icon: typeof ListTree }[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "board", label: "Board", icon: Columns3 },
  { id: "tree", label: "Tree", icon: ListTree },
];

const GROUPS: { id: ProjectsBoardGroup; label: string }[] = [
  { id: "status", label: "Status" },
  { id: "project", label: "Project" },
  { id: "provider", label: "Provider" },
];

type Props = {
  id: string;
  view: ProjectsTabLayout;
  boardGroup: ProjectsBoardGroup;
  waiting: number;
  running: number;
  actions?: ReactNode;
  onView: (view: ProjectsTabLayout) => void;
  onBoardGroup: (group: ProjectsBoardGroup) => void;
};

export function ProjectsTabToolbar({ id, view, boardGroup, waiting, running, actions, onView, onBoardGroup }: Props) {
  return (
    <div id={id} className="flex shrink-0 flex-col border-b border-zinc-800">
      <div id={`${id}-bar`} className="flex h-10 min-w-0 items-center gap-3 overflow-x-auto px-3">
        <h1 id={`${id}-title`} className="shrink-0 text-[13px] font-medium text-zinc-100">Projects</h1>
        <div
          id={`${id}-views`}
          role="tablist"
          aria-label="Projects views"
          className="flex rounded-md bg-zinc-900 p-0.5"
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (!event.key.startsWith("Arrow") && event.key !== "Home" && event.key !== "End") return;
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='tab']")];
            const index = buttons.findIndex((button) => button === event.target || button.contains(event.target as Node));
            if (index < 0) return;
            let next = index;
            if (event.key === "Home") next = 0;
            else if (event.key === "End") next = buttons.length - 1;
            else if (event.key === "ArrowLeft") next = (index + buttons.length - 1) % buttons.length;
            else if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
            else return;
            event.preventDefault();
            buttons[next]?.focus();
            const chosen = VIEWS[next];
            if (chosen) onView(chosen.id);
          }}
        >
          {VIEWS.map((item) => {
            const Icon = item.icon;
            const selected = item.id === view;
            return (
              <button
                id={`${id}-view-${item.id}`}
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={item.label}
                onClick={() => onView(item.id)}
                className={cn(
                  "flex h-6 items-center gap-1.5 rounded px-2 text-[12px] focus-visible:outline-1 focus-visible:outline-sky-500",
                  selected ? "bg-zinc-800 font-medium text-zinc-100" : "text-zinc-500 hover:text-zinc-200",
                )}
              >
                <Icon id={`${id}-view-${item.id}-icon`} size={13} />
                <span id={`${id}-view-${item.id}-label`}>{item.label}</span>
              </button>
            );
          })}
        </div>
        <p id={`${id}-pulse`} className="ml-auto hidden shrink-0 items-center gap-2 text-[11px] tabular-nums text-zinc-500 sm:flex">
          <span id={`${id}-pulse-waiting`} className={waiting ? "text-amber-300" : undefined}>
            {waiting} waiting
          </span>
          <span id={`${id}-pulse-running`} className={running ? "text-sky-300" : undefined}>
            {running} running
          </span>
        </p>
        {actions ? <div id={`${id}-actions`} className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
      </div>
      {view === "board" ? (
        <div id={`${id}-groups`} role="toolbar" aria-label="Board columns" className="flex h-8 items-center gap-1 border-t border-zinc-800/80 px-3">
          <span id={`${id}-groups-label`} className="pr-1 text-[11px] text-zinc-500">Group by</span>
          {GROUPS.map((item) => {
            const selected = item.id === boardGroup;
            return (
              <button
                id={`${id}-group-${item.id}`}
                key={item.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onBoardGroup(item.id)}
                className={cn(
                  "h-6 rounded px-2 text-[11px] focus-visible:outline-1 focus-visible:outline-sky-500",
                  selected ? "bg-zinc-800 font-medium text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
