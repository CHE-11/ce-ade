import { useState } from "react";
import { Activity, Bot, ChartNoAxesColumn, Files, GitBranch, ListChecks, PanelsTopLeft, SquareTerminal } from "lucide-react";
import { cn } from "../../../lib/cn";
import { groups, type SidekickView } from "../../../lib/sidekick-navigation";
import { useCommands } from "../../../lib/stores/commands";

const icons = {
  Overview: PanelsTopLeft, Plan: ListChecks, Agents: Bot, Commands: SquareTerminal,
  Changes: Files, Worktrees: GitBranch, Activity, "Chat Stats": ChartNoAxesColumn,
};
const allViews = Object.values(groups).flat();

function useRunningCount() {
  return useCommands(state => Object.keys(state.running).length);
}

export function RunningCount({ id }: { id: string }) {
  const count = useRunningCount();
  return count ? <span id={id} className="text-[11px] text-sky-400 tabular-nums">{count} running</span> : null;
}

type Props = { worktrees: boolean; id: string; view: SidekickView; go: (view: SidekickView) => void };

export function SidekickViewToolbar({ id, view, go, worktrees }: Props) {
  const views = allViews.filter(name => name !== "Worktrees" || worktrees);
  const running = useRunningCount();
  const [focused, setFocused] = useState<SidekickView | null>(null);
  return (
    <div id={id} className="@container mx-2 shrink-0 pb-1">
      <div id={id + "-toolbar"} role="toolbar" aria-label="Sidekick views"
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
        }}
        className="grid grid-cols-4 gap-0.5 @min-[240px]:flex">
        {views.map((name, index) => {
          const Icon = icons[name];
          const selected = name === view;
          const item = id + "-" + name.replace(" ", "-");
          const busy = name === "Commands" && running > 0;
          return (
            <button id={item} key={name} type="button" aria-label={name} aria-pressed={selected}
              title={busy ? name + " (" + running + " running)" : name}
              tabIndex={(focused ?? view) === name ? 0 : -1}
              onFocus={() => setFocused(name)}
              className={cn(
                "relative flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md text-xs focus-visible:outline-1 focus-visible:outline-sky-500",
                selected
                  ? "bg-zinc-800 font-medium text-zinc-100 @min-[336px]:basis-20"
                  : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100",
              )}
              onClick={() => go(name)}
              onKeyDown={event => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (!event.key.startsWith("Arrow") && event.key !== "Home" && event.key !== "End") return;
                const buttons = event.currentTarget.parentElement!.querySelectorAll("button");
                const wrapped = buttons[4].offsetTop !== buttons[0].offsetTop;
                const step = wrapped ? 4 : 1;
                let next: number;
                switch (event.key) {
                  case "Home": next = 0; break;
                  case "End": next = views.length - 1; break;
                  case "ArrowLeft": next = index - 1; break;
                  case "ArrowRight": next = index + 1; break;
                  case "ArrowUp": next = index - step; break;
                  case "ArrowDown": next = index + step; break;
                  default: return;
                }
                event.preventDefault();
                buttons[(next + views.length) % views.length].focus();
              }}>
              <Icon size={16} aria-hidden="true" className="shrink-0"/>
              {selected && <span id={item + "-label"} className="hidden truncate @min-[336px]:block">{name}</span>}
              {busy && <span id={item + "-running"} aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-sky-400"/>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
