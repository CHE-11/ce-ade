import { useEffect, useState } from "react";
import type { Project } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { joinPath, relativeTo } from "../../../lib/paths";
import { activeTabOf, useEditor } from "../../../lib/stores/editor";
import type { Workspace } from "../../../lib/use-git-ui";
import { ExplorerPanel } from "./ExplorerPanel";

type Props = {
  projects: Project[];
  workspace: Workspace;
  reveal: { path: string; nonce: number } | null;
  visible?: boolean;
  onOpenTerminal: (cwd: string) => void;
};

export function MultiRootExplorerPanel({ projects, workspace, reveal, visible = true, onOpenTerminal }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = projects.find((project) => project.id === selectedId) ?? projects[0];
  const revealed = reveal && projects.map((project) => ({ project, path: relativeTo(project.path, reveal.path) })).find((item) => item.path !== null);
  const activeFilePath = useEditor((state) => {
    if (!visible) return null;
    const tab = activeTabOf(state);
    return tab?.kind === "file" ? tab.path : null;
  });

  useEffect(() => {
    if (revealed) setSelectedId(revealed.project.id);
  }, [reveal?.nonce]);

  useEffect(() => {
    if (!visible || !activeFilePath) return;
    const match = projects.find((project) => relativeTo(project.path, activeFilePath) !== null);
    if (match && match.id !== selected?.id) setSelectedId(match.id);
  }, [visible, activeFilePath, projects, selected?.id]);

  return (
    <div id="multi-root-explorer" data-text-find="" className="flex min-h-0 flex-1 flex-col bg-chrome">
      <div className="shrink-0 border-b border-zinc-800 p-1">
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            title={project.path}
            aria-pressed={project.id === selected?.id}
            onClick={() => setSelectedId(project.id)}
            className={cn("flex w-full items-center rounded px-2 py-1 text-left text-xs", project.id === selected?.id ? "bg-sky-500/15 text-sky-200" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200")}
          >
            <span className="truncate">{project.name}</span>
          </button>
        ))}
      </div>
      {selected ? (
        <ExplorerPanel
          key={selected.id}
          project={selected.path}
          projectName={selected.name}
          workspace={workspace}
          reveal={revealed?.project.id === selected.id && reveal ? { path: revealed.path ?? "", nonce: reveal.nonce } : null}
          visible={visible}
          onOpenTerminal={onOpenTerminal}
          onOpenFile={(path, options) => useEditor.getState().openFile(joinPath(selected.path, path), options)}
        />
      ) : null}
    </div>
  );
}
