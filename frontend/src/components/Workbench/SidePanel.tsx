import { useEffect, useRef, useState } from "react";
import type { Project } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { openSavedProject } from "../../lib/open-project";
import { sameProject } from "../../lib/paths";
import { collapseSideAfterFiles, expandSideForFiles, useLayout, type SideId } from "../../lib/stores/layout";
import { useProjects } from "../../lib/stores/projects";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { readState, writeState } from "../../lib/workspace-state";
import { AgentHistoryPanel } from "../Agent/AgentHistoryPanel";
import { ExplorerPanel } from "../Explorer/ExplorerPanel";
import { ProjectsTree } from "../Projects/ProjectsTree";
import { SearchPanel } from "../Search/SearchPanel";
import { SourceControlPanel } from "../SourceControl/SourceControlPanel";
import { SkillsPanel } from "../Skills/SkillsPanel";
import { TasksPanel } from "../Tasks/TasksPanel";
import { Splitter } from "./Splitter";

const FILES_SPLIT_KEY = "projects-files-width";
const PANE_MIN = 120;

function readFilesSplit() {
  const saved = readState<unknown>(FILES_SPLIT_KEY, null);
  return typeof saved === "number" && Number.isFinite(saved) ? saved : null;
}

/** Keeps both the project tree and the file explorer wide enough to use. */
function paneBounds(available: number) {
  const room = Math.max(0, available - 1);
  const min = Math.min(PANE_MIN, Math.max(72, Math.floor(room / 2)));
  const max = Math.max(min, room - min);
  return { min, max };
}

