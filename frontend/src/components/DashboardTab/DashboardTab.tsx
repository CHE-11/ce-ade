import { FolderPlus, Group, Loader2, MoreHorizontal, Plus, SlidersHorizontal } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { usePrompts } from "../../lib/editor-actions";
import { useAgents } from "../../lib/stores/agents";
import { useLayout } from "../../lib/stores/layout";
import { useProjects } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { useNewProjectDialog } from "../Dialogs/NewProjectDialog";
import { ProjectsPanel } from "../Panels/ProjectsPanel/ProjectsPanel";
import { ProjectsTreeSettings } from "../Panels/ProjectsPanel/ProjectsTreeSettings";
import { writeProjectsTreeView as patchView } from "../Panels/ProjectsPanel/projects-tree-view";
import { useProjectDrop } from "../Panels/ProjectsPanel/useProjectDrop";
import { useProjectsTreeView } from "../Panels/ProjectsPanel/useProjectsTreeView";
import { RecentFiles } from "../RecentFiles";
import type { BriefRow } from "./brief";
import { clearFilters, filterDashboard } from "./dashboard-filter";
import { closeBrief, scrollTops, toggleCard, useDashboardState } from "./dashboard-state";
import { writeDashboardView } from "./dashboard-view";
import { DashboardBoard } from "./DashboardBoard";
import { DashboardBrief } from "./DashboardBrief";
import { DashboardComposer } from "./DashboardComposer";
import { DashboardFilters } from "./DashboardFilters";
import { DashboardInsights } from "./DashboardInsights";
import { DashboardOverview } from "./DashboardOverview";
import { IconButton, TextButton } from "./DashboardParts";
import { DashboardToolbar } from "./DashboardToolbar";
import { focusCard } from "./focus-row";
import { focusReview } from "./ReviewQueue";
import { useDashboard } from "./useDashboard";
import { useDashboardView } from "./useDashboardView";

const notice = (caught: unknown) => usePrompts.getState().setNotice(messageOf(caught));

const addGroup = async () => {
  try {
    await useProjects.getState().createGroup();
    // Groups only show in the Projects panel, where they are named and filled.
    useLayout.getState().showTool("projects");
  } catch (caught) {
    notice(caught);
  }
};

