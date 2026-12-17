import { ChevronDown, ChevronUp, X } from "lucide-react";
import { memo } from "react";
import type { BatchProgress } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { useFileErrors } from "../../lib/monaco/errors";
import { useEditor } from "../../lib/stores/editor";
import { useLayout, type BottomTab } from "../../lib/stores/layout";
import { AgentLogView } from "../Agent/AgentLogView";
import { CompletionLogView } from "./CompletionLogView";
import { FocusLogView } from "./FocusLogView";
import { ActivityLog } from "../SidePanels/ActivityPanel/ActivityLog";
import { TerminalPanel } from "./Terminal/TerminalPanel";

type Props = {
  project: string | null;
  visible: boolean;
  logs: BatchProgress[];
  onClearLogs: () => void;
  onError: (message: string) => void;
};

const TABS: { tab: BottomTab; label: string }[] = [
  { tab: "terminal", label: "Terminal" },
  { tab: "errors", label: "Errors" },
  { tab: "agent", label: "Agent log" },
  { tab: "completion", label: "Completion log" },
  { tab: "focus", label: "Focus Logs" },
  { tab: "activity", label: "Activity" },
];

export const BottomPanel = memo(function BottomPanel({ project, visible, logs, onClearLogs, onError }: Props) {
  const tab = useLayout((state) => state.bottomTab);
  const collapsed = useLayout((state) => state.bottomCollapsed);
  const failed = logs.filter((entry) => entry.status === "failed" || entry.status === "conflict").length;
  const bodyVisible = visible && !collapsed;
  const files = Object.values(useFileErrors()).filter((file) => file.project === project);
  const count = files.reduce((sum, file) => sum + file.errors.length, 0);

  return (
    <section id="bottom-panel" className={cn("min-h-0 flex-1 flex-col bg-chrome", visible ? "flex" : "hidden")}>
      <div id="bottom-panel-header" className="flex h-8 shrink-0 select-none items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-zinc-800/70 px-2">
        {TABS.map((item) => (
          <button
            id={`bottom-tab-${item.tab}`}
            key={item.tab}
            type="button"
            role="tab"
            aria-selected={tab === item.tab}
            onClick={() => useLayout.getState().update({ bottomTab: item.tab, bottomCollapsed: false })}
            className={cn(
              "flex h-full items-center gap-1.5 border-b-2 px-2 text-[11px] font-medium tracking-wide uppercase",
              tab === item.tab ? "border-sky-400 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300",
            )}
          >
            {item.label}
            {item.tab === "errors" && count > 0 && (
              <span id="bottom-tab-error-count" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-400">{count}</span>
            )}
            {item.tab === "activity" && failed > 0 ? (
              <span id="bottom-tab-activity-failed" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-300">
                {failed}
              </span>
            ) : null}
          </button>
        ))}
        <div id="bottom-panel-spacer" className="flex-1" />
        <button
          id="bottom-panel-collapse"
          type="button"
          title={collapsed ? "Expand panel" : "Collapse panel"}
          aria-label={collapsed ? "Expand panel" : "Collapse panel"}
          aria-expanded={!collapsed}
          aria-controls="bottom-panel-body"
          onClick={() => useLayout.getState().toggleBottomCollapsed()}
          className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          {collapsed ? <ChevronUp id="bottom-panel-collapse-icon" size={14} /> : <ChevronDown id="bottom-panel-collapse-icon" size={14} />}
        </button>
        <button
          id="bottom-panel-close"
          type="button"
          title="Hide panel (Ctrl+J)"
          aria-label="Hide panel"
          onClick={() => useLayout.getState().update({ bottomOpen: false })}
          className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <X id="bottom-panel-close-icon" size={14} />
        </button>
      </div>
      <div id="bottom-panel-body" className={cn("min-h-0 flex-1 flex-col", collapsed ? "hidden" : "flex")}>
        <div id="bottom-panel-terminal" className={cn("min-h-0 flex-1", tab === "terminal" ? "flex" : "hidden")}>
          <TerminalPanel project={project} visible={bodyVisible && tab === "terminal"} onError={onError} />
        </div>
        <div id="bottom-panel-agent" className={tab === "agent" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <AgentLogView />
        </div>
        {bodyVisible && tab === "completion" && <CompletionLogView key={project} project={project} />}
        {bodyVisible && tab === "focus" && <FocusLogView />}
        <div id="bottom-panel-activity" className={tab === "activity" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <ActivityLog logs={logs} onClear={onClearLogs} embedded />
        </div>
        {bodyVisible && tab === "errors" && (
          <div id="bottom-panel-errors" className="min-h-0 flex-1 overflow-auto py-1 text-xs">
            {!count && <p className="px-4 py-2 text-zinc-400">No errors reported in loaded files.</p>}
            {files.map(({ path, errors }) => (
              <section key={path}>
                <h3 className="px-3 py-1 font-medium text-zinc-300">{path} ({errors.length})</h3>
                {errors.map((marker, index) => (
                  <button key={index} type="button"
                    className="flex w-full items-baseline gap-2 px-5 py-1 text-left hover:bg-zinc-800"
                    onClick={() => useEditor.getState().openFile(path, {
                      line: marker.startLineNumber, column: marker.startColumn,
                      endColumn: marker.startLineNumber === marker.endLineNumber ? marker.endColumn : undefined,
                    })}>
                    <span className="shrink-0 text-red-400">{marker.startLineNumber}:{marker.startColumn}</span>
                    <span className="whitespace-pre-wrap text-zinc-200">{marker.message}</span>
                    <span className="text-zinc-500">{marker.source} {typeof marker.code === "object" ? marker.code.value : marker.code}</span>
                  </button>
                ))}
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  );
});
