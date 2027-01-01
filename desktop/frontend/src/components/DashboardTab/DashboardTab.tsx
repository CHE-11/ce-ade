import { FolderPlus, Group, Loader2, Plus, SlidersHorizontal } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { usePrompts } from "../../lib/editor-actions";
import { useAgents } from "../../lib/stores/agents";
import { useLayout } from "../../lib/stores/layout";
import { useProjects } from "../../lib/stores/projects";
import { useRunaway } from "../../lib/stores/runaway";
import { useSettings } from "../../lib/stores/settings";
import { useRuns } from "../../lib/stores/swarm";
import { useTasks } from "../../lib/stores/tasks";
import { messageOf } from "../../lib/tree";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { useNewProjectDialog } from "../Dialogs/NewProjectDialog";
import { ProjectsTreeSettings } from "../Panels/ProjectsPanel/ProjectsTreeSettings";
import { writeProjectsTreeView as patchView } from "../Panels/ProjectsPanel/projects-tree-view";
import { useProjectDrop } from "../Panels/ProjectsPanel/useProjectDrop";
import { useProjectsTreeView } from "../Panels/ProjectsPanel/useProjectsTreeView";
import { RecentFiles } from "../RecentFiles";
import type { BriefRow } from "./brief";
import { clearFilters, filterDashboard } from "./dashboard-filter";
import { closeBrief, scrollTops, setQuickLaunchProject, toggleCard, useDashboardState } from "./dashboard-state";
import { writeDashboardView } from "./dashboard-view";
import { DashboardBoard } from "./DashboardBoard";
import { DashboardBrief } from "./DashboardBrief";
import { DashboardFilters } from "./DashboardFilters";
import { DashboardInsights } from "./DashboardInsights";
import { DashboardOverview } from "./DashboardOverview";
import { TextButton } from "./DashboardParts";
import { useDashboardQuestions } from "./DashboardQuestions";
import { DashboardQuickLaunch } from "./DashboardQuickLaunch";
import { DashboardRunsTab } from "./DashboardRunsTab";
import { DashboardTasks } from "./DashboardTasks";
import { DashboardToolbar } from "./DashboardToolbar";
import { focusCard } from "./focus-row";
import { focusReview } from "./ReviewQueue";
import { useDashboard } from "./useDashboard";
import { useDashboardView } from "./useDashboardView";

const notice = (caught: unknown) => usePrompts.getState().setNotice(messageOf(caught));

const addGroup = async (onShowAgent: () => void) => {
  try {
    await useProjects.getState().createGroup();
    // Groups only show in the Projects panel, where they are named and filled.
    useLayout.getState().showTool("projects");
    onShowAgent();
  } catch (caught) {
    notice(caught);
  }
};

