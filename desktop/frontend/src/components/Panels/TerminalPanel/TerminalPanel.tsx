import { Columns2, Eraser, Plus, RotateCcw, SquareSplitHorizontal, SquareTerminal, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "../../../lib/cn";
import { projectKey } from "../../../lib/paths";
import { LAYOUT_LIMITS, useLayout } from "../../../lib/stores/layout";
import { useTasks } from "../../../lib/stores/tasks";
import { MAX_SPLIT_PANES, paneFractions, terminalGroups, terminalLabel, useTerminals, type TerminalTab } from "../../../lib/stores/terminals";
import { domId, messageOf } from "../../../lib/tree";
import { Splitter } from "../../Splitter";
import { TerminalShellControl } from "./TerminalShellControl";
import { TerminalPanelView } from "./TerminalPanelView";
import { observeResize } from "../../../lib/observe-resize";
import { editorDropAt } from "../../../lib/rail-drag";
import { dropTerminalToEditor, getTerminalDrag, setTerminalDrag, useTerminalDrag } from "../../../lib/terminal-drag";

const MIN_PANE = 80;

function sidebarDropAt(handle: HTMLElement, x: number, y: number) {
  const list = handle.closest("#terminal-tab-list");
  const hit = document.elementFromPoint(x, y);
  if (!list || !hit || !list.contains(hit)) return null;
  const sourceGroup = handle.closest("[data-terminal-group]");
  const group = hit.closest("[data-terminal-group]") ?? list.lastElementChild;
  if (!group) return null;
  const rows = group.querySelectorAll<HTMLElement>("[data-terminal-key]");
  const within = group === sourceGroup;
  const row = within ? hit.closest<HTMLElement>("[data-terminal-key]") : null;
  const rect = (row ?? group).getBoundingClientRect();
  const after = y >= rect.top + rect.height / 2;
  const target = row ?? rows[after ? rows.length - 1 : 0];
  const key = target?.dataset.terminalKey;
  return key && target !== handle ? { key, after } : null;
}

/** The visible pane under the pointer, when `sourceKey` can join its split group. */
function paneUnder(x: number, y: number, sourceKey: string) {
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof Element)) return null;
  const host = el.closest<HTMLElement>("[id^='terminal-host-']");
  const targetKey = host?.id.startsWith("terminal-host-") ? host.id.slice("terminal-host-".length) : "";
  if (!targetKey) return null;
  const terminals = useTerminals.getState().terminals;
  const source = terminals.find((item) => item.key === sourceKey);
  const target = terminals.find((item) => item.key === targetKey);
  if (!source || !target || source.key === target.key || source.project !== target.project || source.group === target.group) return null;
  if (terminals.filter((item) => item.group === target.group).length >= MAX_SPLIT_PANES) return null;
  return targetKey;
}

type Props = {
  project: string | null;
  visible: boolean;
  onError: (message: string) => void;
};

