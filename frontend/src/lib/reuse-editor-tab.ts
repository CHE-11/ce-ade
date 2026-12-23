import { AGENT_FLUSH_DRAFT_EVENT, requestAgentFocus } from "./agent-context";
import { chatProjects, scopeKey } from "./chat-projects";
import { sameProject } from "./paths";
import { composerDraftKey, sessionKey, useAgents } from "./stores/agents";
import { useEditor } from "./stores/editor";
import { readState } from "./workspace-state";

type Request = { kind: "agent"; agent: string } | { kind: "terminal"; shell?: string } | { kind: "browser" };

/** All user-initiated New Chat actions must check for an existing tab before provisioning a session. */
export function openNewAgentChat(agent: string, groupId = useEditor.getState().activeGroup, simple = false) {
  const editor = useEditor.getState();
  const agents = useAgents.getState();
  if (!editor.project || !agents.project || !sameProject(editor.project, agents.project)) return;
  window.dispatchEvent(new Event(AGENT_FLUSH_DRAFT_EVENT));
  let id = reuseEditorTab(groupId, { kind: "agent", agent });
  if (!id) {
    const name = simple ? agents.createSession(agent, undefined, false, true) : agents.createSession(agent);
    if (!name) return;
    id = editor.openAgent(agent, name, { group: groupId });
  }
  requestAgentFocus();
  return id;
}

export function reuseEditorTab(groupId: string, request: Request) {
  const editor = useEditor.getState();
  const group = editor.groups.find(item => item.id === groupId);
  const project = editor.project;
  if (!group || !project) return;
  for (const id of group.tabs) {
    const tab = editor.tabs[id];
    if (!tab || tab.pinned || tab.kind !== request.kind) continue;
    if (tab.kind === "agent" && request.kind === "agent") {
      const agents = useAgents.getState();
      if (!agents.project || !sameProject(agents.project, project) || tab.agent !== request.agent) continue;
      const key = sessionKey(tab.agent, tab.session);
      const session = agents.states[key];
      const attachments = agents.attachments[key];
      if (chatProjects(scopeKey(project, tab.agent, tab.session)).length || !session?.historyLoaded || session.items.length || session.running || session.queue.length ||
          session.error || session.plan || session.rewind || attachments?.context.length || attachments?.media.length ||
          agents.composerDraft?.key === key || readState(composerDraftKey(project, tab.agent, tab.session), "")) continue;
      agents.select(tab.agent, tab.session);
    } else if (tab.kind === "terminal" && request.kind === "terminal") {
      if (tab.cwd !== project || tab.program !== (request.shell ?? "") || tab.used || tab.hasCommand || tab.exited) continue;
    } else if (tab.kind === "browser") {
      const input = document.getElementById(`browser-url-${tab.key}`) as HTMLInputElement | null;
      if (tab.url || input?.value) continue;
    } else continue;

    if (group.tabs.at(-1) !== id) editor.moveTab(id, groupId);
    editor.activate(id, groupId);
    if (tab.kind === "browser" || tab.kind === "terminal") {
      requestAnimationFrame(() => {
        if (useEditor.getState().groups.find(item => item.id === groupId)?.active !== id) return;
        if (tab.kind === "browser") document.getElementById(`browser-url-${tab.key}`)?.focus();
        else document.getElementById(`terminal-tab-host-${tab.key}`)?.querySelector("textarea")?.focus();
      });
    }
    return id;
  }
}
