import { Channel } from "@tauri-apps/api/core";
import { capturedFiles, rememberTurn } from "./turn-changes";
import { invoke } from "./performance/ipc";
import { timedAgentRead } from "./performance/agent-timing";
import type { AgentHistoryCursor, AgentHistoryHit, AgentHistoryMatch, AgentHistoryPage } from "../../../types/git";
import { isKnowledgeSession } from "./knowledge-vault";
import { profiling } from "./performance/profiler";
import type { AgentAttachment, AgentPermissionDecision, AgentProcessStatus, AgentQuestionAnswer, AgentRuntimeStatus, AgentServiceDiagnostics, AgentServiceStatus, AgentSession, CompatMatrixInput, CompatMatrixResult, DaemonTestPromptInput, DaemonTestResult, PromptRequest, RunningAgentTurn, TurnResult } from "../../../types/agents";

export function agentRuntimeStatus() {
  return invoke<AgentRuntimeStatus>("agent_runtime_status");
}

export type SessionPresence = "present" | "closed" | "missing" | "inconclusive";

export function agentSessionPresence(project: string, agent: string, names: string[]) {
  return invoke<Record<string, SessionPresence>>("agent_session_presence", { project, agent, names });
}

function withoutKnowledgeChat(sessions: AgentSession[]) {
  return sessions.filter(session => !isKnowledgeSession(session.name));
}

/** Chats of the Knowledge workspace, newest first. */
export async function knowledgeSessions(project: string, agent: string) {
  const sessions = await invoke<AgentSession[]>("agent_sessions", { project, agent, includeClosed: false, indexHistory: false });
  return sessions.filter(session => isKnowledgeSession(session.name));
}

export function agentRecentSessions(project: string, agent: string) {
  return timedAgentRead("list", () => invoke<AgentSession[]>("agent_recent_sessions", { project, agent })).then(withoutKnowledgeChat);
}

export function agentSessions(project: string, agent: string, includeClosed = false, indexHistory = false) {
  return timedAgentRead("list", () => invoke<AgentSession[]>("agent_sessions", { project, agent, includeClosed, indexHistory })).then(withoutKnowledgeChat);
}

export function agentHistoryDetail(project: string, agent: string, name: string, cursor: AgentHistoryCursor & { recordId: string }) {
  return invoke<AgentHistoryPage>("agent_history_detail", { project, agent, name, cursor });
}

export function agentHistorySearch(project: string, agent: string, text: string, offset: number, oldest = false) {
  return invoke<{ hits: AgentHistoryHit[]; more: boolean }>("agent_history_search", { project, agent, text, offset, oldest });
}

