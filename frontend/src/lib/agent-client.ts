import { invoke } from "@tauri-apps/api/core";
import type { AgentRuntimeStatus, AgentSession, PromptRequest, TurnResult } from "../../../types/agents";

export function agentRuntimeStatus() {
  return invoke<AgentRuntimeStatus>("agent_runtime_status");
}

export function agentSessions(project: string, agent: string) {
  return invoke<AgentSession[]>("agent_sessions", { project, agent });
}

export function ensureAgentSession(project: string, agent: string, name: string) {
  return invoke<AgentSession>("agent_session_ensure", { project, agent, name });
}

export function newAgentSession(project: string, agent: string, name: string) {
  return invoke<AgentSession>("agent_session_new", { project, agent, name });
}

export function closeAgentSession(project: string, agent: string, name: string) {
  return invoke<void>("agent_session_close", { project, agent, name });
}

export function agentSessionHistory(project: string, agent: string, name: string, limit = 50) {
  return invoke<unknown>("agent_session_history", { project, agent, name, limit });
}

export function sendAgentPrompt(request: PromptRequest) {
  return invoke<TurnResult>("agent_prompt", { request });
}

export function cancelAgentTurn(project: string, agent: string, session: string, turnId: string | null) {
  return invoke<void>("agent_cancel", { project, agent, session, turnId });
}

export function setAgentModel(project: string, agent: string, session: string, model: string) {
  return invoke<unknown>("agent_set_model", { project, agent, session, model });
}

export function setAgentMode(project: string, agent: string, session: string, mode: string) {
  return invoke<unknown>("agent_set_mode", { project, agent, session, mode });
}

export function agentStatus(project: string, agent: string, session: string) {
  return invoke<unknown>("agent_status", { project, agent, session });
}
