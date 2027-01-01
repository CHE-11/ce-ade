import { BUILTIN_AGENTS, builtinAgentLabel, selectableAgents } from "../../lib/agent-models";
import { useAgents } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";

export function useChatProviders() {
  const runtime = useAgents((state) => state.runtime);
  const customAgents = useSettings((state) => state.agents.customAgents);
  const enabledAgents = useSettings((state) => state.agents.enabledAgents);
  const agentOrder = useSettings((state) => state.agents.agentOrder);
  const knownAgents = [...new Set([...(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS), ...customAgents.map((item) => item.name)])];
  const ignore = useSettings(state => state.agents.modelIgnore);
  const agents = selectableAgents(knownAgents, enabledAgents, agentOrder, ignore);
  const labelOf = (name: string) => customAgents.find((item) => item.name === name)?.label || builtinAgentLabel(name);
  return { agents, labelOf };
}
