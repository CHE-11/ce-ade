import {
  Activity,
  Bot,
  ChevronDown,
  ChevronUp,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  CircleAlert,
  Focus,
  Sparkles,
  SquareTerminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import type { BatchProgress } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { useFileErrors } from "../../lib/monaco/errors";
import { observeResize } from "../../lib/observe-resize";
import { useEditor } from "../../lib/stores/editor";
import { useLayout, type BottomTab } from "../../lib/stores/layout";
import { AgentLogView } from "../Agent/AgentLogView";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { CompletionLogView } from "./CompletionLogView";
import { FocusLogView } from "./FocusLogView";
import { ActivityLog } from "../SidePanels/ActivityPanel/ActivityLog";
import { TerminalPanel } from "./Terminal/TerminalPanel";

type Props = {
  project: string | null;
  visible: boolean;
  maximized: boolean;
  onMaximize: (value: boolean) => void;
  logs: BatchProgress[];
  onClearLogs: () => void;
  onError: (message: string) => void;
};

const TABS: { tab: BottomTab; label: string; icon: LucideIcon }[] = [
  { tab: "terminal", label: "Terminal", icon: SquareTerminal },
  { tab: "errors", label: "Errors", icon: CircleAlert },
  { tab: "agent", label: "Agent log", icon: Bot },
  { tab: "completion", label: "Completion log", icon: Sparkles },
  { tab: "focus", label: "Focus Logs", icon: Focus },
  { tab: "activity", label: "Activity", icon: Activity },
];

const TAB_LABEL_CLASS =
  "flex h-full shrink-0 items-center gap-1.5 border-b-2 px-2 text-[11px] font-medium tracking-wide uppercase";
const TAB_ICON_CLASS = "flex h-full shrink-0 items-center justify-center gap-1 border-b-2 px-2";

export const BottomPanel = memo(function BottomPanel({ project, visible, maximized, onMaximize, logs, onClearLogs, onError }: Props) {
  const inRail = useLayout(state => state.bottomInRail);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const header = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!visible) setMenu(null);
  }, [visible]);
  function dismiss() {
    setMenu(null);
    header.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }
  function close() {
    setMenu(null);
    useLayout.getState().update({ bottomOpen: false });
    document.getElementById(inRail ? "rail-bottom-panel" : "top-bar-toggle-bottom")?.focus();
  }
  const tab = useLayout((state) => state.bottomTab);
  const collapsed = useLayout((state) => state.bottomCollapsed);
  const failed = logs.filter((entry) => entry.status === "failed" || entry.status === "conflict").length;
  const bodyVisible = visible && !collapsed;
  const files = Object.values(useFileErrors()).filter((file) => file.project === project);
  const count = files.reduce((sum, file) => sum + file.errors.length, 0);
  const tabsRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const tabsEl = tabsRef.current;
    const measureEl = measureRef.current;
    if (!visible || !tabsEl || !measureEl) return;
    const syncCompact = () => {
      const available = tabsEl.getBoundingClientRect().width;
      if (available <= 0) return;
      const needed = measureEl.getBoundingClientRect().width;
      const next = Math.ceil(needed) > Math.floor(available);
      setCompact((prev) => (prev === next ? prev : next));
    };
    syncCompact();
    const stopTabs = observeResize(tabsEl, syncCompact);
    const stopMeasure = observeResize(measureEl, syncCompact);
    return () => {
      stopTabs();
      stopMeasure();
    };
  }, [visible, count, failed]);

  return (
    <section id="bottom-panel" className={cn("min-h-0 min-w-0 flex-1 flex-col bg-chrome", visible ? "flex" : "hidden")}>
      <div
        id="bottom-panel-header"
        ref={header}
        onContextMenu={event => {
          event.preventDefault();
          event.stopPropagation();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        className="relative flex h-8 shrink-0 select-none items-center gap-1 overflow-hidden border-b border-zinc-800/70 px-2"
      >
        <div
          id="bottom-panel-tabs"
          ref={tabsRef}
          role="tablist"
          aria-label="Bottom panel views"
          data-compact={compact ? "true" : undefined}
          className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap"
        >
          {TABS.map((item) => {
            const Icon = item.icon;
            const tabTitle =
              item.tab === "errors" && count > 0
                ? `${item.label} (${count})`
                : item.tab === "activity" && failed > 0
                  ? `${item.label} (${failed} failed)`
                  : item.label;
            return (
              <button
                id={`bottom-tab-${item.tab}`}
                key={item.tab}
                type="button"
                role="tab"
                title={tabTitle}
                aria-label={tabTitle}
                aria-selected={tab === item.tab}
                onClick={() => useLayout.getState().update({ bottomTab: item.tab, bottomCollapsed: false })}
                className={cn(
                  compact ? TAB_ICON_CLASS : TAB_LABEL_CLASS,
                  tab === item.tab ? "border-sky-400 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300",
                )}
              >
                {compact ? (
                  <Icon id={`bottom-tab-${item.tab}-icon`} size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                ) : (
                  item.label
                )}
                {item.tab === "errors" && count > 0 && (
                  <span id="bottom-tab-error-count" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-400">
                    {count}
                  </span>
                )}
                {item.tab === "activity" && failed > 0 ? (
                  <span id="bottom-tab-activity-failed" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-300">
                    {failed}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div id="bottom-panel-actions" className="flex shrink-0 items-center gap-1">
          {maximized || !inRail ? <button
            id="bottom-panel-collapse"
            type="button"
            title={maximized ? "Restore panel" : collapsed ? "Expand panel" : "Collapse panel"}
            aria-label={maximized ? "Restore panel" : collapsed ? "Expand panel" : "Collapse panel"}
            aria-expanded={!collapsed}
            aria-controls="bottom-panel-body"
            onClick={() => maximized ? onMaximize(false) : useLayout.getState().toggleBottomCollapsed()}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            {maximized ? <Minimize2 size={14} /> : collapsed ? <ChevronUp id="bottom-panel-collapse-icon" size={14} /> : <ChevronDown id="bottom-panel-collapse-icon" size={14} />}
          </button> : null}
          <button
            id="bottom-panel-close"
            type="button"
            title="Hide panel (Ctrl+J)"
            aria-label="Hide panel"
            onClick={close}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X id="bottom-panel-close-icon" size={14} />
          </button>
        </div>
        <div
          id="bottom-panel-measure"
          ref={measureRef}
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 left-0 flex h-full w-max items-center gap-1 whitespace-nowrap"
        >
          {TABS.map((item) => (
            <span id={`bottom-tab-measure-${item.tab}`} key={item.tab} className={cn(TAB_LABEL_CLASS, "border-transparent")}>
              {item.label}
              {item.tab === "errors" && count > 0 ? (
                <span id="bottom-tab-measure-error-count" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-400">
                  {count}
                </span>
              ) : null}
              {item.tab === "activity" && failed > 0 ? (
                <span id="bottom-tab-measure-activity-failed" className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-300">
                  {failed}
                </span>
              ) : null}
            </span>
          ))}
        </div>
      </div>
      {menu && visible ? (
        <ContextMenu id="bottom-panel-menu" label="Bottom panel" {...menu} onClose={dismiss}>
          <ContextMenuItem
            id="bottom-panel-menu-move"
            icon={inRail ? <PanelBottom /> : <PanelRight />}
            label={inRail ? "Move to bottom" : "Send to Activity Rail"}
            onClick={() => {
              dismiss();
              onMaximize(false);
              useLayout.getState().update({ bottomInRail: !inRail, bottomCollapsed: false });
            }}
          />
          <ContextMenuItem
            id="bottom-panel-menu-expand"
            icon={maximized ? <Minimize2 /> : <Maximize2 />}
            label={maximized ? "Restore" : "Expand"}
            onClick={() => {
              dismiss();
              if (collapsed) useLayout.getState().toggleBottomCollapsed();
              else onMaximize(!maximized);
            }}
          />
          <ContextMenuItem id="bottom-panel-menu-close" icon={<X />} label="Close" onClick={close} />
        </ContextMenu>
      ) : null}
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
