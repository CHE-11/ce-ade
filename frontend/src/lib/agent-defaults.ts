import type { AgentSettings, ThinkingMode } from "../../../types/git";

const THINKING_IDS = new Set<string>(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

function isThinkingLevel(value: string): value is ThinkingMode {
  return THINKING_IDS.has(value);
}

export function defaultChoiceMenuLabel(choice: string): string {
  return `Set Default to ${choice}`;
}

export function defaultThinkingMenuLabel(choice: string, scope: "Provider" | "Model"): string {
  return `Set Default to ${choice} for ${scope}`;
}

export function agentSettingsWithDefaultProvider(agents: AgentSettings, provider: string): AgentSettings {
  return { ...agents, defaultAgent: provider };
}

export function agentSettingsWithDefaultModel(agents: AgentSettings, provider: string, model: string): AgentSettings {
  return { ...agents, models: { ...agents.models, [provider]: model } };
}

export function agentSettingsWithProviderThinking(agents: AgentSettings, provider: string, level: ThinkingMode | null): AgentSettings {
  const thinking = { ...agents.thinking };
  if (level && isThinkingLevel(level)) thinking[provider] = level;
  else delete thinking[provider];
  return { ...agents, thinking };
}

export function agentSettingsWithModelThinking(agents: AgentSettings, provider: string, model: string, level: ThinkingMode | null): AgentSettings {
  const id = model.trim();
  if (!id) return agents;
  const forModel = { ...(agents.modelThinking[provider] ?? {}) };
  if (level && isThinkingLevel(level)) forModel[id] = level;
  else delete forModel[id];
  const modelThinking = { ...agents.modelThinking };
  if (Object.keys(forModel).length > 0) modelThinking[provider] = forModel;
  else delete modelThinking[provider];
  return { ...agents, modelThinking };
}
