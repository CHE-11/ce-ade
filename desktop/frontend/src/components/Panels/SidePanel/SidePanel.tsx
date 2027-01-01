import { Button } from "../../Button";
import { ErrorsPanel } from "../ErrorsPanel/ErrorsPanel";
import { LogsPanel } from "../LogsPanel/LogsPanel";
import { selectedAgent, useConnect } from "@/lib/stores/connect";
import { AgentRunsPanelView } from "../ConnectPanel/AgentRunsPanelView";
import { TerminalPanel } from "../TerminalPanel/TerminalPanel";
import { SidekickPanel } from "../SidekickPanel/SidekickPanel";
import { EndpointerPanel } from "../EndpointerPanel/EndpointerPanel";
import { memo, useCallback, useMemo, useState } from "react";
import { cn } from "../../../lib/cn";
import { useLayout, type SideId } from "../../../lib/stores/layout";
import { useProjects } from "../../../lib/stores/projects";
import type { GitUi, Workspace } from "../../../lib/use-git-ui";
import { AIHistoryPanel } from "../AIHistoryPanel/AIHistoryPanel";
import { ConnectPanel } from "../ConnectPanel/ConnectPanel";
import { ExplorerPanel } from "../ExplorerPanel/ExplorerPanel";
import { useAgentFiles } from "@/lib/connect/agent-files";
import { MultiRootExplorerPanel } from "../MultiRootExplorerPanel/MultiRootExplorerPanel";
import { ProjectsPanel } from "../ProjectsPanel/ProjectsPanel";
import { SearchPanel } from "../SearchPanel/SearchPanel";
import { IssuesPanel } from "../IssuesPanel/IssuesPanel";
import { PullRequestsPanel } from "../PullRequestsPanel/PullRequestsPanel";
import { SkillsAndPlugingsPanel } from "../SkillsAndPlugingsPanel/SkillsAndPlugingsPanel";
import { TasksPanel } from "../TasksPanel/TasksPanel";
import { AIUsagePanel } from "../AIUsagePanel/AIUsagePanel";
import { RunawayPanel } from "../RunawayPanel/RunawayPanel";
import { ModelsPanel } from "../ModelsPanel/ModelsPanel";

type Props = {
  side: SideId | "bottom";
  project: string | null;
  projectName: string;
  allProjects: boolean;
  workspace: Workspace;
  ui: GitUi;
  explorerReveal: { path: string; nonce: number; expand?: boolean } | null;
  searchSeed: { text: string; nonce: number } | null;
  onOpenTerminal: (cwd: string) => void;
  onAddProject: () => void;
};

