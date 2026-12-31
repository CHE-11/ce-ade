import { Bot, ChartColumn, Columns3, Inbox, LayoutDashboard, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import { Segmented } from "./DashboardParts";
import { writeDashboardView, type DashboardBoardGroup, type DashboardLayout, type DashboardView } from "./dashboard-view";

const VIEWS: { id: DashboardLayout; label: string; icon: LucideIcon }[] = [
  { id: "dashboard", label: "Overview", icon: LayoutDashboard },
  { id: "board", label: "Board", icon: Columns3 },
  { id: "insights", label: "Insights", icon: ChartColumn },
];

const GROUPS: { value: DashboardBoardGroup; label: string }[] = [
  { value: "status", label: "Status" },
  { value: "project", label: "Project" },
  { value: "provider", label: "Provider" },
];

type Props = {
  id: string;
  settings: DashboardView;
  waiting: number;
  actions: ReactNode;
  onReview: () => void;
  onShowAgent: () => void;
};

export function DashboardToolbar({ id, settings: { view, boardGroup }, waiting, actions, onReview, onShowAgent }: Props) {
  const onView = (view: DashboardLayout) => writeDashboardView({ view });
  return (
    <div id={id} className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-zinc-800 px-3 py-1.5 @2xl:grid @2xl:grid-cols-[1fr_auto_1fr] @2xl:px-5">
      <div id={id + "-leading"} className="flex items-center justify-self-start">
        <Button
          id={id + "-back-agent"}
          size="sm"
          variant="secondary"
          title="Back to Agent"
          aria-label="Back to Agent"
          onClick={onShowAgent}
          className="whitespace-nowrap focus-visible:outline-1 focus-visible:outline-sky-500"
        >
          <Bot id={id + "-back-agent-icon"} size={14} strokeWidth={1.75} aria-hidden="true" />
          <span id={id + "-back-agent-label"}>Back to Agent</span>
        </Button>
      </div>
      <div
        id={id + "-views"}
        role="tablist"
        aria-label="Dashboard views"
        className="flex items-center justify-self-center gap-0.5 @2xl:col-start-2"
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
              aria-controls={selected ? "dashboard-view" : undefined}
              aria-label={item.label}
              tabIndex={selected ? 0 : -1}
              title={item.label}
              onClick={() => onView(item.id)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] focus-visible:outline-1 focus-visible:outline-sky-500",
                selected ? "bg-zinc-800 font-medium text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
              )}
            >
              <Icon id={`${id}-view-${item.id}-icon`} size={14} />
              <span id={`${id}-view-${item.id}-label`} className={cn(!selected && "hidden @md:inline")}>{item.label}</span>
            </button>
          );
        })}
      </div>
      <div id={id + "-actions"} className="flex flex-wrap items-center justify-end gap-1.5">
        {waiting > 0 ? (
          <button id={id + "-review"} type="button" onClick={onReview} title="Show all waiting requests"
            aria-label={`Review ${waiting} waiting ${waiting === 1 ? "request" : "requests"}`}
            className="flex h-7 items-center gap-1.5 rounded-md bg-amber-500/10 px-2 text-xs font-medium text-amber-300 hover:bg-amber-500/20 focus-visible:outline-1 focus-visible:outline-amber-400">
            <Inbox id={id + "-review-icon"} size={14} />{waiting}<span id={id + "-review-text"} className="hidden @xl:inline">waiting</span>
          </button>
        ) : null}
        {actions}
      </div>
      {view === "board" ? (
        <div id={id + "-group-row"} className="col-span-full flex w-full flex-wrap items-center gap-2 py-0.5">
          <span id={id + "-groups-label"} className="text-xs text-zinc-400">Group by</span>
          <Segmented id={id + "-groups"} label="Board columns" value={boardGroup} options={GROUPS}
            onChange={(boardGroup) => writeDashboardView({ boardGroup })} />
        </div>
      ) : null}
    </div>
  );
}
