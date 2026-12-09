import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type {
  AcpContent,
  AcpPlanEntry,
  AcpToolContent,
  AcpToolLocation,
  AgentEvent,
  AgentLog,
  AgentRuntimeStatus,
  AgentSession,
  TurnResult,
  TurnStatus,
} from "../../../../types/agents";
import type { AgentContext } from "../agent-context";
import {
  agentRuntimeStatus,
  agentSessionHistory,
  agentSessions,
  cancelAgentTurn,
  closeAgentSession,
  ensureAgentSession,
  newAgentSession,
  sendAgentPrompt,
  setAgentMode,
  setAgentModel,
} from "../agent-client";
import { newId, relativeTo } from "../paths";
import { messageOf } from "../tree";
import { readState, writeState } from "../workspace-state";
import { useSettings } from "./settings";

export type ToolItem = {
  kind: "tool";
  id: string;
  turnId: string;
  title: string;
  toolKind: string;
  status: string;
  locations: AcpToolLocation[];
  content: AcpToolContent[];
  rawInput: unknown;
  rawOutput: unknown;
};

export type TranscriptItem =
  | { kind: "user"; id: string; turnId: string; text: string; context: AgentContext[]; at: number }
  | { kind: "message"; id: string; turnId: string; text: string }
  | { kind: "thought"; id: string; turnId: string; text: string }
  | ToolItem
  | { kind: "plan"; id: string; turnId: string; entries: AcpPlanEntry[] }
  | { kind: "permission"; id: string; turnId: string; title: string; toolKind: string }
  | { kind: "result"; id: string; turnId: string; result: TurnResult; prompt: string; context: AgentContext[]; durationMs: number }
  | { kind: "history"; id: string; role: string; text: string; at: string | null };

type Queued = { turnId: string; text: string; context: AgentContext[]; policyOverride: string | null };

export type SessionState = {
  key: string;
  agent: string;
  name: string;
  recordId: string | null;
  items: TranscriptItem[];
  running: { turnId: string; startedAt: number; prompt: string; context: AgentContext[]; cancelling: boolean } | null;
  queue: Queued[];
  historyLoaded: boolean;
  error: string | null;
  mode: string | null;
};

type ActiveSession = { agent: string; name: string };

type AgentStore = {
  project: string | null;
  runtime: AgentRuntimeStatus | null;
  runtimeLoading: boolean;
  /** acpx records for the active agent in this project. */
  sessions: AgentSession[];
  sessionsLoading: boolean;
  active: ActiveSession;
  states: Record<string, SessionState>;
  context: AgentContext[];
  /** Project-relative paths an agent edited, with the time of the last edit. */
  changed: Record<string, number>;
  logs: Record<string, AgentLog[]>;
  setProject: (project: string | null) => void;
  refreshRuntime: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  select: (agent: string, name: string) => void;
  createSession: (agent: string, name?: string) => Promise<void>;
  closeSession: (agent: string, name: string) => Promise<void>;
  send: (text: string, options?: { policyOverride?: string | null; context?: AgentContext[] }) => void;
  cancel: () => Promise<void>;
  removeQueued: (turnId: string) => void;
  addContext: (context: Omit<AgentContext, "id">) => void;
  removeContext: (id: string) => void;
  clearContext: () => void;
  clearTranscript: () => void;
  setModel: (model: string) => Promise<void>;
  setMode: (mode: string) => Promise<void>;
  clearChanged: (path?: string) => void;
  applyEvents: (events: AgentEvent[]) => void;
  applyLogs: (logs: AgentLog[]) => void;
  clearLogs: () => void;
};

const DEFAULT_SESSION = "main";
const LOG_LIMIT = 400;
const ITEM_LIMIT = 2000;

export function sessionKey(agent: string, name: string) {
  return `${agent}:${name}`;
}

function emptySession(agent: string, name: string): SessionState {
  return { key: sessionKey(agent, name), agent, name, recordId: null, items: [], running: null, queue: [], historyLoaded: false, error: null, mode: null };
}

