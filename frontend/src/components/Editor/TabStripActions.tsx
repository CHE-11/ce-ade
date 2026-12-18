import { Globe, Play, SquareTerminal } from "lucide-react";
import { cn } from "@/lib/cn";
import type { ShellOption } from "../../../../types/workbench";
import { TerminalShellControl } from "../BottomPanel/Terminal/TerminalShellControl";

export type TabStripActionsProps = {
  canRun: boolean;
  canOpenTerminal: boolean;
  run?: () => void;
  openBrowser: () => void;
  openTerminal: (shell?: ShellOption) => void;
};

const tool = "rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40";

export function TabStripActions({ prefix, suffix = "", canRun, canOpenTerminal, run, openBrowser, openTerminal }:
  TabStripActionsProps & { prefix: string; suffix?: string }) {
  const id = (action: string) => `${prefix}-${action}${suffix}`;
  return <>
    {run && <button id={id("run")} type="button" title={canRun ? "Run file" : "Open a file to run it"}
      aria-label="Run file" disabled={!canRun} onClick={run}
      className={cn(tool, canRun && "text-emerald-400 hover:text-emerald-300")}>
      <Play id={id("run-icon")} size={14} strokeWidth={1.75} />
    </button>}
    <button id={id("browser")} type="button" title="Open browser" aria-label="Open browser"
      onClick={openBrowser} className={tool}>
      <Globe id={id("browser-icon")} size={14} strokeWidth={1.75} />
    </button>
    <TerminalShellControl id={id("terminal")} disabled={!canOpenTerminal} label="Open terminal"
      icon={<SquareTerminal id={id("terminal-icon")} size={14} strokeWidth={1.75} />}
      buttonClassName={tool} chevronClassName={cn(tool, "p-0.5")}
      onOpen={() => openTerminal()} onChoose={openTerminal} />
  </>;
}
