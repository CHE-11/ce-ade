import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { create } from "zustand";
import type { BatchProgress } from "../../../../../types/git";
import { batchStatusLabel } from "../../../lib/batch-status";
import { cn } from "../../../lib/cn";
import { useLayout } from "../../../lib/stores/layout";
import { Button } from "../../Button";
import { Splitter } from "../../Splitter";

const COLLAPSED_KEY = "ce-ade.activity-collapsed";
const HEIGHT_KEY = "ce-ade.activity-height";
const DEFAULT_HEIGHT = 160;
const MIN_HEIGHT = 72;
const MAX_HEIGHT = 560;

function readPreferences() {
  try {
    const height = Number(localStorage.getItem(HEIGHT_KEY));
    return {
      collapsed: localStorage.getItem(COLLAPSED_KEY) === "1",
      height: Number.isFinite(height) && height >= MIN_HEIGHT ? Math.min(height, MAX_HEIGHT) : DEFAULT_HEIGHT,
    };
  } catch {
    return { collapsed: false, height: DEFAULT_HEIGHT };
  }
}

const useActivityView = create(readPreferences);

function setCollapsed(collapsed: boolean) {
  useActivityView.setState({ collapsed });
  try {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Keep the session preference when storage is unavailable.
  }
}

export function showActivityLog() {
  setCollapsed(false);
  useLayout.getState().showTool("scm");
}

type Props = {
  instance?: string;
  logs: BatchProgress[];
  onClear: () => void;
};

const statusClass: Record<BatchProgress["status"], string> = {
  running: "text-zinc-400",
  ok: "text-emerald-400",
  skipped: "text-amber-400",
  failed: "text-red-400",
  conflict: "text-violet-300",
};

export function ActivityLog({ instance, logs, onClear }: Props) {
  const { collapsed, height } = useActivityView();
  const panel = useRef<HTMLElement>(null);
  const [max, setMax] = useState(MAX_HEIGHT);
  const [drag, setDrag] = useState<number>();
  const id = instance ? `${instance}-batch-log` : "batch-log";
  const failed = logs.filter(entry => entry.status === "failed" || entry.status === "conflict").length;
  const Chevron = collapsed ? ChevronRight : ChevronDown;

  useEffect(() => {
    const parent = panel.current?.parentElement;
    if (!parent || collapsed) return;
    const observer = new ResizeObserver(([entry]) => {
      setMax(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.floor(entry.contentRect.height * 0.5))));
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [collapsed]);

  function commitHeight(next: number) {
    setDrag(undefined);
    useActivityView.setState({ height: next });
    try {
      localStorage.setItem(HEIGHT_KEY, String(next));
    } catch {
      // Keep the session preference when storage is unavailable.
    }
  }

  const size = Math.min(max, drag ?? height);
  return (
    <>
      {!collapsed && (
        <Splitter id={`${id}-resizer`} orientation="horizontal" invert label="Resize activity log"
          min={MIN_HEIGHT} max={max} size={size} onResize={setDrag} onCommit={commitHeight}
          onReset={() => commitHeight(DEFAULT_HEIGHT)} />
      )}
      <section id={id} ref={panel} aria-label="Activity" data-text-find=""
        className={cn("flex min-h-0 flex-col overflow-hidden text-xs", collapsed && "shrink-0 border-t border-zinc-800")}
        style={collapsed ? undefined : { height: size, maxHeight: "50%" }}>
        <div id={`${id}-header`} className="flex h-7 shrink-0 items-center gap-1 px-1">
          <button id={`${id}-toggle`} type="button" aria-expanded={!collapsed} aria-controls={`${id}-scroll`}
            className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded px-1 font-medium text-zinc-300 hover:bg-zinc-800 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-500"
            onClick={() => setCollapsed(!collapsed)}>
            <Chevron id={`${id}-chevron`} size={13} /> Activity
            {failed > 0 && (
              <span id={`${id}-failed`} role="status" className="truncate text-red-400">{failed} failed</span>
            )}
          </button>
          {!collapsed && (
            <Button id={`${id}-clear`} variant="ghost" size="xs" onClick={onClear} disabled={!logs.length}>
              Clear
            </Button>
          )}
        </div>
        <div id={`${id}-scroll`} data-panel-scroll="" hidden={collapsed} className="min-h-0 flex-1 overflow-auto px-3 pb-2">
          {logs.length === 0 ? (
            <p id={`${id}-empty`} className="text-zinc-500">
              Pull, push, publish, and commit results show up here.
            </p>
          ) : (
            logs.map((entry, index) => (
              <p id={`${id}-line-${index}`} key={`${entry.action}-${entry.repo}-${index}`} className="py-0.5 font-mono whitespace-pre-wrap wrap-anywhere">
                <span id={`${id}-action-${index}`} className="text-zinc-500">{entry.action}</span>{" "}
                <span id={`${id}-repo-${index}`} className="text-zinc-200">{entry.repo}</span>{" "}
                <span id={`${id}-status-${index}`} className={statusClass[entry.status]}>{batchStatusLabel(entry)}</span>{" "}
                <span id={`${id}-message-${index}`} className="text-zinc-400">{entry.message}</span>
              </p>
            ))
          )}
        </div>
      </section>
    </>
  );
}
