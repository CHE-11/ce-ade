import type { SidekickView } from "../../lib/sidekick-navigation";
import { SidekickPanel } from "../Panels/SidekickPanel/SidekickPanel";
import { EndpointerPanel } from "../Panels/EndpointerPanel/EndpointerPanel";
import { useMemo } from "react";
import { TOOL_LABELS, useLayout, type EditorToolId } from "../../lib/stores/layout";
import { useAllProjectsActive, useProjects } from "../../lib/stores/projects";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { AgentHistoryPanel } from "../Panels/AgentHistoryPanel/AgentHistoryPanel";
import { ConnectPanel } from "../Panels/ConnectPanel/ConnectPanel";
import { LogsPanel } from "../Panels/LogsPanel/LogsPanel";
import { ExplorerPanel } from "../Panels/ExplorerPanel/ExplorerPanel";
import { MultiRootExplorerPanel } from "../Panels/MultiRootExplorerPanel/MultiRootExplorerPanel";
import { ProjectsFilesPanel, resolveProjectsExplorerTarget } from "../Panels/ProjectsFilesPanel/ProjectsFilesPanel";
import { ProjectsPanel } from "../Panels/ProjectsPanel/ProjectsPanel";
import { SearchPanel } from "../Panels/SearchPanel/SearchPanel";
import { SkillsPanel } from "../Panels/SkillsPanel/SkillsPanel";
import { PluginsPanel } from "../Panels/PluginsPanel/PluginsPanel";
import { SourceControlPanel } from "../Panels/SourceControlPanel/SourceControlPanel";
import { IssuesPanel } from "../Panels/IssuesPanel/IssuesPanel";
import { PullRequestsPanel } from "../Panels/PullRequestsPanel/PullRequestsPanel";
import { TasksPanel } from "../Panels/TasksPanel/TasksPanel";
import { AIUsagePanel } from "../Panels/AIUsagePanel/AIUsagePanel"
import { ModelsPanel } from "../Panels/ModelsPanel/ModelsPanel";
import { ModesPanel } from "../Panels/ModesPanel/ModesPanel";

