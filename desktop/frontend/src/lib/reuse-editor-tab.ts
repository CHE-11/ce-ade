import type { AgentPreset } from "../../../types/git";
import { AGENT_DRAFT_PRESENCE_EVENT, AGENT_FLUSH_DRAFT_EVENT, AGENT_MOVE_DRAFT_EVENT, requestAgentFocus } from "./agent-context";
import { isSimpleMode } from "./agent-modes";
import { BUILTIN_AGENTS, modelIgnore, selectableAgents } from "./agent-models";
import { useSettings } from "./stores/settings";
import { hasConversation } from "./agent-continue";
import { chatLabel, NEW_AGENT_CONVERSATION } from "./agent-summary";
import { chatProjects, scopeKey } from "./chat-projects";
import { continueChatOnProvider } from "./continue-agent-chat";
import { sameProject } from "./paths";
import { composerDraftKey, sessionKey, useAgents } from "./stores/agents";
import { agentTabFor, useEditor } from "./stores/editor";
import { readState, writeState } from "./workspace-state";

type Request = { kind: "agent"; agent: string } | { kind: "terminal"; shell?: string } | { kind: "browser" };

/** All user-initiated New Chat actions must check for an existing tab before provisioning a session. */
export function openNewAgentChat(agent: string, groupId = useEditor.getState().activeGroup, simple = false) {
  const editor = useEditor.getState();
  const agents = useAgents.getState();
  if (!editor.project || !agents.project || !sameProject(editor.project, agents.project)) return;
  const settings = useSettings.getState().agents;
  if (modelIgnore(settings.modelIgnore, agent)("")) {
    // New Chat can inherit an old tab's harness even after it has been excluded.
    const builtins = agents.runtime?.builtinAgents.length ? agents.runtime.builtinAgents : BUILTIN_AGENTS;
    const available = selectableAgents([...builtins, ...settings.customAgents.map(item => item.name)],
      settings.enabledAgents, settings.agentOrder, settings.modelIgnore);
    if (!available.length) {
      agents.showNotice("No harnesses available. Check Model Ignore in AI Agent settings.");
      return;
    }
    agent = available.includes(settings.defaultAgent) ? settings.defaultAgent : available[0];
  }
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

function emptyChat(project: string, agent: string, name: string) {
  if (/^(orchestrator|assignment)-[0-9a-f-]{36}$/.test(name)) return false;
  const session = useAgents.getState().states[sessionKey(agent, name)];
  return session?.historyLoaded && !session.items.length && !session.running && !session.queue.length &&
    !session.error && !session.plan && !session.rewind && !chatProjects(scopeKey(project, agent, name)).length;
}

export function applyAgentPreset(project: string, source: { agent: string; session: string }, preset: AgentPreset,
  groupId = useEditor.getState().activeGroup) {
  const agents = useAgents.getState();
  if (!agents.project || !sameProject(project, agents.project)) return;
  const mode = preset.mode ?? agents.states[sessionKey(source.agent, source.session)]?.workMode;
  let target = source;
  if (source.agent !== preset.provider) {
    const id = switchAgentProvider(project, source, preset.provider, groupId, mode ? isSimpleMode(mode) : false);
    const tab = id && useEditor.getState().tabs[id];
    if (!tab || tab.kind !== "agent" || tab.agent !== preset.provider) return;
    target = { agent: tab.agent, session: tab.session };
  } else {
    requestAgentFocus();
  }
  const chat = useAgents.getState().states[sessionKey(target.agent, target.session)];
  if (mode && mode !== chat?.workMode) agents.setWorkMode(mode, target);
  if (chat?.model === preset.model) agents.setThinking(preset.thinking, target);
  else void agents.setModel(preset.model, target, preset.thinking);
}

export function switchAgentProvider(project: string, source: { agent: string; session: string }, nextAgent: string,
  groupId = useEditor.getState().activeGroup, simple = false) {
  const agents = useAgents.getState();
  const { agent, session } = source;
  if (/^(orchestrator|assignment)-[0-9a-f-]{36}$/.test(session)) return;
  if (agent === nextAgent || !agents.project || !sameProject(project, agents.project)) return;
  const from = sessionKey(agent, session);
  const tab = agentTabFor(useEditor.getState().tabs, agent, session);
  const saved = agents.active.agent === agent && agents.sessions.find(item => item.name === session);
  const closeSource = tab && !tab.pinned && emptyChat(project, agent, session) &&
    chatLabel(saved || { name: session }) === NEW_AGENT_CONVERSATION;
  if (hasConversation(agents.states[from])) {
    window.dispatchEvent(new Event(AGENT_FLUSH_DRAFT_EVENT));
    const continued = continueChatOnProvider(project, source, nextAgent, { groupId, workMode: simple ? "simple" : undefined });
    if (!continued) return;
    const destination = agentTabFor(useEditor.getState().tabs, continued.agent, continued.session);
    if (!destination) return;
    const to = sessionKey(continued.agent, continued.session);
    const oldKey = composerDraftKey(project, agent, session);
    const newKey = composerDraftKey(project, continued.agent, continued.session);
    const text = readState<string>(oldKey, "");
    if (text) {
      writeState(newKey, text);
      writeState(oldKey, "");
      agents.clearRewind(from);
    }
    if (text || agents.attachments[from]) {
      window.dispatchEvent(new CustomEvent(AGENT_MOVE_DRAFT_EVENT, { detail: [oldKey, newKey] }));
      window.dispatchEvent(new Event(AGENT_DRAFT_PRESENCE_EVENT));
    }
    useAgents.setState(state => {
      if (!state.attachments[from]) return state;
      const attachments = { ...state.attachments, [to]: state.attachments[from] };
      delete attachments[from];
      return { attachments };
    });
    requestAgentFocus();
    return destination.id;
  }

  // Opening flushes pending input and only reuses a destination with no draft.
  const id = openNewAgentChat(nextAgent, groupId, simple);
  const destination = id && useEditor.getState().tabs[id];
  if (!destination || destination.kind !== "agent" || destination.agent !== nextAgent) return;
  if (simple) agents.setWorkMode("simple", { agent: nextAgent, session: destination.session });
  const to = sessionKey(nextAgent, destination.session);
  if (agents.states[from]?.plan) agents.inheritPlan(from, to);
  const oldKey = composerDraftKey(project, agent, session);
  const newKey = composerDraftKey(project, nextAgent, destination.session);
  const text = readState<string>(oldKey, "");
  if (text) {
    writeState(newKey, text);
    writeState(oldKey, "");
    agents.clearRewind(from);
  }
  if (text || agents.attachments[from]) {
    window.dispatchEvent(new CustomEvent(AGENT_MOVE_DRAFT_EVENT, { detail: [oldKey, newKey] }));
    window.dispatchEvent(new Event(AGENT_DRAFT_PRESENCE_EVENT));
  }
  // Transfer ownership of media previews without revoking their object URLs.
  useAgents.setState(state => {
    if (!state.attachments[from]) return state;
    const attachments = { ...state.attachments, [to]: state.attachments[from] };
    delete attachments[from];
    return { attachments };
  });
  if (closeSource) useEditor.getState().closeTabs([tab.id]);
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
      const attachments = agents.attachments[key];
      if (!emptyChat(project, tab.agent, tab.session) || attachments?.context.length || attachments?.media.length ||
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