/** A cross-project mission-control inbox. The queue stays independent of the sidebar's filters and of chat list refreshes. */
export function Dashboard({ onAddProject, onShowAgent }: { onAddProject: () => void; onShowAgent: () => void }) {
  const tree = useProjectsTreeView();
  const settings = useDashboardView();
  const { view, boardGroup, boardSort, density, quickLaunchOpen, collapsedColumns, showOverviewLimits } = settings;
  const compact = density === "compact";
  const rootRef = useRef<HTMLDivElement>(null);
  // A delayed open must not switch modes after the user has left the Dashboard.
  const showAgent = () => {
    if (rootRef.current) onShowAgent();
  };
  const data = useDashboard(showAgent);
  const query = useDashboardState((state) => state.query);
  const filter = useDashboardState((state) => state.filter);
  const provider = useDashboardState((state) => state.provider ?? null);
  const selection = useDashboardState((state) => state.projectId);
  const projectId = data.places.some((place) => place.id === selection) ? selection : null;
  const filters = { query, projectId, filter, provider };
  const filtered = Boolean(query.trim() || projectId || provider || filter !== "all");
  const visible = filterDashboard(data, filters);
  const questions = useDashboardQuestions(data, filters);
  const singleOpen = useSettings((state) => state.singleProjectOpen);

  // Count live background runs across Swarms, Runaway mode, and terminal tasks.
  const activeSwarms = useRuns((state) =>
    Object.values(state).filter((run) => !run.ended && !/^(done|finished|complete|cancelled|failed|interrupted)/i.test(run.phase)).length,
  );
  const activeRunaway = useRunaway((state) =>
    state.run && !/^(idle|done|stopped|finished|cancelled|failed)/i.test(state.run.phase) ? 1 : 0,
  );
  const activeTasks = useTasks((state) =>
    Object.values(state.runs).filter((run) => run.running && !run.stopped).length,
  );
  const activeRuns = activeSwarms + activeRunaway + activeTasks;

  const [settingsMenu, setSettingsMenu] = useState<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [briefOpen, setBriefOpen] = useState(() => useDashboardState.getState().brief.status !== "idle");
  const [target, setTarget] = useState<BriefRow["target"] | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const { dragOver, dropHandlers } = useProjectDrop(rootRef);
  const closeSettings = useCallback(() => setSettingsMenu(null), []);
  const closeMenu = useCallback(() => {
    setMenu(null);
    document.getElementById("dashboard-toolbar-view-" + view)?.focus({ preventScroll: true });
  }, [view]);
  const showAll = () => useDashboardState.setState(clearFilters);
  const review = (id = data.reviews[0]?.id) => {
    if (!id) return;
    showAll();
    if (view !== "dashboard") writeDashboardView({ view: "dashboard" });
    setTarget({ review: id });
  };
  const jump = (next: BriefRow["target"]) => {
    if ("card" in next) toggleCard(next.card, true);
    setTarget(next);
  };
  const stop = async (card: (typeof data.cards)[number]) => {
    try {
      await useAgents.getState().stopChat(card.projectPath, card.agent, card.session);
    } catch (caught) {
      notice(caught);
    }
  };
  const toggleQuickLaunch = (next?: boolean) => {
    const open = next ?? !quickLaunchOpen;
    writeDashboardView({ quickLaunchOpen: open });
    if (!open) document.getElementById("dashboard-toolbar-quick-launch")?.focus({ preventScroll: true });
  };
  const openQuickChatForProject = (targetProjectId: string) => {
    setQuickLaunchProject(targetProjectId);
    writeDashboardView({ quickLaunchOpen: true });
    window.requestAnimationFrame(() => document.getElementById("dashboard-quick-launch-prompt")?.focus());
  };

  // Restore the view on return, but start new searches at the top.
  const lastFilter = useRef(filters);
  useLayoutEffect(() => {
    const before = lastFilter.current;
    const changed = before.projectId !== projectId || before.query !== query || before.filter !== filter || before.provider !== provider;
    lastFilter.current = { projectId, query, filter, provider };
    if (changed) scrollTops.clear();
    if (pageRef.current) pageRef.current.scrollTop = scrollTops.get(view) ?? 0;
  }, [view, projectId, filter, query, provider]);
  useLayoutEffect(() => {
    if (!target || view !== "dashboard") return;
    if ("review" in target) {
      if (!focusReview(target.review)) document.getElementById("dashboard-reviews-title")?.focus();
    } else focusCard(target.card);
    setTarget(null);
  }, [target, view]);

  const controls = (
    <DashboardFilters
      filters={filters}
      data={data}
      view={view}
      briefOpen={briefOpen}
      onBrief={() => {
        if (briefOpen) closeBrief();
        setBriefOpen(!briefOpen);
      }}
    />
  );
  const quickLaunch = quickLaunchOpen ? (
    <DashboardQuickLaunch
      id="dashboard-quick-launch"
      data={data}
      projectId={projectId}
      onClose={() => toggleQuickLaunch(false)}
    />
  ) : null;
  const loadState = data.error ? (
    <div id="dashboard-load-error" role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-300 [overflow-wrap:anywhere]">
      {data.error}
      <TextButton id="dashboard-retry" disabled={data.loading} onClick={() => data.projects.forEach((p) => data.reload(p.id))}>Retry</TextButton>
    </div>
  ) : null;

  return (
    <div
      id="dashboard-tab"
      role="main"
      aria-label="Dashboard"
      data-text-find=""
      ref={rootRef}
      {...dropHandlers}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || menu || settingsMenu) return;
        const source = event.target as HTMLElement;
        if (!event.currentTarget.contains(source) || source.closest("input,textarea,select,[contenteditable=true],[role=combobox]")) return;
        if (event.key === "/" && view !== "insights") {
          event.preventDefault();
          document.getElementById("dashboard-search")?.focus();
          return;
        }
        if ((event.key === "n" || event.key === "N") && !event.shiftKey) {
          event.preventDefault();
          toggleQuickLaunch(true);
          window.requestAnimationFrame(() => document.getElementById("dashboard-quick-launch-prompt")?.focus());
        }
      }}
      onContextMenu={(event) => {
        const node = event.target;
        if (event.defaultPrevented || !(node instanceof Element) || !event.currentTarget.contains(node) || node.closest("input, textarea, select, pre, [role=dialog], .select-text")) return;
        event.preventDefault();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
      className={cn(
        "@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zinc-950 text-zinc-200 select-none",
        "[&_button]:focus-visible:outline-1 [&_button]:focus-visible:outline-sky-500",
        dragOver && "bg-sky-500/10 ring-1 ring-sky-500 ring-inset",
      )}
    >
      <DashboardToolbar
        id="dashboard-toolbar"
        settings={settings}
        waiting={data.reviews.length}
        activeRuns={activeRuns}
        quickLaunchOpen={quickLaunchOpen}
        onQuickLaunch={() => toggleQuickLaunch()}
        onReview={() => review()}
        onShowAgent={showAgent}
        actions={
          <>
            {data.loading ? <Loader2 id="dashboard-refreshing" size={13} aria-label="Refreshing chats" className="shrink-0 text-zinc-400 motion-safe:animate-spin" /> : null}
            <DashboardTasks places={data.places} onShowAgent={showAgent} onOpenRuns={() => writeDashboardView({ view: "runs" })} />
          </>
        }
      />
      <RecentFiles onOpened={showAgent} />
      <div
        id="dashboard-view"
        role="tabpanel"
        aria-labelledby={"dashboard-toolbar-view-" + view}
        ref={pageRef}
        onScroll={(event) => scrollTops.set(view, event.currentTarget.scrollTop)}
        className={cn("min-h-0 min-w-0 flex-1", view === "board" ? "flex flex-col overflow-hidden" : "overflow-auto")}
      >
        {view === "board" ? (
          <>
            <div id="dashboard-board-filters" className="max-h-[45%] space-y-2 overflow-auto border-b border-zinc-800 px-3 py-2 @2xl:px-5">
              {controls}
              {quickLaunch}
              {loadState}
            </div>
            {filtered && !visible.cards.length ? (
              <p id="dashboard-board-clear" className="px-4 py-2 text-xs text-zinc-400">
                No matching chats. <TextButton id="dashboard-board-reset" onClick={showAll}>Clear filters</TextButton>
              </p>
            ) : null}
            <DashboardBoard
              id="dashboard-board"
              loading={data.loading}
              group={boardGroup}
              sort={boardSort}
              compact={compact}
              collapsedColumns={collapsedColumns}
              cards={visible.cards}
              projects={visible.projects}
              reviews={data.reviews}
              turns={data.turns}
              onOpenChat={(card) => data.openChatAt(card.projectId, card.agent, card.session)}
              onOpenReviewChat={(chat) => { if (chat.agent && chat.session) data.openChatAt(chat.projectId, chat.agent, chat.session); }}
              onReview={review}
              onStop={stop}
            />
          </>
        ) : (
          <div id="dashboard-page" data-dashboard-page="" className="mx-auto max-w-[1320px] space-y-4 px-3 py-4 pb-8 @2xl:px-5 @5xl:px-7 @5xl:py-5">
            {controls}
            {quickLaunch}
            {view === "insights" ? (
              <DashboardInsights id="dashboard-insights" data={data} projectId={projectId} settings={settings} />
            ) : view === "runs" ? (
              <DashboardRunsTab id="dashboard-runs" data={data} projectId={projectId} query={query} onShowAgent={showAgent} />
            ) : (
              <>
                {briefOpen ? (
                  <DashboardBrief
                    id="dashboard-brief"
                    visible={visible}
                    onJump={jump}
                    onClose={() => {
                      setBriefOpen(false);
                      document.getElementById("dashboard-brief-toggle")?.focus();
                    }}
                  />
                ) : null}
                {loadState}
                <DashboardOverview
                  id="dashboard-overview"
                  data={data}
                  visible={visible}
                  questions={questions}
                  projectId={projectId}
                  provider={provider}
                  filter={filter}
                  filtered={filtered}
                  compact={compact}
                  activeRuns={activeRuns}
                  showOverviewLimits={showOverviewLimits}
                  onAddProject={onAddProject}
                  onShowAll={showAll}
                  onQuickChatForProject={openQuickChatForProject}
                />
              </>
            )}
          </div>
        )}
      </div>
      {settingsMenu ? (
        <ProjectsTreeSettings
          triggerId={"dashboard-toolbar-view-" + view}
          anchor={settingsMenu}
          view={tree}
          singleOpen={singleOpen}
          onClose={closeSettings}
          onView={patchView}
          onSingleOpen={() => void useSettings.getState().saveSingleProjectOpen(!singleOpen).catch(notice)}
        />
      ) : null}
      {menu ? (
        <ContextMenu id="dashboard-menu" label="Dashboard" x={menu.x} y={menu.y} onClose={closeMenu}>
          <ContextMenuItem
            id="dashboard-menu-new-project"
            icon={<Plus id="dashboard-menu-new-icon" />}
            label="New project"
            onClick={() => { closeMenu(); useNewProjectDialog.getState().openDialog(); }}
          />
          <ContextMenuItem
            id="dashboard-menu-add"
            icon={<FolderPlus id="dashboard-menu-add-icon" />}
            label="Add project"
            onClick={() => { closeMenu(); onAddProject(); }}
          />
          <ContextMenuItem
            id="dashboard-menu-group"
            icon={<Group id="dashboard-menu-group-icon" />}
            label="New group"
            onClick={() => { closeMenu(); void addGroup(showAgent); }}
          />
          <ContextMenuItem
            id="dashboard-settings"
            icon={<SlidersHorizontal id="dashboard-settings-icon" />}
            label="Project tree settings"
            onClick={() => { closeMenu(); setSettingsMenu(menu); }}
          />
        </ContextMenu>
      ) : null}
    </div>
  );
}