type Props = {
  side: SideId;
  project: string | null;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  explorerReveal: { path: string; nonce: number } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

/** Tools on one side stay mounted so switching views keeps their state. */
export function SidePanel({ side, project, projectName, workspace, ui, explorerReveal, searchSeed, onOpenTerminal, onAddProject }: Props) {
  const order = useLayout((state) => state[side].order);
  const view = useLayout((state) => state[side].active);
  const withExplorer = useLayout((state) => state[side].withExplorer);
  const projects = useProjects((state) => state.projects);
  const sideWidth = useLayout((state) => state[side].width);
  const [filesId, setFilesId] = useState<string | null>(null);
  const [filesSplit, setFilesSplit] = useState<number | null>(readFilesSplit);
  const [frameWidth, setFrameWidth] = useState(0);
  const frameRef = useRef<HTMLDivElement>(null);
  const hasProjects = order.includes("projects");
  const explorerHere = order.includes("explorer");

  useEffect(() => {
    if (filesId && (!projects.some((item) => item.id === filesId) || explorerHere)) setFilesId(null);
  }, [filesId, projects, explorerHere]);

  useEffect(() => {
    if (!hasProjects) return;
    const node = frameRef.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      if (width <= 0) return;
      setFrameWidth((current) => (Math.abs(current - width) <= 1 ? current : width));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasProjects, view]);

  const activeProject = project ? (projects.find((item) => sameProject(item.path, project)) ?? null) : null;
  const pairedBrowser = withExplorer && view === "projects" && explorerHere && activeProject !== null;
  const browserId = pairedBrowser && activeProject ? activeProject.id : explorerHere ? null : filesId;
  const browserProject = projects.find((item) => item.id === browserId) ?? null;

  const toggleFiles = (item: Project) => {
    void (async () => {
      const slot = useLayout.getState()[side];
      const activeId = useProjects.getState().activeId;
      const onThisSide = slot.order.includes("explorer");
      const showingThis = onThisSide
        ? slot.open && slot.withExplorer && slot.active === "projects" && activeId === item.id
        : filesId === item.id;
      if (showingThis) {
        if (onThisSide) useLayout.getState().toggleTool("explorer");
        else {
          setFilesId(null);
          collapseSideAfterFiles(side);
        }
        return;
      }
      if (!(await openSavedProject(item.id))) return;
      const latest = useLayout.getState()[side];
      if (!latest.order.includes("explorer")) {
        setFilesId(item.id);
        expandSideForFiles(side);
        return;
      }
      const paired = latest.open && latest.withExplorer && latest.active === "projects";
      if (!paired) useLayout.getState().showTool("explorer");
    })();
  };

  const explorerTarget = browserProject ? { path: browserProject.path, name: browserProject.name } : null;
  const showFiles = view === "projects" && explorerTarget !== null;
  const available = frameWidth > 0 ? frameWidth : sideWidth;
  const bounds = paneBounds(available);
  const projectsWidth = Math.min(bounds.max, Math.max(bounds.min, filesSplit ?? Math.round(Math.max(0, available - 1) / 2)));

  return (
    <aside id={side === "left" ? "side-panel" : "side-panel-right"} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      {hasProjects ? (
        <div id={side === "left" ? "side-view-projects" : "side-view-projects-right"} ref={frameRef} className={cn("min-h-0 min-w-0 flex-1", view === "projects" ? "flex" : "hidden")}>
          <div
            id={side === "left" ? "projects-pane" : "projects-pane-right"}
            className={cn("flex min-h-0 min-w-0 flex-col", showFiles ? "shrink-0" : "flex-1")}
            style={showFiles ? { width: projectsWidth } : undefined}
          >
            <ProjectsTree onAddProject={onAddProject} filesProjectId={browserId} onToggleFiles={toggleFiles} />
          </div>
          {showFiles && explorerTarget ? (
            <>
              <Splitter
                id={side === "left" ? "projects-files-splitter" : "projects-files-splitter-right"}
                orientation="vertical"
                size={projectsWidth}
                min={bounds.min}
                max={bounds.max}
                onResize={setFilesSplit}
                onCommit={(size) => writeState(FILES_SPLIT_KEY, size)}
                onReset={() => {
                  setFilesSplit(null);
                  writeState(FILES_SPLIT_KEY, null);
                }}
                label="Resize projects and files"
              />
              <div id={side === "left" ? "projects-files-pane" : "projects-files-pane-right"} className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ExplorerPanel
                  project={explorerTarget.path}
                  projectName={explorerTarget.name}
                  workspace={workspace}
                  reveal={project && sameProject(explorerTarget.path, project) ? explorerReveal : null}
                  onOpenTerminal={onOpenTerminal}
                />
              </div>
            </>
          ) : null}
        </div>
      ) : null}
      {project && order.includes("explorer") && !showFiles ? (
        <div id="side-view-explorer" className={cn("min-h-0 flex-1 flex-col", view === "explorer" ? "flex" : "hidden")}>
          <ExplorerPanel project={project} projectName={projectName} workspace={workspace} reveal={explorerReveal} onOpenTerminal={onOpenTerminal} />
        </div>
      ) : null}
      {order.includes("search") ? (
        <div id={side === "left" ? "side-view-search" : "side-view-search-right"} className={cn("min-h-0 flex-1 flex-col", view === "search" ? "flex" : "hidden")}>
          <SearchPanel project={project} projects={projects} seed={searchSeed} active={view === "search"} />
        </div>
      ) : null}
      {project && order.includes("scm") ? (
        <div id="side-view-scm" className={cn("min-h-0 flex-1 flex-col", view === "scm" ? "flex" : "hidden")}>
          <SourceControlPanel workspace={workspace} ui={ui} />
        </div>
      ) : null}
      {project && order.includes("tasks") ? (
        <div id={side === "left" ? "side-view-tasks" : "side-view-tasks-right"} className={cn("min-h-0 flex-1 flex-col", view === "tasks" ? "flex" : "hidden")}>
          <TasksPanel project={project} />
        </div>
      ) : null}
      {order.includes("skills") ? (
        <div id={side === "left" ? "side-view-skills" : "side-view-skills-right"} className={cn("min-h-0 flex-1 flex-col", view === "skills" ? "flex" : "hidden")}>
          <SkillsPanel project={project} />
        </div>
      ) : null}
      {order.includes("history") ? (
        <div id={side === "left" ? "side-view-history" : "side-view-history-right"} className={cn("min-h-0 flex-1 flex-col", view === "history" ? "flex" : "hidden")}>
          <AgentHistoryPanel project={project} active={view === "history"} />
        </div>
      ) : null}
    </aside>
  );
}
