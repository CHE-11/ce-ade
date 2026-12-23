import { Check, ChevronDown, Loader2, MessageSquarePlus, Pencil, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { sessionKey, useSessionSlice, useAgents } from "../../../lib/stores/agents";
import { sameProject } from "../../../lib/paths";
import { domId } from "../../../lib/tree";
import { sessionSummary } from "../../../lib/agent/session-summary";
import { useShallow } from "zustand/react/shallow";
import { chatLabel } from "../../../lib/agent-summary";
import { useEditor } from "../../../lib/stores/editor";
import { openNewAgentChat } from "../../../lib/reuse-editor-tab";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { AgentWorkspaceStrip, type WorkspaceDrawerTab } from "../../Agent/AgentWorkspaceStrip";
import { useChatRename } from "../../Agent/useChatRename";
import { DashboardPanelView } from "./DashboardPanelView";

export function SidekickPanel({ project, scope }: { project: string | null; scope: string }) {
  const { agent, name } = useAgents(state => state.active);
  const current = useAgents(state => state.project);
  if (!project || !current || !sameProject(project, current)) {
    return <p id={scope + "-empty"} className="p-3 text-xs text-zinc-400">Open a project to manage chats and workspace checks.</p>;
  }
  return <SidekickSession key={JSON.stringify([project, agent, name])} project={project} scope={scope} agent={agent} sessionName={name} />;
}

function SidekickSession({ project, scope, agent, sessionName }: { project: string; scope: string; agent: string; sessionName: string }) {
  const sid = (id: string) => scope + "-" + id;
  const { input, startRename, recordId, listed } = useChatRename(project, agent, sessionName, scope);
  const sessions = useAgents(state => state.sessions);
  const header = useSessionSlice(sessionKey(agent, sessionName), useShallow(session => ({
    running: Boolean(session?.running), syncedTitle: session?.synced?.title,
  })));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const sessionMenuOpen = !!menu;
  const sessionMenuStamp = useAgents(state =>
    sessionMenuOpen ? sessionSummary(state.states).menu.get(agent) ?? "" : null,
  );
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<WorkspaceDrawerTab>("checks");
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
    <section id={scope} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <h2 id={sid("title")} className="px-3 py-2 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Sidekick</h2>
      <div id={sid("session")} className="flex items-center gap-1 px-2 pb-2">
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
            className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded px-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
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
      <DashboardPanelView id={sid("dashboard")} project={project} agent={agent} name={sessionName} workspace={<AgentWorkspaceStrip
        scope={scope}
        project={project}
        agent={agent}
        sessionName={sessionName}
        open={drawerOpen}
        tab={drawerTab}
        onToggleOpen={(nextTab) => {
          if (nextTab) {
            setDrawerTab(nextTab);
            setDrawerOpen(true);
          } else {
            setDrawerOpen((v) => !v);
          }
        }}
        onTabChange={setDrawerTab}
      />}/>
      {menu ? (
        <ContextMenu id={sid("session-picker-menu")} label="Sessions" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-64">
          {sessionNames.map((name) => {
            const title = titleOf(name);
            return (
              <ContextMenuItem
                id={domId(sid("session-picker-item"), name)}
                key={name}
                icon={name === sessionName ? <Check /> : runningNames.has(name) ? <Loader2 className="animate-spin" /> : <MessageSquarePlus className="opacity-40" />}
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
    </section>
  );
}
