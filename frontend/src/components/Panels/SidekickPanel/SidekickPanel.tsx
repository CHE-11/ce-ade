import { Activity, useMemo, useState, useLayoutEffect, type ReactNode } from "react";
import { useLayout } from "../../../lib/stores/layout";
import { useChatStats } from "../../../lib/stores/chat-stats";
import type { SidekickView } from "../../../lib/sidekick-navigation";
import { RunningCount, SidekickViewToolbar } from "./SidekickViewToolbar";
import { ChatStatsPanelView } from "./ChatStatsPanelView";
import { CommandsPanelView } from "./CommandsPanelView";
import { Check, ChevronDown, Loader2, MessageSquarePlus, Pencil, Trash2 } from "lucide-react";

import { sessionKey, useSessionSlice, useAgents } from "../../../lib/stores/agents";
import { sameProject } from "../../../lib/paths";
import { domId } from "../../../lib/tree";
import { sessionSummary } from "../../../lib/agent/session-summary";
import { useShallow } from "zustand/react/shallow";
import { chatLabel } from "../../../lib/agent-summary";
import { useEditor } from "../../../lib/stores/editor";
import { openNewAgentChat } from "../../../lib/reuse-editor-tab";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { useChatRename } from "../../Agent/useChatRename";
import { DashboardPanelView } from "./DashboardPanelView";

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

function Shell({ project, scope, view: requested = "Overview", tabId }: Props) {
  const worktrees = useWorktreeProject(project);
  const view = requested === "Worktrees" && !worktrees ? "Overview" : requested;
  const { agent, name } = useAgents(state => state.active);
  const current = useAgents(state => state.project);
  const stats = useChatStats(state => state.project);
  const ready = project && current && sameProject(project, current);
  const [all, setAll] = useState(false);
  const go = (next: SidekickView) => {
    if (tabId) useEditor.getState().selectSidekick(tabId, next);
    else useLayout.getState().update({ sidekickView: next });
  };
  const dashboard = view !== "Commands" && view !== "Chat Stats";
  const owner = JSON.stringify([project, agent, name]);
  return <section id={tabId ? scope + "-panel" : scope} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-xs text-zinc-300 [&_button]:focus-visible:outline-1 [&_button]:focus-visible:outline-sky-500">
    <div id={scope+"-heading"} className="flex shrink-0 items-center gap-2 px-3 pt-2 pr-10 pb-1">
      <h2 id={scope+"-title"} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Sidekick</h2>
      {view === "Commands" && <RunningCount id={scope+"-views-running"}/>}
    </div>
    <SidekickViewToolbar worktrees={worktrees} id={scope+"-views"} view={view} go={go}/>
    <Retained active={view === "Commands"}><CommandsPanelView visible instance={scope}/></Retained>
    {ready && project ? <>
      {view !== "Commands" && <SidekickSession key={owner} project={project} scope={scope} agent={agent} sessionName={name}/>}
      {dashboard && <div id={scope+"-scope"} className="mx-3 mb-2 flex shrink-0 rounded-md bg-zinc-900 p-0.5">
        {["Chat","Project"].map((label,i) => <button id={scope+"-"+label} key={label} aria-pressed={all===!!i}
          className="h-7 flex-1 rounded text-zinc-400 hover:text-zinc-100 aria-pressed:bg-zinc-800 aria-pressed:font-medium aria-pressed:text-zinc-100"
          onClick={() => setAll(!!i)}>{label}</button>)}
      </div>}
      {stats && sameProject(stats,project) ? <Retained active={view === "Chat Stats"}>
        <ChatStatsPanelView key={owner} project={project} visible instance={scope}/>
      </Retained> : view === "Chat Stats" && <p id={scope+"-loading"} className="p-3">Loading chat stats...</p>}
      {(["Overview","Plan","Agents","Changes","Worktrees","Activity"] as const).map(item =>
        <Retained key={item} active={view === item}>
          <DashboardPanelView worktrees={worktrees} key={all ? project : owner} project={project} agent={agent} name={name}
            view={item} all={all} go={go} id={scope+"-dashboard-"+item}/>
        </Retained>)}
    </> : view !== "Commands" && <p id={scope+"-empty"} className="p-3 text-zinc-400">Open a project to manage chats.</p>}
  </section>;
}

