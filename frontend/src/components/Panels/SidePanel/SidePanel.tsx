import { ErrorsPanel } from "../ErrorsPanel/ErrorsPanel";
import { AgentLogPanel } from "../AgentLogPanel/AgentLogPanel";
import { CompletionLogPanel } from "../CompletionLogPanel/CompletionLogPanel";
import { FocusLogPanel } from "../FocusLogPanel/FocusLogPanel";
import { TerminalPanel } from "../TerminalPanel/TerminalPanel";
import { SidekickPanel } from "../SidekickPanel/SidekickPanel";
import { EndpointerPanel } from "../EndpointerPanel/EndpointerPanel";
import { CommandsPanel } from "../CommandsPanel/CommandsPanel";
import { memo, useMemo, useState } from "react";
import { cn } from "../../../lib/cn";
import { useLayout, type SideId } from "../../../lib/stores/layout";
import { useProjects } from "../../../lib/stores/projects";
import type { GitUi, Workspace } from "../../../lib/use-git-ui";
import { ACPXTestPanel } from "../ACPXTestPanel/ACPXTestPanel";
import { AgentHistoryPanel } from "../AgentHistoryPanel/AgentHistoryPanel";
import { CompanionPanel } from "../CompanionPanel/CompanionPanel";
import { ChatStatsPanel } from "../ChatStatsPanel/ChatStatsPanel";
import { ExplorerPanel } from "../ExplorerPanel/ExplorerPanel";
import { MultiRootExplorerPanel } from "../MultiRootExplorerPanel/MultiRootExplorerPanel";
import { ProjectsPanel } from "../ProjectsPanel/ProjectsPanel";
import { SearchPanel } from "../SearchPanel/SearchPanel";
import { SourceControlPanel } from "../SourceControlPanel/SourceControlPanel";
import { IssuesPanel } from "../IssuesPanel/IssuesPanel";
import { PullRequestsPanel } from "../PullRequestsPanel/PullRequestsPanel";
import { PluginsPanel } from "../PluginsPanel/PluginsPanel";
import { SkillsPanel } from "../SkillsPanel/SkillsPanel";
import { TasksPanel } from "../TasksPanel/TasksPanel";
import { UsagePanel } from "../UsagePanel/UsagePanel";

