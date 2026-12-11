import { memo } from "react";
import { cn } from "../../lib/cn";
import { useLayout, type SideId } from "../../lib/stores/layout";
import { useProjects } from "../../lib/stores/projects";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { ACPXTestPanel } from "../Agent/ACPXTestPanel";
import { AgentHistoryPanel } from "../Agent/AgentHistoryPanel";
import { ChatStatsPanel } from "../Agent/ChatStatsPanel";
import { ExplorerPanel } from "../Explorer/ExplorerPanel";
import { MultiRootExplorerPanel } from "../Explorer/MultiRootExplorerPanel";
import { ProjectsTree } from "../Projects/ProjectsTree";
import { SearchPanel } from "../Search/SearchPanel";
import { SourceControlPanel } from "../SourceControl/SourceControlPanel";
import { SkillsPanel } from "../Skills/SkillsPanel";
import { ShortcutsPanel } from "../Shortcuts/ShortcutsPanel";
import { TasksPanel } from "../Tasks/TasksPanel";

type Props = {
  side: SideId;
  project: string | null;
  projectName: string;
  allProjects: boolean;
  workspace: Workspace;
  ui: GitUi;
  explorerReveal: { path: string; nonce: number } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

/** Tools on one side stay mounted so switching views keeps their state. A side shows one tool at a time. */
export const SidePanel = memo(function SidePanel({ side, project, projectName, allProjects, workspace, ui, explorerReveal, searchSeed, onOpenTerminal, onAddProject }: Props) {
  const order = useLayout((state) => state[side].order);
  const view = useLayout((state) => state[side].active);
  const shortcutsOpen = useLayout((state) => state.shortcutsOpen);
  const projects = useProjects((state) => state.projects);
  const showingShortcuts = side === "left" && shortcutsOpen;

  return (
    <aside id={side === "left" ? "side-panel" : "side-panel-right"} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      {order.includes("projects") ? (
        <div id={side === "left" ? "side-view-projects" : "side-view-projects-right"} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "projects" && !showingShortcuts ? "flex" : "hidden")}>
          <div id={side === "left" ? "projects-pane" : "projects-pane-right"} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ProjectsTree onAddProject={onAddProject} />
          </div>
        </div>
      ) : null}
      {project && order.includes("explorer") ? (
        <div id="side-view-explorer" className={cn("min-h-0 flex-1 flex-col", view === "explorer" && !showingShortcuts ? "flex" : "hidden")}>
          {allProjects ? (
            <MultiRootExplorerPanel projects={projects} workspace={workspace} reveal={explorerReveal} onOpenTerminal={onOpenTerminal} />
          ) : (
            <ExplorerPanel project={project} projectName={projectName} workspace={workspace} reveal={explorerReveal} onOpenTerminal={onOpenTerminal} />
          )}
        </div>
      ) : null}
      {order.includes("search") ? (
        <div id={side === "left" ? "side-view-search" : "side-view-search-right"} className={cn("min-h-0 flex-1 flex-col", view === "search" && !showingShortcuts ? "flex" : "hidden")}>
          <SearchPanel project={allProjects ? null : project} projects={projects} seed={searchSeed} active={view === "search" && !showingShortcuts} />
        </div>
      ) : null}
      {project && order.includes("scm") ? (
        <div id="side-view-scm" className={cn("min-h-0 flex-1 flex-col", view === "scm" && !showingShortcuts ? "flex" : "hidden")}>
          {allProjects ? <ProjectRequired feature="Source Control" /> : <SourceControlPanel workspace={workspace} ui={ui} />}
        </div>
      ) : null}
      {project && order.includes("tasks") ? (
        <div id={side === "left" ? "side-view-tasks" : "side-view-tasks-right"} className={cn("min-h-0 flex-1 flex-col", view === "tasks" && !showingShortcuts ? "flex" : "hidden")}>
          {allProjects ? <ProjectRequired feature="Tasks" /> : <TasksPanel project={project} />}
        </div>
      ) : null}
      {order.includes("skills") ? (
        <div id={side === "left" ? "side-view-skills" : "side-view-skills-right"} className={cn("min-h-0 flex-1 flex-col", view === "skills" && !showingShortcuts ? "flex" : "hidden")}>
          <SkillsPanel project={allProjects ? null : project} />
        </div>
      ) : null}
      {order.includes("history") ? (
        <div id={side === "left" ? "side-view-history" : "side-view-history-right"} className={cn("min-h-0 flex-1 flex-col", view === "history" && !showingShortcuts ? "flex" : "hidden")}>
          <AgentHistoryPanel project={project} active={view === "history" && !showingShortcuts} />
        </div>
      ) : null}
      {order.includes("chatstats") ? (
        <div id={side === "left" ? "side-view-chatstats" : "side-view-chatstats-right"} className={cn("min-h-0 flex-1 flex-col", view === "chatstats" && !showingShortcuts ? "flex" : "hidden")}>
          <ChatStatsPanel project={project} visible={view === "chatstats" && !showingShortcuts} instance={side === "left" ? undefined : "right"} />
        </div>
      ) : null}
      {order.includes("acpx") ? (
        <div id={side === "left" ? "side-view-acpx" : "side-view-acpx-right"} className={cn("min-h-0 flex-1 flex-col", view === "acpx" && !showingShortcuts ? "flex" : "hidden")}>
          <ACPXTestPanel project={project} visible={view === "acpx" && !showingShortcuts} instance={side} />
        </div>
      ) : null}
      {side === "left" ? (
        <div id="side-view-shortcuts" className={cn("min-h-0 flex-1 flex-col", showingShortcuts ? "flex" : "hidden")}>
          <ShortcutsPanel active={showingShortcuts} />
        </div>
      ) : null}
    </aside>
  );
});

function ProjectRequired({ feature }: { feature: string }) {
  return <p className="m-auto px-4 text-center text-xs text-zinc-500">Please select one Project to use {feature}.</p>;
}