/** Terminal tabs for the active project. Every session stays mounted so hidden shells keep running. */
export function TerminalPanel({ project, visible, onError }: Props) {
  const terminals = useTerminals((state) => state.terminals);
  const active = useTerminals((state) => state.active);
  const focusNonce = useTerminals((state) => state.focusNonce);
  const clearNonce = useTerminals((state) => state.clearNonce);
  const paneSizes = useTerminals((state) => state.paneSizes);
  const opened = useTerminals((state) => state.opened);
  const exited = useTerminals((state) => state.exited);
  const ready = useTerminals((state) => state.ready);
  const activateHandlers = useRef(new Map<string, () => void>());
  const projectRef = useRef(project);
  projectRef.current = project;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const handleError = useCallback((message: string) => {
    onErrorRef.current(message);
  }, []);
  const activateFor = useCallback((key: string) => {
    let handler = activateHandlers.current.get(key);
    if (!handler) {
      handler = () => {
        if (projectRef.current) useTerminals.getState().activate(projectRef.current, key);
      };
      activateHandlers.current.set(key, handler);
    }
    return handler;
  }, []);
  const owner = project ? projectKey(project) : null;
  const mine = owner ? terminals.filter((terminal) => terminal.project === owner) : [];
  const activeKey = owner ? active[owner] : undefined;
  const activeTab = mine.find((terminal) => terminal.key === activeKey);
  const panes = activeTab ? mine.filter((terminal) => terminal.group === activeTab.group) : [];
  const fractions = paneFractions(activeTab ? paneSizes[activeTab.group] : undefined, panes.length);
  const split = panes.length > 1;
  const groups = terminalGroups(mine);
  const inRail = useLayout((state) => state.bottomInRail);
  const storedTabsWidth = useLayout((state) => state.terminalTabsWidth);
  const [tabsHeight, setTabsHeight] = useState(LAYOUT_LIMITS.terminalTabs.initial);
  const [panelHeight, setPanelHeight] = useState(0);
  const maxTabsHeight = Math.max(100, panelHeight - 101);
  const visibleTabsHeight = Math.min(tabsHeight, maxTabsHeight);
  const [tabsWidth, setTabsWidth] = useState(storedTabsWidth);
  const drag = useTerminalDrag();
  useEffect(() => setTabsWidth(storedTabsWidth), [storedTabsWidth]);

  const viewsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = viewsRef.current?.parentElement;
    if (!inRail || !panel) return;
    const measure = () => setPanelHeight(panel.clientHeight);
    measure();
    return observeResize(panel, measure);
  }, [inRail]);
  const publishedWidth = useRef(0);
  const [viewsWidth, setViewsWidth] = useState(0);
  useEffect(() => {
    const element = viewsRef.current;
    if (!element) return;
    const publish = () => {
      const width = element.clientWidth;
      if (publishedWidth.current !== 0 && Math.abs(width - publishedWidth.current) < 32) return;
      publishedWidth.current = width;
      setViewsWidth(width);
    };
    const stopResize = observeResize(element, publish);
    publish();
    return stopResize;
  }, []);
  const paneWidth = Math.max(0, viewsWidth - (panes.length - 1));

  const resizeAt = (index: number, leftPx: number, commit: boolean) => {
    if (!activeTab || paneWidth <= 0) return;
    const next = [...fractions];
    const pair = (next[index] ?? 0) + (next[index + 1] ?? 0);
    const left = Math.min(pair, Math.max(0, leftPx / paneWidth));
    next[index] = left;
    next[index + 1] = pair - left;
    const leftPane = document.getElementById(`terminal-host-${panes[index]?.key ?? ""}`);
    const rightPane = document.getElementById(`terminal-host-${panes[index + 1]?.key ?? ""}`);
    if (leftPane) leftPane.style.flexGrow = String(left);
    if (rightPane) rightPane.style.flexGrow = String(pair - left);
    if (commit) useTerminals.getState().resizePanes(activeTab.group, next);
  };

  return (
    <div id="terminal-panel" className={cn("flex min-h-0 min-w-0 flex-1", inRail && "flex-col")}>
      <div id="terminal-views" ref={viewsRef} className="@container/terminal-views flex min-h-0 min-w-0 flex-1 flex-row bg-chrome">
        {!project ? (
          <p id="terminal-empty" className="m-auto text-xs text-zinc-500">
            Open a project to start a terminal.
          </p>
        ) : mine.length === 0 ? (
          <div id="terminal-empty" className="m-auto hidden flex-col items-center gap-2 px-4 text-center @[180px]/terminal-views:flex">
            <p id="terminal-empty-text" className="text-xs text-zinc-500">
              No open terminals.
            </p>
            <TerminalShellControl
              id="terminal-empty-new"
              label="New terminal (Ctrl+Shift+`)"
              icon={
                <>
                  <Plus id="terminal-empty-new-icon" size={13} />
                  <span id="terminal-empty-new-label">New terminal</span>
                </>
              }
              buttonClassName="flex h-7 items-center gap-1.5 rounded-l border border-zinc-700/80 bg-zinc-800/80 px-2.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
              chevronClassName="flex h-7 w-6 items-center justify-center rounded-r border border-l-0 border-zinc-700/80 bg-zinc-800/80 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
              onOpen={() => useTerminals.getState().add(project)}
              onChoose={(option) => useTerminals.getState().add(project, undefined, { shell: option.id, title: option.label })}
            />
          </div>
        ) : null}
        {terminals.map((terminal) => {
          const index = panes.findIndex((pane) => pane.key === terminal.key);
          const shown = visible && terminal.project === owner && index >= 0;
          return (
            <TerminalPanelView
              key={terminal.sessionKey ?? terminal.key}
              terminalKey={terminal.key}
              panelSessionKey={terminal.sessionKey ?? terminal.key}
              cwd={terminal.cwd}
              command={terminal.command}
              longRunning={terminal.longRunning}
              shell={terminal.program || null}
              env={terminal.env}
              readyPattern={terminal.readyPattern}
              visible={shown}
              focusNonce={terminal.key === activeKey ? focusNonce : 0}
              clearNonce={clearNonce[terminal.key] ?? 0}
              style={shown ? { order: index * 2, flexGrow: fractions[index] ?? 1, flexBasis: 0 } : undefined}
              highlighted={split && terminal.key === activeKey}
              dropHighlight={drag?.target === terminal.key}
              onActivate={shown && project && terminal.key !== activeKey ? activateFor(terminal.key) : undefined}
              onOpened={opened}
              onExit={exited}
              onReady={ready}
              onError={handleError}
            />
          );
        })}
        {visible && split
          ? panes.slice(0, -1).map((pane, index) => {
              const pair = ((fractions[index] ?? 0) + (fractions[index + 1] ?? 0)) * paneWidth;
              return (
                <div id={domId("terminal-split", pane.key)} key={`split-${pane.key}`} className="flex" style={{ order: index * 2 + 1 }}>
                  <Splitter
                    id={domId("terminal-splitter", pane.key)}
                    orientation="vertical"
                    size={Math.round((fractions[index] ?? 0) * paneWidth)}
                    min={MIN_PANE}
                    max={Math.max(MIN_PANE, Math.round(pair - MIN_PANE))}
                    onResize={(size) => resizeAt(index, size, false)}
                    onCommit={(size) => resizeAt(index, size, true)}
                    onReset={() => activeTab && useTerminals.getState().resizePanes(activeTab.group, [])}
                    label="Resize terminal panes"
                  />
                </div>
              );
            })
          : null}
      </div>
      {project ? (
        <>
          <Splitter
            id="terminal-tabs-splitter"
            orientation={inRail ? "horizontal" : "vertical"}
            size={inRail ? visibleTabsHeight : tabsWidth}
            min={inRail ? 100 : LAYOUT_LIMITS.terminalTabs.min}
            max={inRail ? maxTabsHeight : LAYOUT_LIMITS.terminalTabs.max}
            invert
            onResize={(size) => {
              const tabs = document.getElementById("terminal-tabs");
              if (tabs) tabs.style[inRail ? "height" : "width"] = `${size}px`;
            }}
            onCommit={(size) => {
              if (inRail) return setTabsHeight(size);
              setTabsWidth(size);
              useLayout.getState().update({ terminalTabsWidth: size });
            }}
            onReset={() => inRail
              ? setTabsHeight(LAYOUT_LIMITS.terminalTabs.initial)
              : useLayout.getState().update({ terminalTabsWidth: LAYOUT_LIMITS.terminalTabs.initial })}
            label="Resize terminal list"
          />
          <div
            id="terminal-tabs"
            className={cn("flex shrink-0 flex-col border-zinc-800 bg-chrome", inRail ? "w-auto min-h-[100px] border-t" : "border-l")}
            style={inRail ? { height: visibleTabsHeight } : { width: tabsWidth }}
          >
          <div id="terminal-tabs-actions" className="flex h-7 shrink-0 items-center gap-0.5 px-1">
            <span
              id="terminal-count-badge"
              aria-label={`${mine.length} open ${mine.length === 1 ? "terminal" : "terminals"}`}
              title={`${mine.length} open ${mine.length === 1 ? "terminal" : "terminals"}`}
              className="mr-auto rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] leading-none text-zinc-400"
            >
              {mine.length}
            </span>
            <TerminalShellControl
              id="terminal-new"
              label="New terminal (Ctrl+Shift+`)"
              icon={<Plus id="terminal-new-icon" size={13} />}
              buttonClassName="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              chevronClassName="flex h-6 w-4 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              onOpen={() => useTerminals.getState().add(project)}
              onChoose={(option) => useTerminals.getState().add(project, undefined, { shell: option.id, title: option.label })}
            />
            {activeKey ? (
              <>
                <IconButton
                  id="terminal-split-new"
                  label={panes.length >= MAX_SPLIT_PANES ? `A group holds ${MAX_SPLIT_PANES} panes` : "Split terminal"}
                  disabled={panes.length >= MAX_SPLIT_PANES}
                  onClick={() => useTerminals.getState().split(activeKey)}
                >
                  <Columns2 size={13} />
                </IconButton>
                <IconButton id="terminal-clear" label="Clear" onClick={() => useTerminals.getState().clear(activeKey)}>
                  <Eraser size={13} />
                </IconButton>
                <IconButton id="terminal-kill" label="Kill terminal" onClick={() => useTerminals.getState().remove(activeKey)}>
                  <Trash2 size={13} />
                </IconButton>
              </>
            ) : null}
          </div>
          <ul id="terminal-tab-list" className="terminal-tab-list min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain">
            {groups.map((group) =>
              group.tabs.length === 1 && group.tabs[0] ? (
                <TerminalTabRow key={group.tabs[0].key} project={project} terminal={group.tabs[0]} active={group.tabs[0].key === activeKey} grouped={false} onError={onError} />
              ) : (
                <li id={domId("terminal-group", group.id)} key={group.id} data-terminal-group="">
                  <ul id={domId("terminal-group-tabs", group.id)} className="ml-2 border-l border-zinc-700">
                    {group.tabs.map((terminal) => (
                      <TerminalTabRow key={terminal.key} project={project} terminal={terminal} active={terminal.key === activeKey} grouped onError={onError} />
                    ))}
                  </ul>
                </li>
              ),
            )}
          </ul>
        </div>
        </>
      ) : null}
      {drag ? (
        <div
          id="terminal-tab-drag-ghost"
          className="pointer-events-none fixed z-50 flex max-w-56 items-center rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 shadow-lg select-none"
          style={{ left: drag.x + 10, top: drag.y + 14 }}
        >
          <span id="terminal-tab-drag-ghost-title" className="truncate">
            {drag.title}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function TerminalTabRow({
  project,
  terminal,
  active,
  grouped,
  onError,
}: {
  project: string;
  terminal: TerminalTab;
  active: boolean;
  grouped: boolean;
  onError: (message: string) => void;
}) {
  const drag = useTerminalDrag();
  const drop = drag?.sidebar;
  const failed = terminal.exited && terminal.exitCode != null && terminal.exitCode !== 0;
  const swallow = useRef(false);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button")) return;
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKey, true);
      stopDrag.current = null;
      document.body.classList.remove("tab-dragging");
      if (moved && handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    const finish = (commit: boolean) => {
      cleanup();
      const current = getTerminalDrag();
      setTerminalDrag(null);
      if (!moved) return;
      swallow.current = true;
      window.setTimeout(() => {
        swallow.current = false;
      }, 0);
      if (!commit || !current) return;
      if (current.sidebar) {
        useTerminals.getState().reorder(terminal.key, current.sidebar.key, current.sidebar.after);
        return;
      }
      if (current.editor) {
        const result = dropTerminalToEditor(terminal.key, current.editor);
        if (!result.ok && result.error) onError(result.error);
        return;
      }
      if (current.target) useTerminals.getState().join(terminal.key, current.target);
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      if (!moved && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < 4) return;
      if (!moved) {
        moved = true;
        document.body.classList.add("tab-dragging");
        try {
          handle.setPointerCapture(pointerId);
        } catch {
          // The row can unmount if the terminal list changes mid-drag.
        }
      }
      pointer.preventDefault();
      const { clientX: x, clientY: y } = pointer;
      const sidebar = sidebarDropAt(handle, x, y);
      const editor = sidebar ? null : editorDropAt(x, y);
      const target = sidebar || editor ? null : paneUnder(x, y, terminal.key);
      setTerminalDrag({ key: terminal.key, title: terminalLabel(terminal), x, y, sidebar, target, editor });
    };
    const up = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      finish(pointer.type !== "pointercancel");
    };
    const cancel = () => finish(false);
    const onKey = (keyboard: KeyboardEvent) => {
      if (keyboard.key !== "Escape") return;
      keyboard.preventDefault();
      keyboard.stopPropagation();
      finish(false);
    };
    stopDrag.current?.();
    stopDrag.current = () => {
      cleanup();
      setTerminalDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKey, true);
  };
  return (
    <li id={domId("terminal-tab", terminal.key)} data-terminal-group={grouped ? undefined : ""} className="relative">
      {drop?.key === terminal.key && (
        <span
          id={domId("terminal-drop", terminal.key)}
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-sky-400", drop.after ? "bottom-0" : "top-0")}
        />
      )}
      <div
        id={domId("terminal-tab-row", terminal.key)}
        data-terminal-key={terminal.key}
        role="tab"
        aria-selected={active}
        onPointerDown={onPointerDown}
        onDragStart={(event) => event.preventDefault()}
        onClick={() => {
          if (swallow.current) return;
          useTerminals.getState().activate(project, terminal.key);
        }}
        className={cn(
          "group flex h-6 cursor-pointer items-center gap-1.5 px-2 text-xs select-none",
          active ? "bg-zinc-800/80 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/50",
          drag?.key === terminal.key && "opacity-40",
        )}
        title={failed ? `${terminal.cwd}\nExited with code ${terminal.exitCode}` : terminal.cwd}
      >
        {terminal.color ? (
          <span
            id={domId("terminal-tab-color", terminal.key)}
            className={cn("size-2 shrink-0 rounded-full", !terminal.exited && "agent-pulse")}
            style={{ backgroundColor: terminal.exited ? undefined : terminal.color }}
          />
        ) : (
          <SquareTerminal id={domId("terminal-tab-icon", terminal.key)} size={12} className={terminal.exited ? "text-zinc-600" : "text-emerald-400"} />
        )}
        <span id={domId("terminal-tab-title", terminal.key)} className={cn("min-w-0 flex-1 truncate select-none", terminal.exited && "text-zinc-600 line-through", failed && "text-red-400/70")}>
          {terminalLabel(terminal)}
        </span>
        <div id={domId("terminal-tab-actions", terminal.key)} className="flex shrink-0 items-center">
          {terminal.task ? (
            <button
              id={domId("terminal-tab-rerun", terminal.key)}
              type="button"
              title={`Rerun ${terminal.task}`}
              aria-label={`Rerun ${terminal.task}`}
              onClick={(event) => {
                event.stopPropagation();
                void useTasks
                  .getState()
                  .rerun(project, terminal.task)
                  .catch((caught: unknown) => onError(messageOf(caught)));
              }}
              className="shrink-0 rounded px-px py-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
            >
              <RotateCcw id={domId("terminal-tab-rerun-icon", terminal.key)} size={11} />
            </button>
          ) : null}
          {grouped ? (
            <button
              id={domId("terminal-tab-unsplit", terminal.key)}
              type="button"
              title="Move to its own terminal"
              aria-label="Unsplit terminal"
              onClick={(event) => {
                event.stopPropagation();
                useTerminals.getState().unsplit(terminal.key);
              }}
              className="hidden rounded px-px py-0.5 text-zinc-500 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
            >
              <SquareSplitHorizontal id={domId("terminal-tab-unsplit-icon", terminal.key)} size={11} />
            </button>
          ) : null}
          <button
            id={domId("terminal-tab-close", terminal.key)}
            type="button"
            aria-label="Kill terminal"
            onClick={(event) => {
              event.stopPropagation();
              useTerminals.getState().remove(terminal.key);
            }}
            className="shrink-0 rounded px-px py-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
          >
            <Trash2 id={domId("terminal-tab-close-icon", terminal.key)} size={11} />
          </button>
        </div>
      </div>
    </li>
  );
}

function IconButton({ id, label, onClick, disabled = false, children }: { id: string; label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      id={id}
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}
