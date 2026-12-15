import { X } from "lucide-react";
import type { Project } from "../../../../../types/git";
import { ExplorerPanel } from "./ExplorerPanel";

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
};

export function MultiRootExplorerPanel({ projects, title = "Projects", workspace, reveal, visible = true, onOpenTerminal, onClose, instance, inactiveProject = false }: Props) {
  const sid = (id: string) => (instance ? `${instance}-${id}` : id);

  if (projects.length === 0) {
    return (
      <div id={sid("multi-root-explorer")} data-text-find="" className="flex min-h-0 flex-1 flex-col bg-chrome">
        {onClose ? (
          <div id={sid("multi-root-explorer-header")} className="flex h-8 shrink-0 items-center justify-between border-b border-zinc-800 px-3">
            <span className="truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">{title}</span>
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
          </div>
        ) : null}
        <p className="m-auto px-4 text-center text-xs text-zinc-500">No projects in this group.</p>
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
    />
  );
}
