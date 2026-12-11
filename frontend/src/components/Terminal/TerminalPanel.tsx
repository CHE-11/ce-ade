import { Columns2, Eraser, Plus, SquareSplitHorizontal, SquareTerminal, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { fileName, projectKey } from "../../lib/paths";
import { MAX_SPLIT_PANES, paneFractions, terminalGroups, useTerminals, type TerminalTab } from "../../lib/stores/terminals";
import { domId } from "../../lib/tree";
import { Splitter } from "../Workbench/Splitter";
import { TerminalView } from "./TerminalView";

const MIN_PANE = 80;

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
  const owner = project ? projectKey(project) : null;
  const mine = owner ? terminals.filter((terminal) => terminal.project === owner) : [];
  const activeKey = owner ? active[owner] : undefined;
  const activeTab = mine.find((terminal) => terminal.key === activeKey);
  const panes = activeTab ? mine.filter((terminal) => terminal.group === activeTab.group) : [];
  const fractions = paneFractions(activeTab ? paneSizes[activeTab.group] : undefined, panes.length);
  const split = panes.length > 1;
  const groups = terminalGroups(mine);

  const viewsRef = useRef<HTMLDivElement>(null);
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
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    publish();
    return () => observer.disconnect();
  }, []);
  const paneWidth = Math.max(0, viewsWidth - (panes.length - 1));

  useEffect(() => {
    if (visible && project && mine.length === 0) useTerminals.getState().add(project);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, project, mine.length]);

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
    <div id="terminal-panel" className="flex min-h-0 flex-1">
      <div id="terminal-views" ref={viewsRef} className="flex min-h-0 min-w-0 flex-1 flex-row bg-zinc-950">
        {!project ? (
          <p id="terminal-empty" className="m-auto text-xs text-zinc-500">
            Open a project to start a terminal.
          </p>
        ) : null}
        {terminals.map((terminal) => {
          const index = panes.findIndex((pane) => pane.key === terminal.key);
          const shown = visible && terminal.project === owner && index >= 0;
          return (
            <TerminalView
              key={terminal.key}
              terminalKey={terminal.key}
              cwd={terminal.cwd}
              command={terminal.command}
              env={terminal.env}
              readyPattern={terminal.readyPattern}
              visible={shown}
              focusNonce={terminal.key === activeKey ? focusNonce : 0}
              clearNonce={clearNonce[terminal.key] ?? 0}
              style={shown ? { order: index * 2, flexGrow: fractions[index] ?? 1, flexBasis: 0 } : undefined}
              highlighted={split && terminal.key === activeKey}
              onActivate={project && terminal.key !== activeKey ? () => useTerminals.getState().activate(project, terminal.key) : undefined}
              onOpened={useTerminals.getState().opened}
              onExit={useTerminals.getState().exited}
              onReady={useTerminals.getState().ready}
              onError={onError}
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
        <div id="terminal-tabs" className="flex w-44 shrink-0 flex-col border-l border-zinc-800 bg-zinc-950">
          <div id="terminal-tabs-actions" className="flex h-7 shrink-0 items-center justify-end gap-0.5 px-1">
            <IconButton id="terminal-new" label="New terminal (Ctrl+Shift+`)" onClick={() => useTerminals.getState().add(project)}>
              <Plus size={13} />
            </IconButton>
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
                <TerminalTabRow key={group.tabs[0].key} project={project} terminal={group.tabs[0]} active={group.tabs[0].key === activeKey} grouped={false} />
              ) : (
                <li id={domId("terminal-group", group.id)} key={group.id}>
                  <ul id={domId("terminal-group-tabs", group.id)} className="ml-2 border-l border-zinc-700">
                    {group.tabs.map((terminal) => (
                      <TerminalTabRow key={terminal.key} project={project} terminal={terminal} active={terminal.key === activeKey} grouped />
                    ))}
                  </ul>
                </li>
              ),
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function TerminalTabRow({ project, terminal, active, grouped }: { project: string; terminal: TerminalTab; active: boolean; grouped: boolean }) {
  const failed = terminal.exited && terminal.exitCode != null && terminal.exitCode !== 0;
  return (
    <li id={domId("terminal-tab", terminal.key)}>
      <div
        id={domId("terminal-tab-row", terminal.key)}
        role="tab"
        aria-selected={active}
        onClick={() => useTerminals.getState().activate(project, terminal.key)}
        className={cn("group flex h-6 cursor-pointer items-center gap-1.5 px-2 text-xs", active ? "bg-zinc-800/80 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/50")}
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
        <span id={domId("terminal-tab-title", terminal.key)} className={cn("min-w-0 flex-1 truncate", terminal.exited && "text-zinc-600 line-through", failed && "text-red-400/70")}>
          {terminal.shell ? `${fileName(terminal.shell).replace(/\.exe$/i, "")} · ${terminal.title}` : terminal.title}
        </span>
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
            className="hidden rounded p-0.5 text-zinc-500 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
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
          className="hidden rounded p-0.5 text-zinc-500 group-hover:block hover:bg-zinc-700 hover:text-zinc-100"
        >
          <X id={domId("terminal-tab-close-icon", terminal.key)} size={11} />
        </button>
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
