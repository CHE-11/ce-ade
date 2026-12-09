import { Command, PanelBottom, PanelLeft, PanelRight, Search } from "lucide-react";
import type { Project } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { keybindingLabel } from "../../lib/commands";
import { useLayout } from "../../lib/stores/layout";
import { AppLogo } from "../AppLogo";
import { ProjectSwitcher } from "./ProjectSwitcher";

type Props = {
  active: Project | null;
  onOpenProject: (id: string) => void;
  onAddProject: () => void;
  onCloneProject: () => void;
  onCloseProject: () => void;
  onQuickOpen: () => void;
  onCommands: () => void;
};

const toggleClass = "flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200";

export function TopBar({ active, onOpenProject, onAddProject, onCloneProject, onCloseProject, onQuickOpen, onCommands }: Props) {
  const sideOpen = useLayout((state) => state.sideOpen);
  const bottomOpen = useLayout((state) => state.bottomOpen);
  const agentOpen = useLayout((state) => state.agentOpen);

  return (
    <header id="top-bar" className="flex h-10 shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-2 select-none">
      <AppLogo id="top-bar-logo" className="size-5 shrink-0" />
      <ProjectSwitcher active={active} onOpen={onOpenProject} onAdd={onAddProject} onClone={onCloneProject} onClose={onCloseProject} />
      <div id="top-bar-center" className="flex min-w-0 flex-1 justify-center">
        <button
          id="top-bar-quick-open"
          type="button"
          onClick={onQuickOpen}
          disabled={!active}
          className="flex h-7 w-full max-w-md min-w-0 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-500 hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-40"
        >
          <Search id="top-bar-quick-open-icon" size={13} className="shrink-0" />
          <span id="top-bar-quick-open-label" className="min-w-0 flex-1 truncate text-left">
            {active ? `Search ${active.name}` : "Open a project to search"}
          </span>
          <kbd id="top-bar-quick-open-kbd" className="shrink-0 rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500">
            {keybindingLabel("Mod+P")}
          </kbd>
        </button>
      </div>
      <div id="top-bar-actions" className="flex shrink-0 items-center gap-0.5">
        <button
          id="top-bar-commands"
          type="button"
          title={`Command palette (${keybindingLabel("Mod+Shift+P")})`}
          aria-label="Command palette"
          onClick={onCommands}
          className={toggleClass}
        >
          <Command id="top-bar-commands-icon" size={15} strokeWidth={1.75} />
        </button>
        <button
          id="top-bar-toggle-side"
          type="button"
          title={`Toggle side panel (${keybindingLabel("Mod+B")})`}
          aria-label="Toggle side panel"
          aria-pressed={sideOpen}
          onClick={() => useLayout.getState().toggleSide()}
          className={cn(toggleClass, sideOpen && "text-zinc-200")}
        >
          <PanelLeft id="top-bar-toggle-side-icon" size={15} strokeWidth={1.75} />
        </button>
        <button
          id="top-bar-toggle-bottom"
          type="button"
          title={`Toggle terminal panel (${keybindingLabel("Mod+J")})`}
          aria-label="Toggle bottom panel"
          aria-pressed={bottomOpen}
          onClick={() => useLayout.getState().toggleBottom()}
          className={cn(toggleClass, bottomOpen && "text-zinc-200")}
        >
          <PanelBottom id="top-bar-toggle-bottom-icon" size={15} strokeWidth={1.75} />
        </button>
        <button
          id="top-bar-toggle-agent"
          type="button"
          title={`Toggle agent panel (${keybindingLabel("Mod+Alt+B")})`}
          aria-label="Toggle agent panel"
          aria-pressed={agentOpen}
          onClick={() => useLayout.getState().toggleAgent()}
          className={cn(toggleClass, agentOpen && "text-zinc-200")}
        >
          <PanelRight id="top-bar-toggle-agent-icon" size={15} strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}
