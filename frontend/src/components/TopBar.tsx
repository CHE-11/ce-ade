import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppWindow, Bot, Command, Computer, FolderSearch, MessageSquare, Minus, PanelBottom, PanelLeft, PanelRight, Search, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Project } from "../../../types/git";
import type { Command as AppCommand } from "../lib/commands";
import { cn } from "../lib/cn";
import { shortcutLabel } from "../lib/shortcuts";
import { useSettings } from "../lib/stores/settings";
import { useLayout } from "../lib/stores/layout";
import { AppLogo } from "./AppLogo";
import { AppMenuBar } from "./AppMenuBar";

const modes = [
  { id: "agent", label: "Agent mode", Icon: Bot },
  { id: "chat", label: "Chat mode", Icon: MessageSquare },
  { id: "computer-use", label: "Computer Use", Icon: Computer },
] as const;

export type WorkspaceMode = (typeof modes)[number]["id"];

type Props = {
  onNewWindow: () => void;
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  active: Project | null;
  commands: readonly AppCommand[];
  onQuickOpen: () => void;
  onDeepSearch: () => void;
  canDeepSearch: boolean;
  onCommands: () => void;
};

const toggleClass = "flex size-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200";
const captionClass = "flex h-10 w-11 items-center justify-center text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";

export function TopBar({ onNewWindow, mode, onModeChange, active, commands, onQuickOpen, onDeepSearch, canDeepSearch, onCommands }: Props) {
  const keybindings = useSettings((state) => state.keybindings);
  const quickOpenLabel = shortcutLabel("quick-open", keybindings);
  const commandsLabel = shortcutLabel("command-palette", keybindings);
  const sideLabel = shortcutLabel("toggle-side", keybindings);
  const bottomLabel = shortcutLabel("toggle-bottom", keybindings);
  const rightLabel = shortcutLabel("toggle-right", keybindings);
  const sideOpen = useLayout((state) => state.left.open && state.left.order.length > 0);
  const bottomOpen = useLayout((state) => state.bottomOpen);
  const rightOpen = useLayout((state) => state.right.open && state.right.order.length > 0);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let alive = true;
    void appWindow.isMaximized().then((value) => {
      if (alive) setMaximized(value);
    });
    const unlisten = appWindow.onResized(() => {
      void appWindow.isMaximized().then((value) => {
        if (alive) setMaximized(value);
      });
    });
    return () => {
      alive = false;
      void unlisten.then((stop) => stop());
    };
  }, []);

  const appWindow = getCurrentWindow();

  return (
    <header id="top-bar" className="relative flex h-10 shrink-0 items-center border-b border-zinc-800 bg-chrome select-none">
      <div id="top-bar-leading" data-tauri-drag-region className="flex h-full min-w-0 items-center gap-1 pl-2">
        <AppLogo id="top-bar-logo" className="pointer-events-none size-5 shrink-0" />
        <div id="top-bar-mode" role="group" aria-label="Workspace mode"
          className="mr-2 ml-4 flex shrink-0 gap-0.5 rounded-md border border-zinc-700 bg-zinc-900 p-0.5">
          {modes.map(({ id, label, Icon }) => (
            <button
              id={`top-bar-mode-${id}`}
              key={id}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={mode === id}
              onClick={() => onModeChange(id)}
              className={cn(
                "flex h-6 w-8 items-center justify-center rounded focus-visible:outline-2 focus-visible:outline-sky-500",
                mode === id ? "bg-sky-500/20 text-sky-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
              )}
            >
              <Icon id={`top-bar-mode-${id}-icon`} size={id === "chat" ? 14 : 16} aria-hidden="true" />
            </button>
          ))}
        </div>

        {mode === "agent" && <AppMenuBar commands={commands} />}

        {import.meta.env.DEV ? (
          <div id="tab-strip-dev-mode" className="flex shrink-0 items-center px-1">
            <span
              id="tab-strip-dev-mode-chip"
              className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-300"
            >
              DEV MODE
            </span>
          </div>
        ) : null}
      </div>
      <div id="top-bar-drag-left" data-tauri-drag-region className="h-full min-w-2 flex-1" />
      {mode === "agent" && <><div id="top-bar-center" className="flex shrink-0 items-center gap-1">
        <button
          id="top-bar-quick-open"
          type="button"
          onClick={onQuickOpen}
          disabled={!active}
          className="flex h-7 w-56 min-w-0 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-500 hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-40"
        >
          <Search id="top-bar-quick-open-icon" size={13} className="shrink-0" />
          <span id="top-bar-quick-open-label" className="min-w-0 flex-1 truncate text-left">
            {active ? `Search ${active.name}` : "Open a project to search"}
          </span>
          {quickOpenLabel ? (
            <kbd id="top-bar-quick-open-kbd" className="shrink-0 rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500">
              {quickOpenLabel}
            </kbd>
          ) : null}
        </button>
        <button
          id="top-bar-deep-search"
          type="button"
          title="Deep Search"
          aria-label="Deep Search"
          onClick={onDeepSearch}
          disabled={!canDeepSearch}
          className="flex h-7 items-center rounded-md border border-zinc-800 bg-zinc-900 px-2 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-40"
        >
          <FolderSearch id="top-bar-deep-search-icon" size={14} strokeWidth={1.75} className="shrink-0" />
        </button>
        <button
          id="top-bar-commands"
          type="button"
          title="Command palette"
          aria-label="Command palette"
          onClick={onCommands}
          className="flex h-7 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
        >
          <Command id="top-bar-commands-icon" size={14} strokeWidth={1.75} className="shrink-0" />
          {commandsLabel ? (
            <kbd id="top-bar-commands-kbd" className="shrink-0 rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500">
              {commandsLabel}
            </kbd>
          ) : null}
        </button>
      </div>
      <div id="top-bar-drag-right" data-tauri-drag-region className="h-full min-w-2 flex-1" />
      <div id="top-bar-actions" className="flex shrink-0 items-center gap-0.5 pr-1">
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
      </div>
      </>}
      <button id="top-bar-new-window" type="button" onClick={onNewWindow}
        aria-label="New Window" title={`New Window ${shortcutLabel("new-window", keybindings)}`}
        className={cn(toggleClass, "h-7 w-auto shrink-0 px-3 focus-visible:outline-2 focus-visible:outline-sky-500")}>
        <AppWindow id="top-bar-new-window-icon" size={16} />
      </button>
      <div id="top-bar-window-controls" className="flex shrink-0">
        <button id="top-bar-minimize" type="button" aria-label="Minimize" onClick={() => void appWindow.minimize()} className={captionClass}>
          <Minus id="top-bar-minimize-icon" size={14} strokeWidth={1.75} />
        </button>
        <button
          id="top-bar-maximize"
          type="button"
          aria-label={maximized ? "Restore" : "Maximize"}
          onClick={() => void appWindow.toggleMaximize()}
          className={captionClass}
        >
          {maximized ? (
            <span id="top-bar-restore-icon" className="relative size-3">
              <Square id="top-bar-restore-back" className="absolute top-0 right-0 size-2.5" strokeWidth={1.75} />
              <Square id="top-bar-restore-front" className="absolute bottom-0 left-0 size-2.5 bg-chrome" strokeWidth={1.75} />
            </span>
          ) : (
            <Square id="top-bar-maximize-icon" size={12} strokeWidth={1.75} />
          )}
        </button>
        <button
          id="top-bar-close"
          type="button"
          aria-label="Close"
          onClick={() => void appWindow.close()}
          className="flex h-10 w-11 items-center justify-center text-zinc-400 hover:bg-red-600 hover:text-white"
        >
          <X id="top-bar-close-icon" size={14} strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}