export function agentHistoryContext(project: string, agent: string, name: string, recordId: string, seq: number, revision: string) {
  return invoke<AgentHistoryMatch[]>("agent_history_context", { project, agent, name, recordId, seq, revision });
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

/** Deletes a chat that never got a message. False when it was kept because something may still use it. */
export function discardEmptyAgentSession(project: string, agent: string, name: string, recordId: string) {
  return invoke<boolean>("agent_session_discard_empty", { project, agent, name, recordId });
}

/** Record IDs of the chats whose agent process is running now. */
export function liveAgentSessions(agents: string[]) {
  return invoke<string[]>("agent_live_sessions", { agents });
}

export function setSessionWorktree(project: string, agent: string, name: string, recordId: string, path: string | null) {
  return invoke<void>("agent_session_worktree", { project, agent, name, recordId, path });
}

export function renameAgentSession(project: string, agent: string, name: string, recordId: string, title: string) {
  return invoke<void>("agent_session_rename", { project, agent, name, recordId, title });
}

export function setAgentSessionSummary(project: string, agent: string, name: string, recordId: string, summary: string) {
  return invoke<void>("agent_session_summary", { project, agent, name, recordId, summary });
}

/** With `known`, as in `agentSessionHistory`. */
export function agentHistoryPage(project: string, agent: string, name: string, recordId: string, cursor?: AgentHistoryCursor, known?: string) {
  return timedAgentRead("history", () => invoke<AgentHistoryPage>("agent_session_history", {
    project, agent, name, recordId, cursor, limit: 40, paged: true, known,
  }));
}

/** With `known`, the revision of a transcript that is still held, an unchanged chat answers `{ unchanged: true }` without its entries. */
export function agentSessionHistory(project: string, agent: string, name: string, limit = 50, recordId: string | null = null, known?: string) {
  return timedAgentRead("history", () => invoke<unknown>("agent_session_history", { project, agent, name, limit, recordId, known }));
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
  const changes = new Channel<import("../../../types/git").TurnCapture>();
  changes.onmessage = capture => {
    rememberTurn(request.project, request.agent, request.session, request.turnId,
      request.prompt, capturedFiles(capture), capture.partial, request.recordId);
    void import("./stores/agents").then(({ useAgents }) => {
      useAgents.getState().noteCapturedChanges(request.project, request.agent, request.session, request.turnId);
    }).catch(() => undefined);
  };
  return invoke<TurnResult>("agent_prompt", { request, profile: profiling, changes });
}

/** Turns that ce-ade's agents kept running while the window was closed or reloading. */
export function runningAgentTurns() {
  return invoke<RunningAgentTurn[]>("agent_running_turns");
}

/** Shows a running turn again from its first event. Resolves when the turn ends. */
export function joinAgentTurn(turnId: string) {
  return invoke<TurnResult>("agent_join", { turnId });
}

export function agentServiceStatus() {
  return invoke<AgentServiceStatus>("agent_service_status");
}

/** Stops every running agent. The next message starts the service again. */
export function stopAgentService() {
  return invoke<AgentServiceStatus>("agent_service_stop");
}

/** Stop the confirmed daemon and its turns, then run this app's build. */
export function updateAgentService(epoch: string) {
  return invoke<AgentServiceStatus>("agent_service_update", { epoch });
}

/** Records whether this close should leave the daemon running. */
export function prepareAgentClose(keep: boolean) {
  return invoke<void>("agent_service_close_keep", { keep });
}

/** Reads daemon status, paths, build info, error log, and driver CLI checks without starting it. */
export function agentServiceDiagnostics() {
  return invoke<AgentServiceDiagnostics>("agent_service_diagnostics");
}

export function startAgentService() {
  return invoke<DaemonTestResult>("agent_service_start");
}

export function pingAgentService() {
  return invoke<DaemonTestResult>("agent_service_ping");
}

export function clearAgentServiceError() {
  return invoke<AgentServiceDiagnostics>("agent_service_clear_error");
}

export function testAgentServiceModels(provider: string) {
  return invoke<DaemonTestResult>("agent_service_test_models", { provider });
}

export function testAgentServicePrompt(input: DaemonTestPromptInput) {
  return invoke<DaemonTestResult>("agent_service_test_prompt", {
    provider: input.provider,
    cwd: input.cwd ?? null,
    prompt: input.prompt,
    model: input.model ?? null,
    effort: input.effort ?? null,
    access: input.access ?? "none",
    timeoutSecs: input.timeoutSecs ?? 45,
    includeMcp: input.includeMcp ?? false,
  });
}

export function testAgentServiceMatrix(input: CompatMatrixInput) {
  return invoke<CompatMatrixResult>("agent_service_test_matrix", {
    cwd: input.cwd ?? null,
    timeoutSecs: input.timeoutSecs ?? 60,
    cases: input.cases,
  });
}

export function cancelAgentServiceMatrix() {
  return invoke<void>("agent_service_test_matrix_cancel");
}

export function setAgentSessionComputerUse(project: string, agent: string, session: string, enabled: boolean) {
  return invoke<void>("agent_session_computer_use", { project, agent, session, enabled });
}

export function cancelAgentTurn(project: string, agent: string, session: string, turnId: string | null, cooperativeOnly = false, preparationOnly = false) {
  return invoke<void>("agent_cancel", { project, agent, session, turnId, cooperativeOnly, preparationOnly });
}

export function respondAgentPermission(turnId: string | null, requestId: string, allow: boolean, decision: AgentPermissionDecision) {
  return invoke<void>("agent_permission_respond", { turnId, requestId, allow, decision });
}

export function setAgentAllowAllChat(project: string, agent: string, session: string, enabled: boolean) {
  return invoke<void>("agent_allow_all_chat", { project, agent, session, enabled });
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
