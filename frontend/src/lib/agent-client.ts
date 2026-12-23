import { invoke } from "./performance/ipc";
import type { AgentAttachment, AgentPermissionDecision, AgentProcessStatus, AgentQuestionAnswer, AgentRuntimeStatus, AgentSession, PromptRequest, TurnResult } from "../../../types/agents";

export function agentRuntimeStatus() {
  return invoke<AgentRuntimeStatus>("agent_runtime_status");
}

export type SessionPresence = "present" | "closed" | "missing" | "inconclusive";

export function agentSessionPresence(project: string, agent: string, names: string[]) {
  return invoke<Record<string, SessionPresence>>("agent_session_presence", { project, agent, names });
}

export function agentSessions(project: string, agent: string, includeClosed = false) {
  return invoke<AgentSession[]>("agent_sessions", { project, agent, includeClosed });
}

export function ensureAgentSession(project: string, agent: string, name: string, simple = false) {
  return invoke<AgentSession>("agent_session_ensure", { project, agent, name, simple });
}

export function reopenAgentSession(project: string, agent: string, name: string, recordId: string) {
  return invoke<void>("agent_session_reopen", { project, agent, name, recordId });
}

export function newAgentSession(project: string, agent: string, name: string, simple = false) {
  return invoke<AgentSession>("agent_session_new", { project, agent, name, simple });
}

export function closeAgentSession(project: string, agent: string, name: string) {
  return invoke<void>("agent_session_close", { project, agent, name });
}

export function discardEmptyAgentSession(project: string, agent: string, name: string) {
  return invoke<boolean>("agent_session_discard_empty", { project, agent, name });
}

export function renameAgentSession(project: string, agent: string, name: string, recordId: string, title: string) {
  return invoke<void>("agent_session_rename", { project, agent, name, recordId, title });
}

export function setAgentSessionSummary(project: string, agent: string, name: string, recordId: string, summary: string) {
  return invoke<void>("agent_session_summary", { project, agent, name, recordId, summary });
}

export function agentSessionHistory(project: string, agent: string, name: string, limit = 50, recordId: string | null = null) {
  return invoke<unknown>("agent_session_history", { project, agent, name, limit, recordId });
}

/** Drops saved turns after one user message. `dropLastReply` also drops that message's answer. */
export function truncateAgentSession(
  project: string,
  agent: string,
  name: string,
  recordId: string,
  userIndex: number,
  userCount: number,
  text: string,
  dropLastReply: boolean,
) {
  return invoke<void>("agent_session_truncate", { project, agent, name, recordId, userIndex, userCount, text, dropLastReply });
}

/** Why `path` cannot be attached or mentioned, or null when the agent may use it. */
export function agentPathBlocked(project: string, path: string, restricted = false) {
  return invoke<string | null>("agent_path_blocked", { project, path, restricted });
}

/** Copies pasted image or video bytes into a temp file and returns that file. */
export function saveAgentMedia(name: string, mime: string, dataBase64: string) {
  return invoke<AgentAttachment>("save_agent_media", { name, mime, dataBase64 });
}

export function sendAgentPrompt(request: PromptRequest) {
  return invoke<TurnResult>("agent_prompt", { request });
}

export function cancelAgentTurn(project: string, agent: string, session: string, turnId: string | null, cooperativeOnly = false, preparationOnly = false) {
  return invoke<void>("agent_cancel", { project, agent, session, turnId, cooperativeOnly, preparationOnly });
}

export function respondAgentPermission(turnId: string | null, requestId: string, allow: boolean, decision: AgentPermissionDecision) {
  return invoke<void>("agent_permission_respond", { turnId, requestId, allow, decision });
}

export function respondAgentQuestion(requestId: string, answers: AgentQuestionAnswer[], cancelled = false, note?: string | null) {
  return invoke<void>("agent_question_respond", { requestId, answers, cancelled, note: note ?? null });
}

export function setAgentModel(project: string, agent: string, session: string, model: string) {
  return invoke<unknown>("agent_set_model", { project, agent, session, model });
}

export function setAgentMode(project: string, agent: string, session: string, mode: string, simple = false) {
  return invoke<unknown>("agent_set_mode", { project, agent, session, mode, simple });
}

export function agentStatus(project: string, agent: string, session: string) {
  return invoke<AgentProcessStatus>("agent_status", { project, agent, session });
}

export interface StoredPlan {
  turnId: string;
  markdown: string;
}

export interface StoredPlanRecord {
  project: string;
  projectKey: string;
  agent: string;
  session: string;
  updatedAtMs: number;
  active?: StoredPlan;
  completed: StoredPlan[];
}

export function listAgentPlans(project: string) {
  return invoke<StoredPlanRecord[]>("agent_plans_list", { project });
}

export function saveAgentPlan(
  project: string,
  agent: string,
  session: string,
  active: StoredPlan | null,
  completed: StoredPlan[],
) {
  return invoke<void>("agent_plan_save", { project, agent, session, active, completed });
}

export function deleteAgentPlan(project: string, agent: string, session: string) {
  return invoke<void>("agent_plan_delete", { project, agent, session });
}
