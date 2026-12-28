import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type { AgentEvent, AgentPermissionDecision, AgentQuestionAnswer, AgentQuestionRequest, PromptRequest, RunningAgentTurn, TurnResult } from "../../../../types/agents";
import type { ThinkingMode, VaultRun } from "../../../../types/git";
import {
  agentSessionHistory,
  cancelAgentTurn,
  ensureAgentSession,
  joinAgentTurn,
  respondAgentPermission,
  respondAgentQuestion,
  runningAgentTurns,
  sendAgentPrompt,
  setAgentSessionSummary,
} from "../agent-client";
import { requestSummary } from "../agent-summary";
import { applyKnowledgeEvent, beforeKnowledgeTurn, historyChatItems, type KnowledgeChatItem } from "../knowledge-agent";
import { vaultRunBegin, vaultRunFinish, vaultRunList } from "../git-client";
import { projectKey, sameProject } from "../paths";
import type { AgentPermissionRequest } from "./agents";

export type KnowledgeTarget = { root: string; agent: string; session: string };

export type KnowledgeChat = KnowledgeTarget & {
  thinking?: { model: string; level: ThinkingMode };
  recordId: string | null;
  items: KnowledgeChatItem[];
  loaded: boolean;
  error: string;
  turnId: string | null;
  cancelling: boolean;
  /** The running turn may change notes. */
  editing: boolean;
  /** Approvals and questions stay here while the panel is closed. */
  permissions: AgentPermissionRequest[];
  questions: AgentQuestionRequest[];
};

type Store = { chats: Record<string, KnowledgeChat>; runs: Record<string, VaultRun> };

export const useKnowledgeAi = create<Store>(() => ({ chats: {}, runs: {} }));

/** Turns where the user chose "Allow this turn". */
const allowed = new Set<string>();
/** Turns that already have someone waiting for their result. */
const followed = new Set<string>();
const loading = new Map<string, Promise<void>>();

export function knowledgeKey({ root, agent, session }: KnowledgeTarget) {
  return JSON.stringify([projectKey(root), agent, session]);
}

function chatOf(target: KnowledgeTarget): KnowledgeChat {
  return useKnowledgeAi.getState().chats[knowledgeKey(target)]
    ?? { ...target, recordId: null, items: [], loaded: false, error: "", turnId: null, cancelling: false, editing: false, permissions: [], questions: [] };
}

function patch(target: KnowledgeTarget, change: Partial<KnowledgeChat> | ((chat: KnowledgeChat) => Partial<KnowledgeChat>)) {
  const chat = chatOf(target);
  const next = { ...chat, ...(typeof change === "function" ? change(chat) : change) };
  useKnowledgeAi.setState(state => ({ chats: { ...state.chats, [knowledgeKey(target)]: next } }));
}

export function setKnowledgeThinking(target: KnowledgeTarget, model: string, level: ThinkingMode | null) {
  patch(target, { thinking: level ? { model, level } : undefined });
}

function ownerOf(turnId: string | null | undefined) {
  return turnId ? Object.values(useKnowledgeAi.getState().chats).find(chat => chat.turnId === turnId) : undefined;
}

export function rememberVaultRun(run: VaultRun) {
  useKnowledgeAi.setState(state => ({ runs: { ...state.runs, [run.id]: run } }));
}

function addReceipt(target: KnowledgeTarget, run: VaultRun) {
  rememberVaultRun(run);
  patch(target, chat => chat.items.some(item => item.id === "run-" + run.id) ? {} : { items: [...chat.items, { kind: "receipt", id: "run-" + run.id, runId: run.id }] });
}

let listening = false;

