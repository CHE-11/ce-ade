import { FolderSync, X } from "lucide-react";
import type { Project } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { ExplorerPanel } from "../ExplorerPanel/ExplorerPanel";

import type { Workspace } from "../../../lib/use-git-ui";

type Props = {
  projects: Project[];
  title?: string;
  workspace: Workspace;
  reveal: { path: string; nonce: number } | null;
  visible?: boolean;
  onOpenTerminal: (cwd: string) => void;
  onClose?: () => void;
  instance?: string;
  inactiveProject?: boolean;
  syncActive?: boolean;
  onToggleSync?: () => void;
};

export function MultiRootExplorerPanel({ projects, title = "Projects", workspace, reveal, visible = true, onOpenTerminal, onClose, instance, inactiveProject = false, syncActive = false, onToggleSync }: Props) {
  const sid = (id: string) => (instance ? `${instance}-${id}` : id);

  if (projects.length === 0) {
    return (
      <div
        id={sid("multi-root-explorer")}
        data-text-find=""
        className={cn(
          "flex min-h-0 flex-1 flex-col bg-chrome",
          inactiveProject && "outline-2 -outline-offset-2 outline-red-500/80",
        )}
      >
        {onClose || onToggleSync ? (
          <div id={sid("multi-root-explorer-header")} className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-zinc-800 px-3">
            <span className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">{title}</span>
            {onToggleSync ? (
              <button
                id={sid("multi-root-explorer-sync")}
                type="button"
                title={syncActive ? "Sync with selected project (on)" : "Sync with selected project"}
                aria-label={syncActive ? "Sync with selected project (on)" : "Sync with selected project"}
                aria-pressed={syncActive}
                onMouseDown={(event) => event.preventDefault()}
                onClick={onToggleSync}
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded hover:bg-zinc-800",
                  syncActive ? "bg-sky-500/20 text-sky-300 hover:text-sky-100" : "text-zinc-500 hover:text-zinc-200",
                )}
              >
                <FolderSync id={sid("multi-root-explorer-sync-icon")} size={14} />
              </button>
            ) : null}
            {onClose ? (
              <button
                id={sid("multi-root-explorer-close")}
                type="button"
                title="Close explorer"
                aria-label="Close explorer"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onClose}
                className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X id={sid("multi-root-explorer-close-icon")} size={14} />
              </button>
            ) : null}
          </div>
        ) : null}
        <p id={sid("multi-root-explorer-empty")} className="m-auto px-4 text-center text-xs text-zinc-500">
          No projects in this group.{inactiveProject && " A different project is selected."}
        </p>
      </div>
    );
  }

  return (
    <ExplorerPanel
      project={projects[0].path}
      projectName={title}
      roots={projects}
      workspace={workspace}
      reveal={reveal}
      visible={visible}
      onOpenTerminal={onOpenTerminal}
      onClose={onClose}
      instance={instance}
      inactiveProject={inactiveProject}
      syncActive={syncActive}
      onToggleSync={onToggleSync}
    />
  );
}
