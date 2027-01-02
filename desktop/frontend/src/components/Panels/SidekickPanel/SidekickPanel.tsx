import { Activity, Fragment, useState, useLayoutEffect, type ReactNode } from "react";
import { useLayout } from "../../../lib/stores/layout";
import { useChatStats } from "../../../lib/stores/chat-stats";
import { DEFAULT_SIDEKICK_VIEW, type SidekickView } from "../../../lib/sidekick-navigation";
import { RunningCount, SidekickViewToolbar } from "./SidekickViewToolbar";
import { ChatStatsPanelView } from "./ChatStatsPanelView";
import { CommandsPanelView, isChatCommand } from "./CommandsPanelView";
import { useCommands } from "../../../lib/stores/commands";
import { useAgents } from "../../../lib/stores/agents";
import { sameProject } from "../../../lib/paths";
import { activeTabOf, useEditor } from "../../../lib/stores/editor";
import { DashboardPanelView } from "./DashboardPanelView";
import { ProjectPlans } from "./PlanPanelView";

import { useWorktreeProject } from "../../../lib/use-worktree-project";

type Props = { project: string | null; scope: string; visible: boolean; view?: SidekickView; tabId?: string };

// Only mount visited views. React disconnects effects and external subscriptions while hidden.
function Retained({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useLayoutEffect(() => { if (active) setVisited(true); }, [active]);
  return active || visited ? <Activity mode={active ? "visible" : "hidden"}>{children}</Activity> : null;
}

export function SidekickPanel(props: Props) {
  return <Retained active={props.visible}><Shell {...props}/></Retained>;
}

function Shell({ project, scope, view: requested = DEFAULT_SIDEKICK_VIEW, tabId }: Props) {
  const current = useAgents(state => state.project);
  const tab = useEditor(state => {
    if (!project || !state.project || !sameProject(project, state.project)) return null;
    const active = activeTabOf(state);
    return active?.kind === "agent" ? active : null;
  });
  const chat = tab && project && current && sameProject(project, current)
    ? { project, agent: tab.agent, session: tab.session }
    : null;
  const running = useCommands(state => chat
    ? Object.values(state.running).filter(command => isChatCommand(command, chat)).length
    : 0);
  const worktrees = useWorktreeProject(chat?.project ?? null);
  const view = requested === "Worktrees" && !worktrees ? DEFAULT_SIDEKICK_VIEW : requested;
  const stats = useChatStats(state => state.project);
  const go = (next: SidekickView) => {
    if (tabId) useEditor.getState().selectSidekick(tabId, next);
    else useLayout.getState().update({ sidekickView: next });
  };
  return <section id={tabId ? scope + "-panel" : scope} data-sidekick-panel="" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-xs text-zinc-300 [&_button]:focus-visible:outline-1 [&_button]:focus-visible:outline-sky-500">
    <div id={scope+"-heading"} className="flex shrink-0 items-center gap-2 px-3 pt-2 pr-10 pb-1">
      <h2 id={scope+"-title"} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Sidekick</h2>
      {view === "Commands" && <RunningCount id={scope+"-views-running"} count={running}/>}
    </div>
    <SidekickViewToolbar worktrees={worktrees} id={scope+"-views"} view={view} go={go} running={running}/>
    {chat ? <Fragment key={JSON.stringify([chat.project, chat.agent, chat.session])}>
      <Retained active={view === "Commands"}>
        <CommandsPanelView chat={chat} visible instance={scope}/>
      </Retained>
      {stats && sameProject(stats, chat.project) ? <Retained active={view === "Chat Stats"}>
        <ChatStatsPanelView agent={chat.agent} name={chat.session} visible instance={scope}/>
      </Retained> : view === "Chat Stats" && <p id={scope+"-loading"} className="p-3">Loading chat stats...</p>}
      {(["Plan","Agents","Changes","Worktrees","Activity"] as const).map(item =>
        <Retained key={item} active={view === item}>
          <DashboardPanelView project={chat.project} agent={chat.agent} name={chat.session}
            view={item} id={scope+"-dashboard-"+item}/>
        </Retained>)}
    </Fragment> : project && view === "Plan" ? (
      <div id={scope+"-dashboard-Plan-body"} className="min-h-0 overflow-auto px-3 pb-3">
        <ProjectPlans key={project} id={scope+"-dashboard-Plan-files"} project={project}/>
        <p id={scope+"-empty"} className="py-3 text-zinc-400">Select a chat to see its checklist.</p>
      </div>
    ) : <p id={scope+"-empty"} className="m-auto px-4 py-6 text-center text-zinc-400">Select a Chat to Use the Sidekick</p>}
  </section>;
}