/** Listens for the life of the window, so nothing is missed while the chat panel is closed. */
function listenOnce() {
  if (listening) return;
  listening = true;
  void listen<AgentEvent>("agent-event", ({ payload }) => {
    const chat = ownerOf(payload.turnId);
    if (chat) patch(chat, { items: applyKnowledgeEvent(chat.items, payload) });
  });
  void listen<AgentPermissionRequest>("agent-permission-request", ({ payload }) => {
    const chat = payload.source === "task" ? undefined : ownerOf(payload.turnId);
    if (!chat) return;
    if (payload.turnId && allowed.has(payload.turnId)) {
      void respondAgentPermission(payload.turnId, payload.requestId, true, "once").catch(reason => patch(chat, { error: String(reason) }));
    } else if (!chat.permissions.some(item => item.requestId === payload.requestId)) patch(chat, { permissions: [...chat.permissions, payload] });
  });
  void listen<AgentQuestionRequest>("agent-question-request", ({ payload }) => {
    const chat = ownerOf(payload.turnId);
    if (chat && !chat.questions.some(item => item.requestId === payload.requestId)) patch(chat, { questions: [...chat.questions, payload] });
  });
  const cleared = ({ payload }: { payload: { requestId: string } }) => {
    for (const chat of Object.values(useKnowledgeAi.getState().chats)) dropRequest(chat, payload.requestId);
  };
  void listen<{ requestId: string }>("agent-permission-cleared", cleared);
  void listen<{ requestId: string }>("agent-question-cleared", cleared);
}

function dropRequest(target: KnowledgeTarget, requestId: string) {
  const chat = chatOf(target);
  if (![...chat.permissions, ...chat.questions].some(item => item.requestId === requestId)) return;
  patch(target, {
    permissions: chat.permissions.filter(item => item.requestId !== requestId),
    questions: chat.questions.filter(item => item.requestId !== requestId),
  });
}

/** Shows how a turn ended and what it changed. Runs once per turn, whether it was sent or joined here. */
async function settle(target: KnowledgeTarget, turnId: string, ended: Promise<TurnResult>) {
  let failure = "";
  try {
    const result = await ended;
    if (result.recordId) patch(target, { recordId: result.recordId });
    if (result.status !== "done" && result.status !== "cancelled") failure = result.message || result.stderr || "The agent stopped.";
  } catch (caught) {
    failure = String(caught);
  }
  if (failure) patch(target, chat => ({ items: [...chat.items, { kind: "error", id: "error-" + turnId, text: failure }] }));
  try {
    const run = await vaultRunFinish(target.root, turnId, false);
    if (run?.files.length) addReceipt(target, run);
  } catch (caught) {
    patch(target, { error: "Could not record this turn's changes, so they cannot be undone here: " + String(caught) });
  }
  allowed.delete(turnId);
  followed.delete(turnId);
  patch(target, chat => chat.turnId === turnId ? { turnId: null, cancelling: false, editing: false, permissions: [], questions: [] } : {});
}

/** Loads a chat once, and joins its turn when one is still running. */
export function openKnowledgeChat(target: KnowledgeTarget): Promise<void> {
  listenOnce();
  const key = knowledgeKey(target);
  const pending = loading.get(key);
  if (pending) return pending;
  const chat = chatOf(target);
  if (chat.loaded || chat.turnId) return Promise.resolve();
  const work = load(target).catch(reason => patch(target, { error: String(reason) })).finally(() => loading.delete(key));
  loading.set(key, work);
  return work;
}

async function load(target: KnowledgeTarget) {
  patch(target, { error: "" });
  const { root, agent, session } = target;
  // Read before the history. A turn that ends in between is then in the history.
  const running = runningAgentTurns().catch((): RunningAgentTurn[] => []);
  const { recordId } = await ensureAgentSession(root, agent, session);
  patch(target, { recordId });
  const items = historyChatItems(await agentSessionHistory(root, agent, session, 80, recordId));
  const alive = (await running).find(row => row.recordId === recordId && row.session === session && row.agent === agent && sameProject(row.project, root));
  const runs = (await vaultRunList(root).catch(() => [])).filter(run => run.chat === recordId);
  if (chatOf(target).turnId) return;
  patch(target, { loaded: true, items: alive ? beforeKnowledgeTurn(items, alive.prompt, alive.turnId) : items });
  if (alive && !followed.has(alive.turnId)) {
    followed.add(alive.turnId);
    patch(target, { turnId: alive.turnId, editing: runs.some(run => run.id === alive.turnId) });
    void settle(target, alive.turnId, joinAgentTurn(alive.turnId));
  }
  const open = runs.find(run => run.finishedAt === null && run.id !== alive?.turnId);
  // The app closed during that turn, so what it changed is only known now.
  const last = open ? await vaultRunFinish(root, open.id, true).catch(() => null) : runs.find(run => run.finishedAt !== null);
  if (last?.files.length) addReceipt(target, last);
}

