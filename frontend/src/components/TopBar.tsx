import { AppWindow, Bot, Brain, Command, FilePenLine, FolderSearch, LayoutDashboard, MessageSquare, PanelBottom, PanelLeft, PanelRight, Search } from "lucide-react";
import { WindowControls } from "./WindowControls";
import type { Project } from "../../../types/git";
import { cn } from "../lib/cn";
import { useWaitingCount } from "../lib/agent/waiting-requests";
import { shortcutLabel } from "../lib/shortcuts";
import { knowledgeShortcutLabel } from "../lib/knowledge-shortcuts";
import { useSettings } from "../lib/stores/settings";
import { useLayout } from "../lib/stores/layout";
import { AppLogo } from "./AppLogo";
import { DevModeChip } from "./DevModeChip";
// import { AppMenuBar } from "./AppMenuBar";

const modes = [
  { id: "dashboard", label: "Dashboard", Icon: LayoutDashboard },
  { id: "agent", label: "Agent", Icon: Bot },
  { id: "chat", label: "Chat", Icon: MessageSquare },
  { id: "knowledge", label: "Knowledge", Icon: Brain },
  { id: "dumb", label: "Dumb", Icon: FilePenLine },
] as const;

export type WorkspaceMode = (typeof modes)[number]["id"];

type Props = {
  onNewWindow: () => void;
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  active?: Project | null;
  hasVault?: boolean;
  vaultShortcuts?: Record<string, string>;
  onQuickOpen?: () => void;
  onDeepSearch?: () => void;
  canDeepSearch?: boolean;
  onCommands?: () => void;
};

