import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type { Project, ProjectGroup } from "../../../../../types/git";
import { fileName, joinPath, projectKey, sameProject } from "../../../lib/paths";
import { acquireProjectWatch, indexWatchedRoots } from "../../../lib/project-watch";
import { useEditor } from "../../../lib/stores/editor";
import { useLayout } from "../../../lib/stores/layout";
import { ALL_PROJECTS_ID, useProjects } from "../../../lib/stores/projects";
import { messageOf, missingFolderError } from "../../../lib/tree";
import type { Workspace } from "../../../lib/use-git-ui";
import { indexProject } from "../../../lib/workbench-client";
import { ExplorerPanel } from "../ExplorerPanel/ExplorerPanel";
import { MultiRootExplorerPanel } from "../MultiRootExplorerPanel/MultiRootExplorerPanel";

export type ProjectsExplorerTarget =
  | { kind: "single"; project: Project }
  | { kind: "multi"; id: string; projects: Project[] };

export function resolveProjectsExplorerTarget(
  targetId: string | null,
  projects: readonly Project[],
  groups: readonly ProjectGroup[],
): ProjectsExplorerTarget | null {
  if (!targetId) return null;
  if (targetId === ALL_PROJECTS_ID) {
    return { kind: "multi", id: ALL_PROJECTS_ID, projects: [...projects] };
  }
  const group = groups.find((item) => item.id === targetId);
  if (group) {
    return { kind: "multi", id: group.id, projects: projects.filter((project) => group.projectIds.includes(project.id)) };
  }
  const project = projects.find((item) => item.id === targetId);
  if (project) {
    return { kind: "single", project };
  }
  return null;
}

type Props = {
  targetId: string;
  activeProjectPath: string | null;
  activeMultiProject: boolean;
  workspace: Workspace;
  visible: boolean;
  onOpenTerminal: (cwd: string) => void;
  onClose: () => void;
  instance?: string;
};

/** Companion file explorer opened from the Projects tree without switching the active project. */
export const ProjectsFilesPanel = memo(function ProjectsFilesPanel({
  targetId,
  activeProjectPath,
  activeMultiProject,
  workspace,
  visible,
  onOpenTerminal,
  onClose,
  instance,
}: Props) {
  const projects = useProjects((state) => state.projects);
  const groups = useProjects((state) => state.groups);
  const activeId = useProjects((state) => state.activeId);
  const syncActive = useLayout((state) => state.projectsExplorerSync);
  const onToggleSync = useCallback(() => {
    useLayout.getState().toggleProjectsExplorerSync(useProjects.getState().activeId);
  }, []);
  const target = useMemo(
    () => resolveProjectsExplorerTarget(targetId, projects, groups),
    [targetId, projects, groups],
  );
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const watchedRoots = useMemo(() => {
    if (!target) return [];
    const list = target.kind === "single"
      ? (target.project.localPath ? [target.project.path] : [])
      : target.projects.filter((project) => project.localPath).map((project) => project.path);
    return [...new Map(list.map((root) => [projectKey(root), root])).values()];
  }, [target]);
  const watchedKey = JSON.stringify(watchedRoots);

  useEffect(() => {
    if (!visible || watchedRoots.length === 0) return;
    let current = true;
    const leases = new Map(watchedRoots.map((root) => [root, acquireProjectWatch(root)]));
    const ensureIndex = async (root: string) => {
      await leases.get(root)?.ready;
      if (!current) return { project: projectKey(root), ready: false, count: 0, truncated: false };
      return indexProject(root);
    };
    if (watchedRoots.length > 1) {
      void indexWatchedRoots(watchedRoots, () => current, ensureIndex).then(({ errors }) => {
        if (!current || errors.length === 0) return;
        const message = messageOf(errors[0]);
        if (!missingFolderError(message)) workspaceRef.current.reportError(message);
      });
    } else {
      void ensureIndex(watchedRoots[0]).catch((caught) => {
        const message = messageOf(caught);
        if (current && !missingFolderError(message)) workspaceRef.current.reportError(message);
      });
    }
    return () => {
      current = false;
      for (const lease of leases.values()) lease.release();
    };
  }, [visible, watchedKey]);

  if (!target) return null;

  if (target.kind === "multi") {
    const title = target.id === ALL_PROJECTS_ID ? "ALL PROJECTS" : (groups.find((item) => item.id === target.id)?.name ?? "Projects");
    return (
      <MultiRootExplorerPanel
        projects={target.projects}
        title={title}
        workspace={workspace}
        reveal={null}
        visible={visible}
        onOpenTerminal={onOpenTerminal}
        onClose={onClose}
        instance={instance}
        inactiveProject={target.id !== activeId}
        syncActive={syncActive}
        onToggleSync={onToggleSync}
      />
    );
  }

  const isSameAsActive = !activeMultiProject && Boolean(activeProjectPath && sameProject(activeProjectPath, target.project.path));

  return (
    <ExplorerPanel
      project={target.project.path}
      projectName={target.project.name || fileName(target.project.path)}
      workspace={workspace}
      reveal={null}
      visible={visible}
      onOpenTerminal={onOpenTerminal}
      onClose={onClose}
      instance={instance}
      inactiveProject={!isSameAsActive}
      syncActive={syncActive}
      onToggleSync={onToggleSync}
      onOpenFile={isSameAsActive ? undefined : (path, options) => useEditor.getState().openFile(joinPath(target.project.path, path), options)}
    />
  );
});