function textOf(content: AcpContent | undefined) {
  if (!content) return "";
  if (typeof content.text === "string") return content.text;
  if (content.type === "resource_link" && typeof content.uri === "string") return `[${String(content.name ?? content.uri)}](${content.uri})`;
  if (content.type === "image") return "[image]";
  return "";
}

/** Paths a tool call wrote, from diff content and edit-kind locations. */
function editedPaths(item: ToolItem) {
  const paths = new Set<string>();
  for (const content of item.content) {
    if (content.type === "diff" && content.path) paths.add(content.path);
  }
  if (item.toolKind === "edit" || item.toolKind === "delete" || item.toolKind === "move") {
    for (const location of item.locations) paths.add(location.path);
  }
  return [...paths];
}

function turnIdFor(states: Record<string, SessionState>, turnId: string) {
  return Object.values(states).find((state) => state.running?.turnId === turnId) ?? null;
}

/** Folds one ACP update into a transcript. Consecutive chunks of the same kind join into one item. */
function applyUpdate(items: TranscriptItem[], turnId: string, event: AgentEvent): TranscriptItem[] {
  if (event.message.method === "session/request_permission") {
    const call = (event.message.params?.toolCall ?? {}) as { toolCallId?: string; title?: string; kind?: string };
    const title = call.title ?? items.find((item): item is ToolItem => item.kind === "tool" && item.id === call.toolCallId)?.title ?? "A tool";
    return [...items, { kind: "permission", id: newId("permission"), turnId, title, toolKind: call.kind ?? "other" }];
  }
  const update = event.message.params?.update;
  if (!update || typeof update !== "object") return items;
  const kind = update.sessionUpdate;
  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    const text = textOf((update as { content: AcpContent }).content);
    if (!text) return items;
    const itemKind = kind === "agent_message_chunk" ? "message" : "thought";
    const last = items[items.length - 1];
    if (last && last.kind === itemKind && last.turnId === turnId) {
      return [...items.slice(0, -1), { ...last, text: last.text + text }];
    }
    return [...items, { kind: itemKind, id: newId(itemKind), turnId, text }];
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const tool = update as Extract<typeof update, { toolCallId: string }>;
    const index = items.findIndex((item) => item.kind === "tool" && item.id === tool.toolCallId);
    const previous = index >= 0 ? (items[index] as ToolItem) : null;
    const next: ToolItem = {
      kind: "tool",
      id: tool.toolCallId,
      turnId,
      title: tool.title ?? previous?.title ?? "Tool call",
      toolKind: tool.kind ?? previous?.toolKind ?? "other",
      status: tool.status ?? previous?.status ?? "pending",
      locations: tool.locations ?? previous?.locations ?? [],
      content: tool.content ?? previous?.content ?? [],
      rawInput: tool.rawInput ?? previous?.rawInput,
      rawOutput: tool.rawOutput ?? previous?.rawOutput,
    };
    if (index >= 0) {
      const copy = [...items];
      copy[index] = next;
      return copy;
    }
    return [...items, next];
  }
  if (kind === "plan") {
    const entries = (update as { entries: AcpPlanEntry[] }).entries ?? [];
    const index = items.findIndex((item) => item.kind === "plan" && item.turnId === turnId);
    const next: TranscriptItem = { kind: "plan", id: index >= 0 ? items[index].id : newId("plan"), turnId, entries };
    if (index >= 0) {
      const copy = [...items];
      copy[index] = next;
      return copy;
    }
    return [...items, next];
  }
  return items;
}

function savedActive(project: string): ActiveSession {
  const saved = readState<ActiveSession | null>(`agent:${project}`, null);
  if (saved && typeof saved.agent === "string" && typeof saved.name === "string") return saved;
  return { agent: useSettings.getState().agents.defaultAgent || "codex", name: DEFAULT_SESSION };
}

function historyItems(raw: unknown): TranscriptItem[] {
  const entries = raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries) ? (raw as { entries: unknown[] }).entries : [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const text = typeof record.textPreview === "string" ? record.textPreview : typeof record.text === "string" ? record.text : "";
    if (!text) return [];
    return [
      {
        kind: "history" as const,
        id: newId("history"),
        role: typeof record.role === "string" ? record.role : "agent",
        text,
        at: typeof record.timestamp === "string" ? record.timestamp : null,
      },
    ];
  });
}

