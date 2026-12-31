import { create } from "zustand";
import { totals, useCheap } from "./cheap";
import type { AgentAttachment, AgentEvent, ChatCost, ChatSource, ChatStats, TurnResult, TurnStats } from "../../../../types/agents";
import type { AgentContext } from "../agent-context";
import { capSources, clipPrompt, emptyUsage, mergeSources, overlayUsage, readChatStats, sourcesFromTurn, toolStatsOf, usageFromMessage } from "../chat-stats";
import { projectKey, sameProject } from "../paths";
import { readState, writeState } from "../workspace-state";
import { sessionKey, type TranscriptItem } from "./agents";

const TURN_LIMIT = 200;

/** A turn in progress. Kept outside the store so it survives a project switch. */
type Draft = {
  project: string;
  key: string;
  agent: string;
  session: string;
  turn: TurnStats;
  attached: ChatSource[];
  tools: ChatSource[];
  /** Session cost when the turn started, so a running total can be split per turn. */
  baseCost: ChatCost | null;
};

const drafts = new Map<string, Draft>();

function storageKey(project: string) {
  return `chat-stats:${projectKey(project)}`;
}

/** Only finished turns are persisted. Read just the last one for tree rows. */
export function lastRunDuration(project: string, key: string) {
  const chats = readState<Record<string, ChatStats> | null>(storageKey(project), null);
  const turns = chats?.[key]?.turns;
  const ms = Array.isArray(turns) ? turns.at(-1)?.durationMs : undefined;
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function savedChats(project: string): Record<string, ChatStats> {
  const raw = readState<unknown>(storageKey(project), null);
  const chats: Record<string, ChatStats> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return chats;
  for (const value of Object.values(raw as Record<string, unknown>)) {
    const chat = readChatStats(value);
    if (chat) chats[sessionKey(chat.agent, chat.session)] = chat;
  }
  return chats;
}

function emptyChat(agent: string, session: string): ChatStats {
  return { version: 1, agent, session, turns: [], context: null, cost: null, updatedAt: Date.now() };
}

function withTurn(chat: ChatStats, turn: TurnStats): ChatStats {
  const index = chat.turns.findIndex((item) => item.turnId === turn.turnId);
  const turns = index >= 0 ? chat.turns.map((item, at) => (at === index ? turn : item)) : [...chat.turns, turn].slice(-TURN_LIMIT);
  return { ...chat, turns, updatedAt: Date.now() };
}

function sourcesOf(draft: Draft) {
  return capSources(mergeSources(draft.attached, draft.tools));
}

type ChatStatsStore = {
  project: string | null;
  /** Stats for every chat in the open project, by `sessionKey`. Running turns are included. */
  chats: Record<string, ChatStats>;
  hydrate: (project: string | null) => void;
  beginTurn: (project: string, agent: string, session: string, turn: { turnId: string; startedAt: number; prompt: string; model: string | null; thinking: string | null; context: AgentContext[]; media: AgentAttachment[] }) => void;
  /** Records what was actually sent once blocked paths are dropped and skills are chosen. */
  noteInputs: (turnId: string, context: AgentContext[], media: AgentAttachment[], skills: string[]) => void;
  applyEvent: (event: AgentEvent) => void;
  syncTools: (turnId: string, items: TranscriptItem[]) => void;
  finishTurn: (result: TurnResult, durationMs: number, items: TranscriptItem[] | null) => void;
  resetChat: (agent: string, session: string) => void;
  onChatsClosed: (project: string, agent: string, names: string[], reason: "archive" | "delete") => void;
};

export const useChatStats = create<ChatStatsStore>((set, get) => {
  const isOpen = (project: string) => {
    const current = get().project;
    return Boolean(current && sameProject(current, project));
  };

  const chatsFor = (project: string) => (isOpen(project) ? get().chats : savedChats(project));

  const publish = (draft: Draft, patch?: (chat: ChatStats) => ChatStats) => {
    if (!isOpen(draft.project)) return;
    const chats = get().chats;
    const base = chats[draft.key] ?? emptyChat(draft.agent, draft.session);
    const next = withTurn(patch ? patch(base) : base, draft.turn);
    set({ chats: { ...chats, [draft.key]: next } });
  };

  /** Writes finished turns only. A running turn is saved when it ends. */
  const persist = (project: string, chats: Record<string, ChatStats>) => {
    const saved: Record<string, ChatStats> = {};
    for (const [key, chat] of Object.entries(chats)) {
      const turns = chat.turns.filter((turn) => turn.status !== null);
      if (turns.length > 0 || chat.context || chat.cost) saved[key] = { ...chat, turns };
    }
    writeState(storageKey(project), saved);
    window.dispatchEvent(new Event("ce-ade:chat-stats-saved"));
  };

  return {
    project: null,
    chats: {},
    hydrate: (project) => {
      if (!project) {
        set({ project: null, chats: {} });
        return;
      }
      const chats = savedChats(project);
      for (const draft of drafts.values()) {
        if (!sameProject(draft.project, project)) continue;
        chats[draft.key] = withTurn(chats[draft.key] ?? emptyChat(draft.agent, draft.session), draft.turn);
      }
      set({ project, chats });
    },
    beginTurn: (project, agent, session, turn) => {
      const key = sessionKey(agent, session);
      const draft: Draft = {
        project,
        key,
        agent,
        session,
        attached: sourcesFromTurn(turn.context, turn.media, [], project),
        tools: [],
        baseCost: chatsFor(project)[key]?.cost ?? null,
        turn: {
          turnId: turn.turnId,
          startedAt: turn.startedAt,
          durationMs: 0,
          status: null,
          stopReason: null,
          model: turn.model,
          thinking: turn.thinking,
          prompt: clipPrompt(turn.prompt),
          usage: emptyUsage(),
          cost: null,
          toolCalls: {},
          permissionRequests: 0,
          sources: [],
        },
      };
      draft.turn.sources = sourcesOf(draft);
      drafts.set(turn.turnId, draft);
      publish(draft);
    },
    noteInputs: (turnId, context, media, skills) => {
      const draft = drafts.get(turnId);
      if (!draft) return;
      draft.attached = sourcesFromTurn(context, media, skills, draft.project);
      draft.turn = { ...draft.turn, sources: sourcesOf(draft) };
      publish(draft);
    },
    applyEvent: (event) => {
      const draft = drafts.get(event.turnId);
      if (!draft) return;
      const signal = usageFromMessage(event.message);
      if (!signal) return;
      let turn = draft.turn;
      if (signal.usage) turn = { ...turn, usage: overlayUsage(turn.usage, signal.usage) };
      if (signal.turnCost) turn = { ...turn, cost: signal.turnCost };
      else if (signal.sessionCost) {
        const base = draft.baseCost && draft.baseCost.currency === signal.sessionCost.currency ? draft.baseCost.amount : 0;
        turn = { ...turn, cost: { amount: Math.max(0, signal.sessionCost.amount - base), currency: signal.sessionCost.currency } };
      }
      draft.turn = turn;
      publish(draft, (chat) => ({
        ...chat,
        context: signal.context ?? chat.context,
        cost: signal.sessionCost ?? chat.cost,
      }));
      if (signal.context || signal.sessionCost) {
        if (!isOpen(draft.project)) {
          const saved = savedChats(draft.project);
          const chat = saved[draft.key] ?? emptyChat(draft.agent, draft.session);
          saved[draft.key] = { ...chat, context: signal.context ?? chat.context, cost: signal.sessionCost ?? chat.cost };
          persist(draft.project, saved);
        }
      }
    },
    syncTools: (turnId, items) => {
      const draft = drafts.get(turnId);
      if (!draft) return;
      const stats = toolStatsOf(items, turnId, draft.project);
      draft.tools = stats.sources;
      draft.turn = { ...draft.turn, toolCalls: stats.toolCalls, permissionRequests: stats.permissionRequests, sources: sourcesOf(draft) };
      publish(draft);
    },
    finishTurn: (result, durationMs, items) => {
      const draft = drafts.get(result.turnId);
      if (!draft) return;
      drafts.delete(result.turnId);
      const cheap = useCheap.getState()[result.turnId];
      if (cheap) {
        const { usage, reported } = totals(cheap);
        if (reported) draft.turn = { ...draft.turn, usage };
      }
      if (items) {
        const stats = toolStatsOf(items, result.turnId, draft.project);
        draft.tools = stats.sources;
        draft.turn = { ...draft.turn, toolCalls: stats.toolCalls, permissionRequests: stats.permissionRequests };
      }
      draft.turn = { ...draft.turn, status: result.status, stopReason: result.stopReason, durationMs, sources: sourcesOf(draft) };
      if (isOpen(draft.project)) {
        publish(draft);
        persist(draft.project, get().chats);
        return;
      }
      const saved = savedChats(draft.project);
      saved[draft.key] = withTurn(saved[draft.key] ?? emptyChat(draft.agent, draft.session), draft.turn);
      persist(draft.project, saved);
    },
    resetChat: (agent, session) => {
      const project = get().project;
      if (!project) return;
      const key = sessionKey(agent, session);
      const current = get().chats[key];
      if (!current) return;
      const running = current.turns.filter((turn) => turn.status === null);
      const chats = { ...get().chats };
      if (running.length > 0) chats[key] = { ...emptyChat(agent, session), turns: running };
      else delete chats[key];
      set({ chats });
      persist(project, chats);
    },
    onChatsClosed: (project, agent, names, reason) => {
      if (names.length === 0) return;
      const interrupted = new Set<string>();
      for (const [id, draft] of drafts) {
        if (!sameProject(draft.project, project) || draft.agent !== agent || !names.includes(draft.session)) continue;
        drafts.delete(id);
        interrupted.add(draft.key);
      }
      // History reopens the same session. Keep its finished turns in place for Insights.
      if (reason === "archive") {
        if (interrupted.size && isOpen(project)) {
          const saved = savedChats(project);
          const chats = { ...get().chats };
          for (const key of interrupted) {
            if (saved[key]) chats[key] = saved[key];
            else delete chats[key];
          }
          set({ chats });
        }
        return;
      }
      const chats = { ...chatsFor(project) };
      for (const name of names) delete chats[sessionKey(agent, name)];
      if (isOpen(project)) set({ chats });
      persist(project, chats);
    },
  };
});

export function useChatStatsFor(agent: string, session: string) {
  return useChatStats((state) => state.chats[sessionKey(agent, session)] ?? null);
}
