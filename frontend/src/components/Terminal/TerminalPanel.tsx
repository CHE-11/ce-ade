import { Eraser, Plus, SquareTerminal, Trash2, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { fileName, projectKey } from "../../lib/paths";
import { useTerminals } from "../../lib/stores/terminals";
import { domId } from "../../lib/tree";
import { TerminalView } from "./TerminalView";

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
  const owner = project ? projectKey(project) : null;
  const mine = owner ? terminals.filter((terminal) => terminal.project === owner) : [];
  const activeKey = owner ? active[owner] : undefined;

  useEffect(() => {
    if (visible && project && mine.length === 0) useTerminals.getState().add(project);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, project, mine.length]);

  return (
    <div id="terminal-panel" className="flex min-h-0 flex-1">
      <div id="terminal-views" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
        {!project ? (
          <p id="terminal-empty" className="m-auto text-xs text-zinc-500">
            Open a project to start a terminal.
          </p>
        ) : null}
        {terminals.map((terminal) => (
          <TerminalView
            key={terminal.key}
            terminalKey={terminal.key}
            cwd={terminal.cwd}
            command={terminal.command}
            visible={visible && terminal.project === owner && terminal.key === activeKey}
            focusNonce={focusNonce}
            clearNonce={clearNonce[terminal.key] ?? 0}
            onOpened={useTerminals.getState().opened}
            onExit={useTerminals.getState().exited}
            onError={onError}
          />
        ))}
      </div>
      {project ? (
        <div id="terminal-tabs" className="flex w-44 shrink-0 flex-col border-l border-zinc-800 bg-zinc-950">
          <div id="terminal-tabs-actions" className="flex h-7 shrink-0 items-center justify-end gap-0.5 px-1">
            <IconButton id="terminal-new" label="New terminal (Ctrl+Shift+`)" onClick={() => useTerminals.getState().add(project)}>
              <Plus size={13} />
            </IconButton>
            {activeKey ? (
              <>
                <IconButton id="terminal-clear" label="Clear" onClick={() => useTerminals.getState().clear(activeKey)}>
                  <Eraser size={13} />
                </IconButton>
                <IconButton id="terminal-kill" label="Kill terminal" onClick={() => useTerminals.getState().remove(activeKey)}>
                  <Trash2 size={13} />
                </IconButton>
              </>
            ) : null}
          </div>
          <ul id="terminal-tab-list" className="min-h-0 flex-1 overflow-auto">
            {mine.map((terminal) => (
              <li id={domId("terminal-tab", terminal.key)} key={terminal.key}>
                <div
                  id={domId("terminal-tab-row", terminal.key)}
                  role="tab"
                  aria-selected={terminal.key === activeKey}
                  onClick={() => useTerminals.getState().activate(project, terminal.key)}
                  className={cn(
                    "group flex h-6 cursor-pointer items-center gap-1.5 px-2 text-xs",
                    terminal.key === activeKey ? "bg-zinc-800/80 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/50",
                  )}
                  title={terminal.cwd}
                >
                  <SquareTerminal id={domId("terminal-tab-icon", terminal.key)} size={12} className={terminal.exited ? "text-zinc-600" : "text-emerald-400"} />
                  <span id={domId("terminal-tab-title", terminal.key)} className={cn("min-w-0 flex-1 truncate", terminal.exited && "text-zinc-600 line-through")}>
                    {terminal.shell ? `${fileName(terminal.shell).replace(/\.exe$/i, "")} · ${terminal.title}` : terminal.title}
                  </span>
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
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function IconButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}