const toggleClass = "flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200";
export function TopBar({ onNewWindow, mode, onModeChange, active, hasVault, vaultShortcuts = {}, onQuickOpen, onDeepSearch, canDeepSearch, onCommands }: Props) {
  const keybindings = useSettings((state) => state.keybindings);
  const waiting = useWaitingCount();
  const dashboardShortcut = shortcutLabel("show-dashboard", keybindings);
  const knowledge = mode === "knowledge";
  const prefix = knowledge ? "top-bar-knowledge" : "top-bar";
  const searchLabel = knowledge ? "Search files" : active ? `Search ${active.name}` : "Open a project to search";
  const commandTitle = knowledge ? "Knowledge command palette" : "Command palette";
  const quickOpenLabel = knowledge ? knowledgeShortcutLabel("quick-switcher", vaultShortcuts, true) : shortcutLabel("quick-open", keybindings);
  const commandsLabel = knowledge ? knowledgeShortcutLabel("command-palette", vaultShortcuts) : shortcutLabel("command-palette", keybindings);
  const sideLabel = shortcutLabel("toggle-side", keybindings);
  const bottomLabel = shortcutLabel("toggle-bottom", keybindings);
  const rightLabel = shortcutLabel("toggle-right", keybindings);
  const railLabels = useLayout((state) => state.railLabels);
  const sideOpen = useLayout((state) => state.left.open && state.left.order.length > 0);
  const bottomOpen = useLayout((state) => state.bottomOpen);
  const rightOpen = useLayout((state) => state.right.open && state.right.order.length > 0);

  return (
    <header id="top-bar" className="relative flex h-10 shrink-0 items-center border-b border-zinc-800 bg-chrome select-none">
      <div id="top-bar-leading" data-tauri-drag-region className="flex h-full shrink-0 items-center gap-1 pl-2">
        <AppLogo id="top-bar-logo" className="pointer-events-none size-5 shrink-0" />
        <div id="top-bar-mode" role="group" aria-label="Workspace mode"
          className="mr-2 ml-4 flex h-7 shrink-0 overflow-hidden rounded-md border border-zinc-700 bg-zinc-900">
          {modes.map(({ id, label, Icon }, index) => {
            const selected = mode === id;
            const badge = id === "dashboard" ? waiting : 0;
            const description = badge ? `${label} · ${badge} ${badge === 1 ? "request" : "requests"} waiting` : label;
            const hideDivider = selected || (index > 0 && mode === modes[index - 1].id);
            return (
              <button
                id={`top-bar-mode-${id}`}
                key={id}
                type="button"
                title={id === "dashboard" && mode === "agent" && dashboardShortcut ? `${description} (${dashboardShortcut})` : description}
                aria-label={description}
                aria-pressed={selected}
                onClick={() => onModeChange(id)}
                className={cn(
                  "relative flex h-full items-center justify-center gap-1.5 px-2.5 text-xs whitespace-nowrap focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-500",
                  index > 0 && "before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-px",
                  index > 0 && (hideDivider ? "before:bg-transparent" : "before:bg-zinc-700"),
                  selected ? "bg-sky-500/20 font-medium text-sky-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
                )}
              >
                <Icon id={`top-bar-mode-${id}-icon`} size={14} strokeWidth={1.75} aria-hidden="true" />
                {railLabels && (
                  <span id={`top-bar-mode-${id}-label`} className={cn(id !== "dashboard" && "max-[1160px]:hidden")}>{label}</span>
                )}
                {badge > 0 && (
                  <span id="top-bar-dashboard-badge" aria-hidden="true"
                    className="min-w-4 rounded-full bg-amber-600 px-1 text-center text-[10px] leading-4 font-medium text-white tabular-nums">
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* {mode === "agent" && <AppMenuBar commands={commands} />} */}

        <DevModeChip id="tab-strip-dev-mode" />
      </div>
      <div id="top-bar-drag-left" data-tauri-drag-region className="h-full min-w-2 flex-1" />
      {(knowledge || mode === "agent") && <>
        <div id={prefix + "-center"} className="flex min-w-0 items-center gap-1">
          <button
            id={prefix + "-quick-open"}
            type="button"
            onClick={onQuickOpen}
            disabled={knowledge ? !hasVault : !active}
            title={quickOpenLabel ? `${searchLabel} (${quickOpenLabel})` : searchLabel}
            aria-label={searchLabel}
            className="@container flex h-7 w-56 min-w-10 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-500 hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-500"
          >
            <Search id={prefix + "-quick-open-icon"} size={13} className="shrink-0" />
            <span id={prefix + "-quick-open-label"} className="min-w-0 flex-1 truncate text-left">
              {searchLabel}
            </span>
            {quickOpenLabel ? (
              <kbd id={prefix + "-quick-open-kbd"} className="hidden shrink-0 @[12rem]:block rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500">
                {quickOpenLabel}
              </kbd>
            ) : null}
          </button>
          {!knowledge && (
            <button
              id="top-bar-deep-search"
              type="button"
              title="Deep Search"
              aria-label="Deep Search"
              onClick={onDeepSearch}
              disabled={!canDeepSearch}
              className="flex h-7 items-center rounded-md border border-zinc-800 bg-zinc-900 px-2 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-500"
            >
              <FolderSearch id="top-bar-deep-search-icon" size={14} strokeWidth={1.75} className="shrink-0" />
            </button>
          )}
          <button
            id={prefix + "-commands"}
            type="button"
            title={commandsLabel ? `${commandTitle} (${commandsLabel})` : commandTitle}
            aria-label={commandTitle}
            disabled={knowledge && !hasVault}
            onClick={onCommands}
            className="flex h-7 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-500"
          >
            <Command id={prefix + "-commands-icon"} size={14} strokeWidth={1.75} className="shrink-0" />
            {commandsLabel ? (
              <kbd id={prefix + "-commands-kbd"} className="hidden shrink-0 lg:block rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500">
                {commandsLabel}
              </kbd>
            ) : null}
          </button>
        </div>
        <div id={prefix + "-drag-right"} data-tauri-drag-region className="h-full min-w-2 flex-1" />
      </>}
      {mode === "agent" && <div id="top-bar-actions" className="flex shrink-0 items-center gap-0.5 pr-1">
        <button
          id="top-bar-toggle-side"
          type="button"
          title={sideLabel ? `Toggle primary side bar (${sideLabel})` : "Toggle primary side bar"}
          aria-label="Toggle primary side bar"
          aria-pressed={sideOpen}
          onClick={() => useLayout.getState().toggleSide("left")}
          className={cn(toggleClass, sideOpen && "text-zinc-200")}
        >
          <PanelLeft id="top-bar-toggle-side-icon" size={15} strokeWidth={1.75} />
        </button>
        <button
          id="top-bar-toggle-bottom"
          type="button"
          title={bottomLabel ? `Toggle terminal panel (${bottomLabel})` : "Toggle terminal panel"}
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
          title={rightLabel ? `Toggle secondary side bar (${rightLabel})` : "Toggle secondary side bar"}
          aria-label="Toggle secondary side bar"
          aria-pressed={rightOpen}
          onClick={() => useLayout.getState().toggleSide("right")}
          className={cn(toggleClass, rightOpen && "text-zinc-200")}
        >
          <PanelRight id="top-bar-toggle-agent-icon" size={15} strokeWidth={1.75} />
        </button>
      </div>}
      <button id="top-bar-new-window" type="button" onClick={onNewWindow}
        aria-label="New Window" title={`New Window ${shortcutLabel("new-window", keybindings)}`}
        className={cn(toggleClass, "h-7 w-auto shrink-0 px-3 focus-visible:outline-2 focus-visible:outline-sky-500")}>
        <AppWindow id="top-bar-new-window-icon" size={16} />
      </button>
      <WindowControls />
    </header>
  );
}