type Props = {
  id: string;
  tabId: string;
  sidekickView?: SidekickView;
  tool: EditorToolId;
  project: string | null;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  onReveal: (path: string, expand?: boolean) => void;
  explorerReveal: { path: string; nonce: number; expand?: boolean } | null;
  searchSeed: { text: string; nonce: number } | null;
  /** The editor tab is the one on screen. Search and history wait until then. */
  active: boolean;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

function NeedsProject({ id, label }: { id: string; label: string }) {
  const allProjects = useAllProjectsActive();
  const group = useProjects((state) => state.groups.find((item) => item.id === state.activeId) ?? null);
  return (
    <div id={id} className="flex flex-1 items-center justify-center px-6 text-center text-xs text-zinc-500">
      {allProjects || group ? `Please select one Project to use ${label}.` : `Open a project to use ${label}.`}
    </div>
  );
}

/** A second copy of a sidebar tool. The rail icon and the side panel stay as they were. */
export function ViewTab({ id, tabId, sidekickView, tool, project, projectName, workspace, ui, onReveal, explorerReveal, searchSeed, active, onOpenTerminal, onAddProject }: Props) {
  const projects = useProjects((state) => state.projects);
  const groups = useProjects((state) => state.groups);
  const group = useProjects((state) => groups.find((item) => item.id === state.activeId) ?? null);
  const allProjects = useAllProjectsActive() || group !== null;
  const visibleProjects = useMemo(() => group ? projects.filter((item) => group.projectIds.includes(item.id)) : projects, [group, projects]);
  const projectsExplorerProjectId = useLayout((state) => state.projectsExplorerProjectId);
  const sidebarProjectsShowing = useLayout((state) => !state.zen && ((state.left.open && state.left.active === "projects") || (state.right.open && state.right.active === "projects") ||
    (state.bottomOpen && !state.bottomCollapsed && state.bottomTab === "projects")));
  const showProjectsExplorer = !sidebarProjectsShowing && resolveProjectsExplorerTarget(projectsExplorerProjectId, projects, groups) !== null;
  const root = project || null;

  let body = null;
  switch (tool) {
    case "endpointer":
      return <EndpointerPanel />;
    case "connect":
      body = active ? <ConnectPanel editor /> : null;
      break;
    case "usage":
      body = <AIUsagePanel settings={() => ui.openSettings("agents")} visible={active} instance={id} />;
      break;
    case "models":
      body = <ModelsPanel instance={id} visible={active} />;
      break;
    case "modes":
      body = <ModesPanel instance={id} visible={active} />;
      break;
    case "logs":
      body = <LogsPanel project={root} instance={id} visible={active} />;
      break;
    case "projects":
      body = showProjectsExplorer && projectsExplorerProjectId ? (
        <div id={`${id}-projects-split`} className="flex min-h-0 min-w-0 flex-1">
          <div id={`${id}-projects-pane`} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ProjectsPanel visible={active} editor instance={id} onAddProject={onAddProject} />
          </div>
          <div id={`${id}-projects-files-pane`} className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-zinc-800">
            <ProjectsFilesPanel
              targetId={projectsExplorerProjectId}
              activeProjectPath={root}
              activeMultiProject={allProjects}
              workspace={workspace}
              visible={active}
              onOpenTerminal={onOpenTerminal}
              onClose={() => useLayout.getState().closeProjectsExplorer()}
              instance={`${id}-project-files`}
            />
          </div>
        </div>
      ) : (
        <ProjectsPanel visible={active} editor instance={id} onAddProject={onAddProject} />
      );
      break;
    case "explorer":
      body = allProjects ? (
        <MultiRootExplorerPanel projects={visibleProjects} workspace={workspace} reveal={explorerReveal} visible={active} onOpenTerminal={onOpenTerminal} />
      ) : root ? (
        <ExplorerPanel project={root} projectName={projectName || root} workspace={workspace} reveal={explorerReveal} visible={active} onOpenTerminal={onOpenTerminal} />
      ) : (
        <NeedsProject id={`${id}-empty`} label={TOOL_LABELS.explorer} />
      );
      break;
    case "search":
      body = <SearchPanel project={allProjects ? null : root} projects={visibleProjects} seed={searchSeed} active={active} instance={id} />;
      break;
    case "pullRequests":
    case "issues":
      body = allProjects ? <NeedsProject id={`${id}-empty`} label={TOOL_LABELS[tool]} /> : active && (tool === "issues" ? <IssuesPanel workspace={workspace} ui={ui} instance={id} /> : <PullRequestsPanel workspace={workspace} ui={ui} instance={id} />);
      break;
    case "scm":
      body = allProjects ? <NeedsProject id={`${id}-empty`} label={TOOL_LABELS.scm} /> : <SourceControlPanel workspace={workspace} visible={active} instance={id} />;
      break;
    case "tasks":
      body = root && !allProjects ? <TasksPanel project={root} /> : <NeedsProject id={`${id}-empty`} label={TOOL_LABELS.tasks} />;
      break;
    case "plugins":
      body = <PluginsPanel project={allProjects || group ? null : root} instance={id} />;
      break;
    case "skills":
      body = <SkillsPanel onReveal={onReveal} project={allProjects ? null : root} instance={id} />;
      break;
    case "history":
      body = <AgentHistoryPanel project={root} active={active} />;
      break;
    case "sidekick":
      body = <SidekickPanel project={root} scope={id} visible={active} tabId={tabId} view={sidekickView} />;
      break;
    case "codeGraph":
      body = active ? <CodeGraphPanel project={allProjects ? null : root} instance={id} /> : null;
      break;
    default: {
      const unreachable: never = tool;
      body = unreachable;
    }
  }

  return (
    <div id={id} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      {body}
      {tool === "explorer" && active && (root || allProjects) && !sidebarProjectsShowing && (
        <ProjectsPanel focusOnly onAddProject={onAddProject} />
      )}
    </div>
  );
}

import { CodeGraphPanel } from "../Panels/CodeGraphPanel/CodeGraphPanel";