/** Builds the prompt text sent to acpx: attachments first, then the user's message. */
export function composePrompt(text: string, context: AgentContext[]) {
  if (context.length === 0) return text;
  const blocks = context.map((item) => {
    const range = item.startLine ? `:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}` : "";
    if (item.text === null) return `@${item.path}${range}`;
    return `${item.path}${range}\n\`\`\`${item.language}\n${item.text}\n\`\`\``;
  });
  return `${blocks.join("\n\n")}\n\n${text}`;
}

export const useAgents = create<AgentStore>((set, get) => {
  const patchSession = (key: string, patch: (state: SessionState) => Partial<SessionState>) => {
    const current = get().states[key];
    if (!current) return;
    set({ states: { ...get().states, [key]: { ...current, ...patch(current) } } });
  };

  const ensureState = (agent: string, name: string) => {
    const key = sessionKey(agent, name);
    if (!get().states[key]) set({ states: { ...get().states, [key]: emptySession(agent, name) } });
    return key;
  };

  const loadHistory = async (agent: string, name: string) => {
    const project = get().project;
    const key = ensureState(agent, name);
    if (!project || get().states[key]?.historyLoaded) return;
    patchSession(key, () => ({ historyLoaded: true }));
    try {
      const raw = await agentSessionHistory(project, agent, name, 40);
      if (get().project !== project) return;
      const history = historyItems(raw);
      if (history.length > 0) patchSession(key, (state) => ({ items: [...history, ...state.items] }));
    } catch {
      // A session with no record yet has no history.
    }
  };

  const runNext = (key: string) => {
    const state = get().states[key];
    const project = get().project;
    if (!state || state.running || state.queue.length === 0 || !project) return;
    const [next, ...rest] = state.queue;
    const settings = useSettings.getState().agents;
    const prompt = composePrompt(next.text, next.context);
    const startedAt = Date.now();
    patchSession(key, (current) => ({
      queue: rest,
      error: null,
      running: { turnId: next.turnId, startedAt, prompt: next.text, context: next.context, cancelling: false },
      items: [...current.items, { kind: "user" as const, id: newId("user"), turnId: next.turnId, text: next.text, context: next.context, at: startedAt }].slice(-ITEM_LIMIT),
    }));
    void sendAgentPrompt({
      turnId: next.turnId,
      project,
      agent: state.agent,
      session: state.name,
      recordId: state.recordId,
      prompt,
      permissionMode: settings.permissionMode,
      policyJson: settings.policyJson,
      policyOverride: next.policyOverride,
      model: settings.models[state.agent]?.trim() || null,
      timeoutSecs: settings.timeoutSecs,
    })
      .then((result) => finish(key, result, next, startedAt))
      .catch((caught) =>
        finish(
          key,
          { turnId: next.turnId, status: "error", code: null, stopReason: null, recordId: null, message: messageOf(caught), stderr: "", argv: [] },
          next,
          startedAt,
        ),
      );
  };

  const finish = (key: string, result: TurnResult, turn: Queued, startedAt: number) => {
    if (!get().states[key]) return;
    patchSession(key, (state) => ({
      running: state.running?.turnId === result.turnId ? null : state.running,
      recordId: result.recordId ?? state.recordId,
      items: [
        ...state.items,
        { kind: "result" as const, id: newId("result"), turnId: result.turnId, result, prompt: turn.text, context: turn.context, durationMs: Date.now() - startedAt },
      ].slice(-ITEM_LIMIT),
    }));
    if (result.status !== "done" && result.status !== "cancelled") {
      patchSession(key, () => ({ error: result.message ?? `The agent stopped (${result.status}).` }));
    }
    void get().refreshSessions();
    runNext(key);
  };

  return {
    project: null,
    runtime: null,
    runtimeLoading: false,
    sessions: [],
    sessionsLoading: false,
    active: { agent: "codex", name: DEFAULT_SESSION },
    states: {},
    context: [],
    changed: {},
    logs: {},
    setProject: (project) => {
      if (project === get().project) return;
      if (!project) {
        set({ project: null, sessions: [], states: {}, context: [], changed: {}, logs: {} });
        return;
      }
      const active = savedActive(project);
      set({ project, active, sessions: [], states: {}, context: [], changed: {}, logs: {} });
      ensureState(active.agent, active.name);
      void get().refreshSessions();
      void loadHistory(active.agent, active.name);
    },
    refreshRuntime: async () => {
      set({ runtimeLoading: true });
      try {
        set({ runtime: await agentRuntimeStatus() });
      } catch (caught) {
        set({
          runtime: { ready: false, acpxPath: null, acpxVersion: null, viaNpx: false, nodePath: null, nodeVersion: null, builtinAgents: [], message: messageOf(caught) },
        });
      } finally {
        set({ runtimeLoading: false });
      }
    },
    refreshSessions: async () => {
      const project = get().project;
      if (!project || !get().runtime?.ready) return;
      const agent = get().active.agent;
      set({ sessionsLoading: true });
      try {
        const sessions = await agentSessions(project, agent);
        if (get().project === project && get().active.agent === agent) set({ sessions });
      } catch {
        if (get().project === project) set({ sessions: [] });
      } finally {
        set({ sessionsLoading: false });
      }
    },
    select: (agent, name) => {
      const project = get().project;
      const previousAgent = get().active.agent;
      set({ active: { agent, name } });
      ensureState(agent, name);
      if (project) writeState(`agent:${project}`, { agent, name });
      void loadHistory(agent, name);
      if (agent !== previousAgent) void get().refreshSessions();
    },
    createSession: async (agent, name) => {
      const project = get().project;
      if (!project) return;
      const sessionName = name?.trim() || `chat-${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "")}`;
      const key = ensureState(agent, sessionName);
      get().select(agent, sessionName);
      try {
        const record = name ? await ensureAgentSession(project, agent, sessionName) : await newAgentSession(project, agent, sessionName);
        patchSession(key, () => ({ recordId: record.recordId, historyLoaded: true }));
        await get().refreshSessions();
      } catch (caught) {
        patchSession(key, () => ({ error: messageOf(caught) }));
      }
    },
    closeSession: async (agent, name) => {
      const project = get().project;
      if (!project) return;
      try {
        await closeAgentSession(project, agent, name);
      } catch (caught) {
        const key = sessionKey(agent, name);
        if (get().states[key]) patchSession(key, () => ({ error: messageOf(caught) }));
        return;
      }
      const states = { ...get().states };
      delete states[sessionKey(agent, name)];
      set({ states });
      if (get().active.agent === agent && get().active.name === name) {
        get().select(agent, DEFAULT_SESSION);
      }
      await get().refreshSessions();
    },
    send: (text, options = {}) => {
      const trimmed = text.trim();
      if (!trimmed || !get().project) return;
      const { agent, name } = get().active;
      const key = ensureState(agent, name);
      const context = options.context ?? get().context;
      const turnId = newId("turn");
      patchSession(key, (state) => ({ queue: [...state.queue, { turnId, text: trimmed, context, policyOverride: options.policyOverride ?? null }] }));
      if (!options.context) set({ context: [] });
      runNext(key);
    },
    cancel: async () => {
      const project = get().project;
      const { agent, name } = get().active;
      const key = sessionKey(agent, name);
      const running = get().states[key]?.running;
      if (!project || !running) return;
      patchSession(key, (state) => ({ running: state.running ? { ...state.running, cancelling: true } : null }));
      try {
        await cancelAgentTurn(project, agent, name, running.turnId);
      } catch (caught) {
        patchSession(key, () => ({ error: messageOf(caught) }));
      }
    },
    removeQueued: (turnId) => {
      const key = sessionKey(get().active.agent, get().active.name);
      patchSession(key, (state) => ({ queue: state.queue.filter((item) => item.turnId !== turnId) }));
    },
    addContext: (context) => {
      const duplicate = get().context.some(
        (item) => item.path === context.path && item.startLine === context.startLine && item.endLine === context.endLine && item.text === context.text,
      );
      if (!duplicate) set({ context: [...get().context, { ...context, id: newId("ctx") }] });
    },
    removeContext: (id) => set({ context: get().context.filter((item) => item.id !== id) }),
    clearContext: () => set({ context: [] }),
    clearTranscript: () => {
      const key = sessionKey(get().active.agent, get().active.name);
      patchSession(key, () => ({ items: [], error: null }));
    },
    setModel: async (model) => {
      const project = get().project;
      const { agent, name } = get().active;
      const settings = useSettings.getState().agents;
      await useSettings.getState().saveAgents({ ...settings, models: { ...settings.models, [agent]: model } });
      if (!project || !model.trim()) return;
      try {
        await setAgentModel(project, agent, name, model.trim());
      } catch {
        // The model applies to the next prompt through --model even when the live session refuses it.
      }
    },
    setMode: async (mode) => {
      const project = get().project;
      const { agent, name } = get().active;
      const key = ensureState(agent, name);
      if (!project) return;
      try {
        await setAgentMode(project, agent, name, mode);
        patchSession(key, () => ({ mode, error: null }));
      } catch (caught) {
        patchSession(key, () => ({ error: messageOf(caught) }));
      }
    },
    clearChanged: (path) => {
      if (!path) {
        set({ changed: {} });
        return;
      }
      const changed = { ...get().changed };
      delete changed[path];
      set({ changed });
    },
    applyEvents: (events) => {
      if (events.length === 0) return;
      const states = { ...get().states };
      const project = get().project;
      const changed = { ...get().changed };
      let touched = false;
      for (const event of events) {
        const owner = turnIdFor(states, event.turnId);
        if (!owner) continue;
        const items = applyUpdate(owner.items, event.turnId, event);
        if (items !== owner.items) {
          states[owner.key] = { ...owner, items: items.length > ITEM_LIMIT ? items.slice(-ITEM_LIMIT) : items };
          const update = event.message.params?.update;
          if (project && update && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")) {
            const toolId = (update as { toolCallId: string }).toolCallId;
            const tool = items.find((item): item is ToolItem => item.kind === "tool" && item.id === toolId);
            if (tool && tool.status === "completed") {
              for (const path of editedPaths(tool)) {
                const relative = relativeTo(project, path) ?? (path.includes(":") || path.startsWith("/") ? null : path.replaceAll("\\", "/"));
                if (relative) {
                  changed[relative] = Date.now();
                  touched = true;
                }
              }
            }
          }
        }
      }
      set(touched ? { states, changed } : { states });
    },
    applyLogs: (logs) => {
      if (logs.length === 0) return;
      const next = { ...get().logs };
      for (const log of logs) {
        const list = next[log.turnId] ?? [];
        next[log.turnId] = [...list, log].slice(-LOG_LIMIT);
      }
      set({ logs: next });
    },
    clearLogs: () => set({ logs: {} }),
  };
});

