import { Files, GitBranch, Search, Settings, Shield, Sparkles, type LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { keybindingLabel } from "../../lib/commands";
import { useLayout, type SideView } from "../../lib/stores/layout";

type Props = {
  changedFiles: number;
  agentBusy: boolean;
  onOpenSettings: () => void;
};

const VIEWS: { view: SideView; label: string; icon: LucideIcon; keybinding: string }[] = [
  { view: "explorer", label: "Explorer", icon: Files, keybinding: "Mod+Shift+E" },
  { view: "search", label: "Search", icon: Search, keybinding: "Mod+Shift+F" },
  { view: "scm", label: "Source Control", icon: GitBranch, keybinding: "Mod+Shift+G" },
  { view: "security", label: "Security", icon: Shield, keybinding: "" },
];

const railButton = "relative flex size-11 items-center justify-center text-zinc-500 transition-colors hover:text-zinc-200";

export function ActivityRail({ changedFiles, agentBusy, onOpenSettings }: Props) {
  const sideView = useLayout((state) => state.sideView);
  const sideOpen = useLayout((state) => state.sideOpen);
  const agentOpen = useLayout((state) => state.agentOpen);

  return (
    <nav id="activity-rail" aria-label="Views" className="flex w-11 shrink-0 flex-col items-center border-r border-zinc-800 bg-zinc-950">
      {VIEWS.map(({ view, label, icon: Icon, keybinding }) => {
        const active = sideOpen && sideView === view;
        return (
          <button
            id={`rail-${view}`}
            key={view}
            type="button"
            aria-label={label}
            aria-pressed={active}
            title={keybinding ? `${label} (${keybindingLabel(keybinding)})` : label}
            onClick={() => useLayout.getState().toggleSideView(view)}
            className={cn(railButton, active && "rail-button-active")}
          >
            <Icon id={`rail-${view}-icon`} size={20} strokeWidth={1.5} />
            {view === "scm" && changedFiles > 0 ? (
              <span
                id="rail-scm-badge"
                className="absolute right-1 bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-sky-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums"
              >
                {changedFiles > 99 ? "99+" : changedFiles}
              </span>
            ) : null}
          </button>
        );
      })}
      <div id="activity-rail-spacer" className="flex-1" />
      <button
        id="rail-agent"
        type="button"
        aria-label="Agent"
        aria-pressed={agentOpen}
        title={`Agent panel (${keybindingLabel("Mod+Alt+B")})`}
        onClick={() => useLayout.getState().toggleAgent()}
        className={cn(railButton, agentOpen && "text-violet-300")}
      >
        <Sparkles id="rail-agent-icon" size={20} strokeWidth={1.5} />
        {agentBusy ? <span id="rail-agent-busy" className="agent-pulse absolute top-2 right-2 size-2 rounded-full bg-violet-400" /> : null}
      </button>
      <button
        id="rail-settings"
        type="button"
        aria-label="Settings"
        title={`Settings (${keybindingLabel("Mod+Comma")})`}
        onClick={onOpenSettings}
        className={cn(railButton, "mb-1")}
      >
        <Settings id="rail-settings-icon" size={20} strokeWidth={1.5} />
      </button>
    </nav>
  );
}