/** A cross-project inbox. The queue stays independent of the sidebar's filters and of chat list refreshes. */
export function DashboardTab({ onAddProject }: { onAddProject: () => void }) {
  const tree = useProjectsTreeView();
  const settings = useDashboardView();
  const { view, boardGroup } = settings;
  const data = useDashboard();
  const query = useDashboardState((state) => state.query);
  const filter = useDashboardState((state) => state.filter);
  const selection = useDashboardState((state) => state.projectId);
  const projectId = data.places.some((place) => place.id === selection) ? selection : null;
  const filters = { query, projectId, filter };
  const filtered = Boolean(query.trim() || projectId || filter !== "all");
  const visible = filterDashboard(data, filters);
  const singleOpen = useSettings((state) => state.singleProjectOpen);
  const projectsPanelShowing = useLayout((state) => !state.zen && ((state.left.open && state.left.active === "projects") || (state.right.open && state.right.active === "projects") ||
    (state.bottomOpen && !state.bottomCollapsed && state.bottomTab === "projects")));
  const [settingsMenu, setSettingsMenu] = useState<{ y: number; right: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; right?: number } | null>(null);
  const [compose, setCompose] = useState(false);
  const [briefOpen, setBriefOpen] = useState(() => useDashboardState.getState().brief.status !== "idle");
  const [target, setTarget] = useState<BriefRow["target"] | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const { dragOver, dropHandlers } = useProjectDrop(rootRef);
  const closeSettings = useCallback(() => setSettingsMenu(null), []);
  const closeMenu = useCallback(() => {
    setMenu(null);
    document.getElementById("dashboard-more")?.focus({ preventScroll: true });
  }, []);
  const closeComposer = () => {
    setCompose(false);
    document.getElementById("dashboard-new-chat")?.focus({ preventScroll: true });
  };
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

  // Restore the view on return, but start new searches at the top.
  const lastFilter = useRef(filters);
  useLayoutEffect(() => {
    const before = lastFilter.current;
    const changed = before.projectId !== projectId || before.query !== query || before.filter !== filter;
    lastFilter.current = { projectId, query, filter };
    if (changed) scrollTops.clear();
    if (pageRef.current) pageRef.current.scrollTop = scrollTops.get(view) ?? 0;
  }, [view, projectId, filter, query]);
  useLayoutEffect(() => {
    if (!target || view !== "dashboard") return;
    if ("review" in target) {
      if (!focusReview(target.review)) document.getElementById("dashboard-reviews-title")?.focus();
    } else focusCard(target.card);
    setTarget(null);
  }, [target, view]);

  const controls = <DashboardFilters filters={filters} data={data} view={view} briefOpen={briefOpen}
    onBrief={() => {
      if (briefOpen) closeBrief();
      setBriefOpen(!briefOpen);
    }} />;
  const loadState = data.error ? (
    <div id="dashboard-load-error" role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-300 [overflow-wrap:anywhere]">
      {data.error}
      <TextButton id="dashboard-retry" disabled={data.loading} onClick={() => data.projects.forEach((p) => data.reload(p.id))}>Retry</TextButton>
    </div>
  ) : null;
  return (
    <div
      id="dashboard-tab"
      data-text-find=""
      ref={rootRef}
      {...dropHandlers}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== "/" || event.altKey || event.ctrlKey || event.metaKey || view === "insights" || compose || menu || settingsMenu) return;
        const source = event.target as HTMLElement;
        if (!event.currentTarget.contains(source) || source.closest("input,textarea,select,[contenteditable=true],[role=combobox]")) return;
        event.preventDefault();
        document.getElementById("dashboard-search")?.focus();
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
        onReview={() => review()}
        actions={
          <>
            {data.loading ? <Loader2 id="dashboard-refreshing" size={13} aria-label="Refreshing chats" className="shrink-0 text-zinc-400 motion-safe:animate-spin" /> : null}
            <Button id="dashboard-new-chat" size="sm" variant="secondary"
              aria-label={data.projects.length ? "New chat" : "Add project"}
              title={data.projects.length ? "Start a chat in any project" : "Add project"}
              onClick={() => data.projects.length ? setCompose(true) : onAddProject()}>
              <Plus id="dashboard-new-chat-icon" size={14} />
              <span id="dashboard-new-chat-label" className="hidden @lg:inline">{data.projects.length ? "New chat" : "Add project"}</span>
            </Button>
            <IconButton id="dashboard-more" icon={MoreHorizontal} label="Project actions" aria-haspopup="menu" aria-expanded={Boolean(menu)}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ x: rect.right, y: rect.bottom + 4, right: rect.right });
              }} />
          </>
        }
      />
      <RecentFiles />
      <div id="dashboard-view" role="tabpanel" aria-labelledby={"dashboard-toolbar-view-" + view}
        ref={pageRef} onScroll={(event) => scrollTops.set(view, event.currentTarget.scrollTop)}
        className={cn("min-h-0 min-w-0 flex-1", view === "board" ? "flex flex-col overflow-hidden" : "overflow-auto")}>
        {view === "board" ? (
          <>
            <div id="dashboard-board-filters" className="max-h-[45%] space-y-2 overflow-auto border-b border-zinc-800 px-3 py-2 @2xl:px-5">{controls}{loadState}</div>
            {filtered && !visible.cards.length ? (
              <p id="dashboard-board-clear" className="px-4 py-2 text-xs text-zinc-400">No matching chats. <TextButton id="dashboard-board-reset" onClick={showAll}>Clear filters</TextButton></p>
            ) : null}
            <DashboardBoard id="dashboard-board" loading={data.loading} group={boardGroup} cards={visible.cards} projects={visible.projects}
              onOpenChat={(card) => data.openChatAt(card.projectId, card.agent, card.session)} onReview={review} onStop={stop} />
          </>
        ) : (
          <div id="dashboard-page" data-dashboard-page="" className="mx-auto max-w-[1320px] space-y-4 px-3 py-4 pb-8 @2xl:px-5 @5xl:px-7 @5xl:py-5">
            {controls}
            {view === "insights" ? (
              <DashboardInsights id="dashboard-insights" data={data} projectId={projectId} settings={settings} />
            ) : (
              <>
                {briefOpen ? <DashboardBrief id="dashboard-brief" visible={visible} onJump={jump} onClose={() => {
                  setBriefOpen(false);
                  document.getElementById("dashboard-brief-toggle")?.focus();
                }} /> : null}
                {loadState}
                <DashboardOverview id="dashboard-overview" data={data} visible={visible} projectId={projectId}
                  filtered={filtered} onAddProject={onAddProject} onShowAll={showAll} />
              </>
            )}
          </div>
        )}
      </div>
      {projectsPanelShowing ? null : <ProjectsPanel focusOnly onAddProject={onAddProject} />}
      {compose ? <DashboardComposer data={data} projectId={projectId} onClose={closeComposer} onSent={() => {
        closeComposer();
        showAll();
        if (view !== "dashboard") writeDashboardView({ view: "dashboard" });
        if (pageRef.current) pageRef.current.scrollTop = 0;
      }} /> : null}
      {settingsMenu ? (
        <ProjectsTreeSettings
          triggerId="dashboard-more"
          anchor={settingsMenu}
          view={tree}
          singleOpen={singleOpen}
          onClose={closeSettings}
          onView={patchView}
          onSingleOpen={() => void useSettings.getState().saveSingleProjectOpen(!singleOpen).catch(notice)}
        />
      ) : null}
      {menu ? (
        <ContextMenu id="dashboard-menu" label="Dashboard" x={menu.x} y={menu.y} anchorRight={menu.right} alignRight={menu.right !== undefined} onClose={closeMenu}>
          <ContextMenuItem id="dashboard-menu-new-project" icon={<Plus id="dashboard-menu-new-icon" />} label="New project"
            onClick={() => { closeMenu(); useNewProjectDialog.getState().openDialog(); }} />
          <ContextMenuItem id="dashboard-menu-add" icon={<FolderPlus id="dashboard-menu-add-icon" />} label="Add project"
            onClick={() => { closeMenu(); onAddProject(); }} />
          <ContextMenuItem id="dashboard-menu-group" icon={<Group id="dashboard-menu-group-icon" />} label="New group"
            onClick={() => { closeMenu(); void addGroup(); }} />
          <ContextMenuItem id="dashboard-settings" icon={<SlidersHorizontal id="dashboard-settings-icon" />} label="Project tree settings"
            onClick={() => { closeMenu(); setSettingsMenu({ y: menu.y, right: menu.x }); }} />
        </ContextMenu>
      ) : null}
    </div>
  );
}