export function useActiveSession() {
  return useAgents((state) => state.states[sessionKey(state.active.agent, state.active.name)] ?? null);
}

export function isRunning(state: SessionState | null) {
  return Boolean(state?.running);
}

export const TURN_LABELS: Record<TurnStatus, string> = {
  done: "Done",
  error: "Failed",
  usage: "Invalid command",
  timeout: "Timed out",
  noSession: "No session",
  permissionDenied: "Permission denied",
  cancelled: "Cancelled",
};

/** Listens to acpx events once and applies them in animation-frame batches. */
export function startAgentEventPump() {
  let events: AgentEvent[] = [];
  let logs: AgentLog[] = [];
  let frame = 0;
  const flush = () => {
    frame = 0;
    const nextEvents = events;
    const nextLogs = logs;
    events = [];
    logs = [];
    useAgents.getState().applyEvents(nextEvents);
    useAgents.getState().applyLogs(nextLogs);
  };
  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(flush);
  };
  const unlistenEvent = listen<AgentEvent>("agent-event", (event) => {
    events.push(event.payload);
    schedule();
  });
  const unlistenLog = listen<AgentLog>("agent-log", (event) => {
    logs.push(event.payload);
    schedule();
  });
  return () => {
    if (frame) window.cancelAnimationFrame(frame);
    void unlistenEvent.then((stop) => stop());
    void unlistenLog.then((stop) => stop());
  };
}
