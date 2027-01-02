import { BUILTIN_AGENTS, defaultThinking, modelIgnore } from "./agent-models";
import { CONTINUE_AFTER_USAGE, conversationContext, hasConversation, isUsageExhausted, nextContinueAgent } from "./agent-continue";
import { sameProject } from "./paths";
import { sessionKey, useAgents } from "./stores/agents";
import { agentTabFor, useEditor } from "./stores/editor";
import { useSettings } from "./stores/settings";

function knownAgents() {
  const runtime = useAgents.getState().runtime;
  const custom = useSettings.getState().agents.customAgents;
  return [...new Set([...(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS), ...custom.map((item) => item.name)])];
}

function destinationDefaults(agent: string) {
  const settings = useSettings.getState().agents;
  const model = settings.models[agent] ?? "";
  return { model, thinking: defaultThinking(settings, agent, model) };
}

/** Opens `nextAgent` with the source conversation and keeps the same editor tab when one is open. */
export function continueChatOnProvider(
  project: string,
  source: { agent: string; session: string },
  nextAgent: string,
  options: { groupId?: string; workMode?: "agent" | "simple"; auto?: boolean } = {},
) {
  const agents = useAgents.getState();
  if (!agents.project || !sameProject(agents.project, project) || source.agent === nextAgent) return;
  const from = sessionKey(source.agent, source.session);
  const current = agents.states[from];
  if (!hasConversation(current)) return;
  const context = conversationContext(current);
  if (!context) return;
  const name = agents.createSession(nextAgent, undefined, true, options.workMode === "simple");
  if (!name) return;
  const defaults = destinationDefaults(nextAgent);
  const tried = [...new Set([...(current.continueTried ?? []), source.agent])];
  agents.carryConversation(
    { agent: nextAgent, session: name },
    {
      continuedContext: context,
      continueTried: tried,
      workMode: options.auto ? "agent" : options.workMode === "simple" ? "simple" : current.workMode,
      model: defaults.model,
      thinking: defaults.thinking,
    },
  );
  if (current.plan) agents.inheritPlan(from, sessionKey(nextAgent, name));
  const tab = agentTabFor(useEditor.getState().tabs, source.agent, source.session);
  if (tab) useEditor.getState().retargetAgent(tab.id, nextAgent, name);
  else useEditor.getState().openAgent(nextAgent, name, options.groupId ? { group: options.groupId } : undefined);
  agents.select(nextAgent, name);
  if (options.auto) {
    agents.setWorkMode("agent", { agent: nextAgent, session: name });
    agents.send(CONTINUE_AFTER_USAGE, { agent: nextAgent, session: name, workMode: "agent", context: [], media: [] });
    agents.showNotice(`Continued on ${nextAgent} after ${source.agent} ran out of usage.`);
  }
  return { agent: nextAgent, session: name };
}

/** When Auto continue is on, a usage failure moves the chat to the next provider in Settings order. */
export function autoContinueFailedTurn(project: string, agent: string, session: string, message: string) {
  const settings = useSettings.getState().agents;
  if (settings.autoContinue !== true || !isUsageExhausted(message)) return false;
  const state = useAgents.getState().states[sessionKey(agent, session)];
  if (!state || state.workMode !== "agent") return false;
  const available = knownAgents().filter(name => !modelIgnore(settings.modelIgnore, name)(""));
  const next = nextContinueAgent(agent, available, settings.enabledAgents, settings.agentOrder, state.continueTried ?? []);
  if (!next) return false;
  return Boolean(continueChatOnProvider(project, { agent, session }, next, { auto: true }));
}