/** Tools on one side stay mounted so switching views keeps their state. A side shows one tool at a time. */
export const SidePanel = memo(function SidePanel({ side, project, projectName, allProjects, workspace, ui, explorerReveal, searchSeed, onOpenTerminal, onAddProject }: Props) {
  const remote = useConnect(selectedAgent);
  const order = useLayout((state) => side === "bottom" ? state.bottomTools : state[side].order);
  const sidekickView = useLayout(state => state.sidekickView);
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
  const openAgentSettings = useCallback(() => ui.openSettings("agents"), [ui.openSettings]);

  return (
    <aside id={side === "bottom" ? "bottom-tools" : side === "left" ? "side-panel" : "side-panel-right"} className={cn("min-h-0 min-w-0 flex-1 flex-col bg-chrome", side === "bottom" && !view ? "hidden" : "flex")}>

      {order.includes("terminal") && (
        <div id="bottom-panel-terminal" className={cn("min-h-0 min-w-0 flex-1", !remote && view === "terminal" ? "flex" : "hidden")} inert={!!remote}>
          <TerminalPanel project={project} visible={!remote && sideVisible && view === "terminal"} onError={workspace.reportError} />
        </div>
      )}
      {remote && sideVisible && (view === "terminal" || view === "tasks") &&
        <AgentRunsPanelView computer={remote} tasks={view === "tasks"} />}
      {remote && sideVisible && (view === "logs" || view === "errors" || view === "sidekick") &&
        <div id={"agent-tools-" + side} className="m-auto flex flex-col items-center gap-2 p-3 text-center text-xs text-zinc-400">
          <p id={"agent-tools-message-" + side}>This panel is local. Agent task output is in Terminal.</p>
          <Button id={"agent-tools-terminal-" + side} size="xs" onClick={() => useLayout.getState().showTool("terminal")}>Show Agent terminal</Button>
        </div>}
      {!remote && sideVisible && view === "logs" && <LogsPanel project={project} />}
      {!remote && sideVisible && view === "errors" && <ErrorsPanel project={project} />}
      {sideVisible && view === "connect" && <ConnectPanel />}
      {order.includes("endpointer") && (
        <div id={`side-view-endpointer-${side}`} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "endpointer" ? "flex" : "hidden")}>
          <EndpointerPanel />
        </div>
      )}
      {order.includes("usage") ? (
        <div id={`side-view-usage-${side}`} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "usage" ? "flex" : "hidden")}>
          <AIUsagePanel settings={openAgentSettings} visible={usageVisible} instance={side} />
        </div>
      ) : null}
      {order.includes("runaway") && view === "runaway" && <RunawayPanel instance={side} visible={sideVisible} />}
      {order.includes("models") ? (
        <div id={`side-view-models-${side}`} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "models" ? "flex" : "hidden")}>
          <ModelsPanel instance={side} visible={sideVisible && view === "models"} />
        </div>
      ) : null}
      {order.includes("projects") ? (
        <div id={side === "left" ? "side-view-projects" : "side-view-projects-right"} className={cn("min-h-0 min-w-0 flex-1 flex-col", view === "projects" ? "flex" : "hidden")}>
          <div id={side === "left" ? "projects-pane" : "projects-pane-right"} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ProjectsPanel sidebar visible={projectsVisible} explorerHost={explorerFocus ? explorerHost : null} onAddProject={onAddProject} />
          </div>
        </div>
      ) : null}
      {remote && explorerVisible && <AgentExplorer workspace={workspace} side={side} />}
      {!remote && project && order.includes("explorer") ? (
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
      {!remote && project && order.includes("tasks") ? (
        <div id={side === "left" ? "side-view-tasks" : "side-view-tasks-right"} className={cn("min-h-0 flex-1 flex-col", view === "tasks" ? "flex" : "hidden")}>
          {allProjects ? <ProjectRequired feature="Tasks" /> : <TasksPanel project={project} visible={sideVisible && view === "tasks"} />}
        </div>
      ) : null}
      {order.includes("skills") ? (
        <div id={side === "left" ? "side-view-skills" : "side-view-skills-right"} className={cn("min-h-0 flex-1 flex-col", view === "skills" ? "flex" : "hidden")}>
          <SkillsAndPlugingsPanel project={allProjects ? null : project} />
        </div>
      ) : null}
      {order.includes("history") ? (
        <div id={side === "left" ? "side-view-history" : "side-view-history-right"} className={cn("min-h-0 flex-1 flex-col", view === "history" ? "flex" : "hidden")}>
          <AIHistoryPanel project={project} active={sideVisible && view === "history"} />
        </div>
      ) : null}
      {order.includes("sidekick") && <SidekickPanel visible={!remote && sideVisible && view === "sidekick"} view={sidekickView} project={project} scope={side + "-sidekick"} />}
      {sideVisible && view === "codeGraph" && <CodeGraphPanel project={allProjects ? null : project} instance={side} />}
    </aside>
  );
});

/** The same Explorer, for the files of the computer that is being controlled. */
function AgentExplorer({ workspace, side }: { workspace: Workspace; side: Props["side"] }) {
  const host = useAgentFiles(state => state.current);
  const unavailable = useAgentFiles(state => state.unavailable);
  if (!host) return <p id="agent-explorer-hint" className="m-auto px-4 text-center text-xs text-zinc-400">
    {unavailable ?? "Connect to the computer to browse its files."}
  </p>;
  return <div id={"side-view-agent-explorer-" + side} className="flex min-h-0 flex-1 flex-col">
    <ExplorerPanel host={host} project={host.files.key} projectName={host.title} workspace={workspace} reveal={null} onOpenFile={host.open} />
  </div>;
}

function ProjectRequired({ feature }: { feature: string }) {
  return <p className="m-auto px-4 text-center text-xs text-zinc-500">Please select one Project to use {feature}.</p>;
}

import { CodeGraphPanel } from "../CodeGraphPanel/CodeGraphPanel";