function SidekickSession({ project, scope, agent, sessionName }: { project: string; scope: string; agent: string; sessionName: string }) {
  const sid = (id: string) => scope + "-" + id;
  const { input, startRename, recordId, listed } = useChatRename(project, agent, sessionName, scope);
  const sessions = useAgents(state => state.sessions);
  const header = useSessionSlice(sessionKey(agent, sessionName), useShallow(session => ({
    running: Boolean(session?.running), syncedTitle: session?.synced?.title,
  })));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => { setMenu(null); }, []);
  const sessionMenuOpen = !!menu;
  const sessionMenuStamp = useAgents(state =>
    sessionMenuOpen ? sessionSummary(state.states).menu.get(agent) ?? "" : null,
  );
  const sessionNames = useMemo(() => !sessionMenuOpen ? [] : [
    ...new Set([
      "main",
      ...sessions.map(item => item.name),
      ...Object.values(useAgents.getState().states).filter((item) => item.agent === agent).map((item) => item.name),
    ]),
  ], [agent, sessions, sessionMenuOpen, sessionMenuStamp]);
  const runningNames = useMemo(
    () => !sessionMenuOpen ? new Set<string>() : new Set(Object.values(useAgents.getState().states).filter((item) => item.agent === agent && item.running).map((item) => item.name)),
    [agent, sessionMenuOpen, sessionMenuStamp],
  );
  const titleOf = (name: string) => {
    const session = sessions.find((item) => item.name === name);
    return session ? chatLabel(session) : undefined;
  };
  const title = header.syncedTitle || (listed ? chatLabel(listed) : sessionName.startsWith("synced-") ? "Synced chat" : chatLabel({name:sessionName}));
  const pick = (name: string) => {
    setMenu(null);
    useEditor.getState().openAgent(agent, name);
    useAgents.getState().select(agent, name);
  };
  return (
    <>
      <div id={sid("session")} className="flex shrink-0 items-center gap-1 px-3 pb-2">
        {input ?? (
          <button
            id={sid("session-picker")}
            type="button"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            title={title}
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            className="-ml-1.5 flex h-7 min-w-0 flex-1 items-center gap-1 rounded px-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <span id={sid("session-picker-label")} className="flex-1 truncate text-left">
              {title}
            </span>
            <ChevronDown id={sid("session-picker-chevron")} size={12} className="shrink-0 text-zinc-500" />
          </button>
        )}
        <button id={sid("rename")} type="button" title={recordId ? "Rename chat" : "This chat is not saved yet"} aria-label="Rename chat"
          disabled={!recordId || !!input} onClick={startRename} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40">
          <Pencil id={sid("rename-icon")} size={14} />
        </button>
      </div>

      {menu ? (
        <ContextMenu id={sid("session-picker-menu")} label="Sessions" x={menu.x} y={menu.y} onClose={() => { setMenu(null); document.getElementById(sid("session-picker"))?.focus(); }} className="w-64">
          {sessionNames.map((name) => {
            const title = titleOf(name);
            return (
              <ContextMenuItem
                id={domId(sid("session-picker-item"), name)}
                key={name}
                icon={name === sessionName ? <Check /> : runningNames.has(name) ? <Loader2 className="motion-safe:animate-spin" /> : <MessageSquarePlus className="opacity-40" />}
                label={title && title !== name ? title : name}
                onClick={() => pick(name)}
              />
            );
          })}
          <ContextMenuSeparator id={sid("session-picker-separator")} />
          <ContextMenuItem id={sid("session-picker-new")} icon={<MessageSquarePlus />} label="New chat" onClick={() => { setMenu(null); openNewAgentChat(agent); }} />
          <ContextMenuItem
            id={sid("session-picker-close")}
            icon={<Trash2 />}
            label={`Close "${sessionName}"`}
            danger
            disabled={!sessions.some((item) => item.name === sessionName) || header.running}
            onClick={() => {
              setMenu(null);
              void useAgents.getState().closeSession(agent, sessionName).then(() => {
                const ids = Object.values(useEditor.getState().tabs)
                  .filter((tab) => tab.kind === "agent" && tab.agent === agent && tab.session === sessionName)
                  .map((tab) => tab.id);
                if (ids.length > 0) useEditor.getState().closeTabs(ids);
              });
            }}
          />
        </ContextMenu>
      ) : null}
    </>
  );
}
