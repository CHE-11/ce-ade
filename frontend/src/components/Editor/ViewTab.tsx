import { SidekickPanel } from "../Agent/AgentChat";
import { EndpointerPanel } from "../SidePanels/EndpointerPanel/EndpointerPanel";
import { CommandsPanel } from "../Agent/CommandsPanel";
import { useMemo } from "react";
import { TOOL_LABELS, useLayout, type ToolId } from "../../lib/stores/layout";
import { useAllProjectsActive, useProjects } from "../../lib/stores/projects";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { ACPXTestPanel } from "../Agent/ACPXTestPanel";
import { AgentHistoryPanel } from "../Agent/AgentHistoryPanel";
import { CompanionPanel } from "../SidePanels/CompanionPanel";
import { ChatStatsPanel } from "../Agent/ChatStatsPanel";
import { ExplorerPanel } from "../SidePanels/Explorer/ExplorerPanel";
import { MultiRootExplorerPanel } from "../SidePanels/Explorer/MultiRootExplorerPanel";
import { ProjectsFilesPanel, resolveProjectsExplorerTarget } from "../SidePanels/ProjectsPanel/ProjectsFilesPanel";
import { ProjectsTree } from "../SidePanels/ProjectsPanel/ProjectsTree";
import { SearchPanel } from "../SidePanels/SearchPanel/SearchPanel";
import { SkillsPanel } from "../SidePanels/SkillsPanel/SkillsPanel";
import { PluginsPanel } from "../SidePanels/PluginsPanel/PluginsPanel";
import { SourceControlPanel } from "../Git/SourceControl/SourceControlPanel";
import { GithubPanel } from "../Git/GithubPanel";
import { TasksPanel } from "../SidePanels/TasksPanel/TasksPanel";
import { UsagePanel } from "../SidePanels/UsagePanel/UsagePanel"

type Props = {
  id: string;
  tool: ToolId;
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
export function ViewTab({ id, tool, project, projectName, workspace, ui, onReveal, explorerReveal, searchSeed, active, onOpenTerminal, onAddProject }: Props) {
  const projects = useProjects((state) => state.projects);
  const groups = useProjects((state) => state.groups);
  const group = useProjects((state) => groups.find((item) => item.id === state.activeId) ?? null);
  const allProjects = useAllProjectsActive() || group !== null;
  const visibleProjects = useMemo(() => group ? projects.filter((item) => group.projectIds.includes(item.id)) : projects, [group, projects]);
  const projectsExplorerProjectId = useLayout((state) => state.projectsExplorerProjectId);
  const sidebarProjectsShowing = useLayout((state) => !state.zen && ((state.left.open && state.left.active === "projects") || (state.right.open && state.right.active === "projects")));
  const showProjectsExplorer = !sidebarProjectsShowing && resolveProjectsExplorerTarget(projectsExplorerProjectId, projects, groups) !== null;
  const root = project || null;

  let body = null;
  switch (tool) {
    case "endpointer":
      return <EndpointerPanel />;
    case "companion":
      body = active ? <CompanionPanel /> : null;
      break;
    case "usage":
      body = <UsagePanel visible={active} instance={id} />;
      break;
    case "projects":
      body = showProjectsExplorer && projectsExplorerProjectId ? (
        <div id={`${id}-projects-split`} className="flex min-h-0 min-w-0 flex-1">
          <div id={`${id}-projects-pane`} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ProjectsTree visible={active} onAddProject={onAddProject} />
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
        <ProjectsTree visible={active} onAddProject={onAddProject} />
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
      body = allProjects ? <NeedsProject id={`${id}-empty`} label={TOOL_LABELS[tool]} /> : active && <GithubPanel tool={tool} workspace={workspace} ui={ui} instance={id} />;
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
    case "commands":
      body = <CommandsPanel visible={active} instance={id} />;
      break;
    case "sidekick":
      body = active && <SidekickPanel project={root} scope={id} />;
      break;
    case "chatstats":
      body = <ChatStatsPanel project={root} visible={active} instance={id} />;
      break;
    case "acpx":
      body = <ACPXTestPanel project={root} visible={active} instance={id} />;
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
        <ProjectsTree focusOnly onAddProject={onAddProject} />
      )}
    </div>
  );
}