export type KnowledgeSend = {
  text: string;
  /** Records note changes so they can be undone. */
  edits: boolean;
  /** Saves drafts and builds the request. A failure is shown and nothing is sent. */
  prepare: () => Promise<Omit<PromptRequest, "turnId" | "project" | "agent" | "session" | "recordId">>;
};

export async function sendKnowledgeTurn(target: KnowledgeTarget, input: KnowledgeSend): Promise<boolean> {
  listenOnce();
  if (chatOf(target).turnId) return false;
  // Changes are recorded by comparing the whole vault, so two editing chats could not be told apart.
  if (input.edits && editingChat(target.root)) {
    patch(target, { error: "Another Knowledge chat is editing this vault. Wait for it to finish, or set this chat to Read." });
    return false;
  }
  const turnId = "turn-knowledge-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  followed.add(turnId);
  patch(target, chat => ({ turnId, editing: input.edits, error: "", items: [...chat.items, { kind: "user", id: "user-" + turnId, text: input.text }] }));
  const ended = (async () => {
    const recordId = chatOf(target).recordId ?? (await ensureAgentSession(target.root, target.agent, target.session)).recordId;
    patch(target, { recordId });
    const request = await input.prepare();
    // Names the chat in the list. The message still goes out when this fails.
    await setAgentSessionSummary(target.root, target.agent, target.session, recordId, requestSummary(input.text)).catch(() => undefined);
    if (input.edits) await vaultRunBegin(target.root, turnId, input.text.replace(/\s+/g, " ").slice(0, 120), recordId);
    if (chatOf(target).cancelling) return { turnId, status: "cancelled", code: null, stopReason: null, recordId, message: null, stderr: "", argv: [] } as TurnResult;
    return sendAgentPrompt({ ...request, turnId, project: target.root, agent: target.agent, session: target.session, recordId });
  })();
  await settle(target, turnId, ended);
  return true;
}

/** The chat that may be changing notes in this vault now. */
export function editingChat(root: string) {
  return Object.values(useKnowledgeAi.getState().chats).find(chat => chat.turnId && chat.editing && sameProject(chat.root, root));
}

export async function stopKnowledgeTurn(target: KnowledgeTarget) {
  const { turnId } = chatOf(target);
  if (!turnId) return;
  patch(target, { cancelling: true });
  await cancelAgentTurn(target.root, target.agent, target.session, turnId).catch(reason => patch(target, { cancelling: false, error: String(reason) }));
}

export async function answerKnowledgePermission(target: KnowledgeTarget, request: AgentPermissionRequest, allow: boolean, decision: AgentPermissionDecision) {
  if (decision === "allowTurn" && request.turnId) allowed.add(request.turnId);
  try {
    await respondAgentPermission(request.turnId, request.requestId, allow, decision);
    dropRequest(target, request.requestId);
  } catch (caught) {
    patch(target, { error: String(caught) });
  }
}

export async function answerKnowledgeQuestion(target: KnowledgeTarget, request: AgentQuestionRequest, answers: AgentQuestionAnswer[], cancelled: boolean) {
  try {
    await respondAgentQuestion(request.requestId, answers, cancelled);
    dropRequest(target, request.requestId);
  } catch (caught) {
    patch(target, { error: String(caught) });
  }
}

export function reportKnowledgeError(target: KnowledgeTarget, error: string) {
  patch(target, { error });
}
