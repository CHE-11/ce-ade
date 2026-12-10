import type { Project } from "../../../../types/git";
import { openSavedProject } from "../../lib/open-project";
import { TOOL_LABELS, useLayout, type ToolId } from "../../lib/stores/layout";
import { useProjects } from "../../lib/stores/projects";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { AgentHistoryPanel } from "../Agent/AgentHistoryPanel";
import { ExplorerPanel } from "../Explorer/ExplorerPanel";
import { ProjectsTree } from "../Projects/ProjectsTree";
import { SearchPanel } from "../Search/SearchPanel";
import { SkillsPanel } from "../Skills/SkillsPanel";
import { SourceControlPanel } from "../SourceControl/SourceControlPanel";
import { TasksPanel } from "../Tasks/TasksPanel";

type Props = {
  id: string;
  tool: ToolId;
  project: string | null;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  explorerReveal: { path: string; nonce: number } | null;
  searchSeed: { text: string; nonce: number } | null;
  /** The editor tab is the one on screen. Search and history wait until then. */
  active: boolean;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

function NeedsProject({ id, label }: { id: string; label: string }) {
  return (
    <div id={id} className="flex flex-1 items-center justify-center px-6 text-center text-xs text-zinc-500">
      Open a project to use {label}.
    </div>
  );
}

/** A second copy of a sidebar tool. The rail icon and the side panel stay as they were. */
export function ViewTab({ id, tool, project, projectName, workspace, ui, explorerReveal, searchSeed, active, onOpenTerminal, onAddProject }: Props) {
  const projects = useProjects((state) => state.projects);
  const root = project || null;

  const toggleFiles = (item: Project) => {
    void (async () => {
      if (!(await openSavedProject(item.id))) return;
      useLayout.getState().showTool("explorer");
    })();
  };

  let body = null;
  switch (tool) {
    case "projects":
      body = <ProjectsTree onAddProject={onAddProject} filesProjectId={null} onToggleFiles={toggleFiles} />;
      break;
    case "explorer":
      body = root ? (
        <ExplorerPanel project={root} projectName={projectName || root} workspace={workspace} reveal={explorerReveal} onOpenTerminal={onOpenTerminal} />
      ) : (
        <NeedsProject id={`${id}-empty`} label={TOOL_LABELS.explorer} />
      );
      break;
    case "search":
      body = <SearchPanel project={root} projects={projects} seed={searchSeed} active={active} instance={id} />;
      break;
    case "scm":
      body = <SourceControlPanel workspace={workspace} ui={ui} instance={id} />;
      break;
    case "tasks":
      body = root ? <TasksPanel project={root} /> : <NeedsProject id={`${id}-empty`} label={TOOL_LABELS.tasks} />;
      break;
    case "skills":
      body = <SkillsPanel project={root} instance={id} />;
      break;
    case "history":
      body = <AgentHistoryPanel project={root} active={active} />;
      break;
    default: {
      const unreachable: never = tool;
      body = unreachable;
    }
  }

  return (
    <div id={id} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      {body}
    </div>
  );
}