type Props = {
  side: SideId | "bottom";
  project: string | null;
  projectName: string;
  allProjects: boolean;
  workspace: Workspace;
  ui: GitUi;
  onReveal: (path: string, expand?: boolean) => void;
  explorerReveal: { path: string; nonce: number; expand?: boolean } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

/** Tools on one side stay mounted so switching views keeps their state. A side shows one tool at a time. */
export const SidePanel = memo(function SidePanel({ side, project, projectName, allProjects, workspace, ui, onReveal, explorerReveal, searchSeed, onOpenTerminal, onAddProject }: Props) {
  const order = useLayout((state) => side === "bottom" ? state.bottomTools : state[side].order);
  const view = useLayout((state) => side === "bottom" ? state.bottomTab : state[side].active);
  const sideVisible = useLayout((state) => !state.zen && (side === "bottom" ? state.bottomOpen && !state.bottomCollapsed : state[side].open));
  const usageVisible = sideVisible && view === "usage";
  const projectsVisible = sideVisible && view === "projects";
  const explorerVisible = sideVisible && view === "explorer";
  const [explorerHost, setExplorerHost] = useState<HTMLDivElement | null>(null);
  const projectsShowing = useLayout(state => (state.left.open && state.left.active === "projects") ||
    (state.right.open && state.right.active === "projects") ||
    (state.bottomOpen && !state.bottomCollapsed && state.bottomTab === "projects"));
  const explorerFocus = explorerVisible && !projectsShowing;
  const projects = useProjects((state) => state.projects);
  const group = useProjects((state) => state.groups.find((item) => item.id === state.activeId) ?? null);
  const visibleProjects = useMemo(() => group ? projects.filter((project) => group.projectIds.includes(project.id)) : projects, [group, projects]);

  return (
    <aside id={side === "bottom" ? "bottom-tools" : side === "left" ? "side-panel" : "side-panel-right"} className={cn("min-h-0 min-w-0 flex-1 flex-col bg-chrome", side === "bottom" && !view ? "hidden" : "flex")}>

      {order.includes("terminal") && (
        <div id="bottom-panel-terminal" className={cn("min-h-0 min-w-0 flex-1", view === "terminal" ? "flex" : "hidden")}>
          <TerminalPanel project={project} visible={sideVisible && view === "terminal"} onError={workspace.reportError} />
        </div>
      )}
      {order.includes("agent") && (
        <div id="bottom-panel-agent" className={view === "agent" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <AgentLogPanel />
        </div>
      )}
      {sideVisible && view === "completion" && <CompletionLogPanel key={project} project={project} />}
      {sideVisible && view === "focus" && <FocusLogPanel />}
      {sideVisible && view === "errors" && <ErrorsPanel project={project} />}
      {sideVisible && view === "companion" && <CompanionPanel />}
      {order.includes("endpointer") && (
        <div id={`side-view-endpointer-${side}`} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "endpointer" ? "flex" : "hidden")}>
          <EndpointerPanel />
        </div>
      )}
      {order.includes("usage") ? (
        <div id={`side-view-usage-${side}`} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "usage" ? "flex" : "hidden")}>
          <UsagePanel visible={usageVisible} instance={side} />
        </div>
      ) : null}
      {order.includes("projects") ? (
        <div id={side === "left" ? "side-view-projects" : "side-view-projects-right"} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "projects" ? "flex" : "hidden")}>
          <div id={side === "left" ? "projects-pane" : "projects-pane-right"} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ProjectsPanel visible={projectsVisible} explorerHost={explorerFocus ? explorerHost : null} onAddProject={onAddProject} />
          </div>
        </div>
      ) : null}
      {project && order.includes("explorer") ? (
        <div id="side-view-explorer" ref={setExplorerHost} className={cn("min-h-0 flex-1 flex-col", view === "explorer" ? "flex" : "hidden")}>
          {/* Keep the files above the shared Focus portal when switching root modes. */}
          <div id="side-explorer-files" className="flex min-h-0 flex-1 flex-col">
            {allProjects ? (
              <MultiRootExplorerPanel projects={visibleProjects} workspace={workspace} reveal={explorerReveal} visible={explorerVisible} onOpenTerminal={onOpenTerminal} />
            ) : (
              <ExplorerPanel project={project} projectName={projectName} workspace={workspace} reveal={explorerReveal} visible={explorerVisible} onOpenTerminal={onOpenTerminal} />
            )}
          </div>
          {explorerFocus && !order.includes("projects") && <ProjectsPanel focusOnly onAddProject={onAddProject} />}
        </div>
      ) : null}
      {order.includes("search") ? (
        <div id={side === "left" ? "side-view-search" : "side-view-search-right"} className={cn("min-h-0 flex-1 flex-col", view === "search" ? "flex" : "hidden")}>
          <SearchPanel project={allProjects ? null : project} projects={visibleProjects} seed={searchSeed} active={sideVisible && view === "search"} />
        </div>
      ) : null}
      {project && sideVisible && (view === "pullRequests" || view === "issues") && (
        allProjects ? <ProjectRequired feature={view === "issues" ? "Issues" : "Pull Request"} /> :
          (view === "issues" ? <IssuesPanel workspace={workspace} ui={ui} instance={side} /> : <PullRequestsPanel workspace={workspace} ui={ui} instance={side} />)
      )}
      {project && order.includes("scm") ? (
        <div id="side-view-scm" className={cn("min-h-0 flex-1 flex-col", view === "scm" ? "flex" : "hidden")}>
          {allProjects ? <ProjectRequired feature="Source Control" /> : <SourceControlPanel workspace={workspace} visible={sideVisible && view === "scm"} />}
        </div>
      ) : null}
      {project && order.includes("tasks") ? (
        <div id={side === "left" ? "side-view-tasks" : "side-view-tasks-right"} className={cn("min-h-0 flex-1 flex-col", view === "tasks" ? "flex" : "hidden")}>
          {allProjects ? <ProjectRequired feature="Tasks" /> : <TasksPanel project={project} visible={sideVisible && view === "tasks"} />}
        </div>
      ) : null}
      {order.includes("plugins") && (
        <div id={`side-view-plugins-${side}`} className={cn("min-h-0 flex-1 flex-col", view === "plugins" ? "flex" : "hidden")}>
          <PluginsPanel project={allProjects ? null : project} />
        </div>
      )}
      {order.includes("skills") ? (
        <div id={side === "left" ? "side-view-skills" : "side-view-skills-right"} className={cn("min-h-0 flex-1 flex-col", view === "skills" ? "flex" : "hidden")}>
          <SkillsPanel onReveal={onReveal} project={allProjects ? null : project} />
        </div>
      ) : null}
      {order.includes("history") ? (
        <div id={side === "left" ? "side-view-history" : "side-view-history-right"} className={cn("min-h-0 flex-1 flex-col", view === "history" ? "flex" : "hidden")}>
          <AgentHistoryPanel project={project} active={sideVisible && view === "history"} />
        </div>
      ) : null}
      {sideVisible && view === "sidekick" && <SidekickPanel project={project} scope={side + "-sidekick"} />}
      {order.includes("chatstats") ? (
        <div id={side === "left" ? "side-view-chatstats" : "side-view-chatstats-right"} className={cn("min-h-0 flex-1 flex-col", view === "chatstats" ? "flex" : "hidden")}>
          <ChatStatsPanel project={project} visible={view === "chatstats"} instance={side === "left" ? undefined : side} />
        </div>
      ) : null}
      {order.includes("commands") ? (
        <div id={side === "left" ? "side-view-commands" : "side-view-commands-right"} className={cn("min-h-0 flex-1 flex-col", view === "commands" ? "flex" : "hidden")}>
          <CommandsPanel visible={view === "commands"} instance={side === "left" ? undefined : side} />
        </div>
      ) : null}
      {order.includes("acpx") ? (
        <div id={side === "left" ? "side-view-acpx" : "side-view-acpx-right"} className={cn("min-h-0 flex-1 flex-col", view === "acpx" ? "flex" : "hidden")}>
          <ACPXTestPanel project={project} visible={view === "acpx"} instance={side} />
        </div>
      ) : null}
    </aside>
  );
});

function ProjectRequired({ feature }: { feature: string }) {
  return <p className="m-auto px-4 text-center text-xs text-zinc-500">Please select one Project to use {feature}.</p>;
}

