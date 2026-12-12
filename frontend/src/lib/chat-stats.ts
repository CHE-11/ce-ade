import type {
  AcpMessage,
  AcpToolLocation,
  AgentAttachment,
  ChatCost,
  ChatSource,
  ChatSourceKind,
  ChatStats,
  ContextWindow,
  TokenUsage,
  TurnStats,
} from "../../../types/agents";
import type { AgentContext } from "./agent-context";
import { relativeTo } from "./paths";
import type { ToolItem, TranscriptItem } from "./stores/agents";

export const TOKEN_FIELDS = ["input", "output", "total", "thought", "cachedRead", "cachedWrite"] as const;
export type TokenField = (typeof TOKEN_FIELDS)[number];

/** Keys adapters use for each count, in order of preference. */
const USAGE_KEYS: Record<TokenField, string[]> = {
  input: ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens", "input"],
  output: ["outputTokens", "output_tokens", "completionTokens", "completion_tokens", "output"],
  total: ["totalTokens", "total_tokens", "total"],
  thought: ["thoughtTokens", "thought_tokens", "reasoningTokens", "reasoning_tokens", "reasoningOutputTokens", "reasoning_output_tokens"],
  cachedRead: ["cachedReadTokens", "cached_read_tokens", "cacheReadInputTokens", "cache_read_input_tokens", "cachedInputTokens", "cached_input_tokens"],
  cachedWrite: ["cachedWriteTokens", "cached_write_tokens", "cacheCreationInputTokens", "cache_creation_input_tokens"],
};

export const SOURCE_KINDS: ChatSourceKind[] = ["context", "media", "read", "edit", "search", "web", "skill"];

export const SOURCE_LABELS: Record<ChatSourceKind, string> = {
  context: "Context",
  media: "Media",
  read: "Read",
  edit: "Edited",
  search: "Searched",
  web: "Web",
  skill: "Skills",
};

const SOURCES_PER_TURN = 120;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function emptyUsage(): TokenUsage {
  return { input: null, output: null, total: null, thought: null, cachedRead: null, cachedWrite: null };
}

export function hasUsage(usage: TokenUsage) {
  return TOKEN_FIELDS.some((field) => usage[field] !== null);
}

/** Reads token counts from any usage object. Returns `null` when it holds none. */
export function usageOf(raw: unknown): TokenUsage | null {
  const source = record(raw);
  if (!source) return null;
  const usage = emptyUsage();
  for (const field of TOKEN_FIELDS) {
    for (const key of USAGE_KEYS[field]) {
      const value = count(source[key]);
      if (value !== null) {
        usage[field] = value;
        break;
      }
    }
  }
  return hasUsage(usage) ? usage : null;
}

/** Fields the newer report carries replace the older ones. Missing fields keep what was already known. */
export function overlayUsage(base: TokenUsage, next: TokenUsage): TokenUsage {
  const merged = { ...base };
  for (const field of TOKEN_FIELDS) {
    if (next[field] !== null) merged[field] = next[field];
  }
  return merged;
}

export function costOf(raw: unknown): ChatCost | null {
  const direct = count(raw);
  if (direct !== null) return { amount: direct, currency: "USD" };
  const source = record(raw);
  if (!source) return null;
  const amount = count(source.amount) ?? count(source.value) ?? count(source.total);
  if (amount === null) return null;
  return { amount, currency: text(source.currency)?.toUpperCase() ?? "USD" };
}

function costIn(...sources: (Record<string, unknown> | null)[]) {
  for (const source of sources) {
    if (!source) continue;
    const cost = costOf(source.cost) ?? costOf(source.totalCostUsd) ?? costOf(source.total_cost_usd) ?? costOf(source.costUsd) ?? costOf(source.cost_usd);
    if (cost) return cost;
  }
  return null;
}

export type UsageSignal = {
  usage: TokenUsage | null;
  context: ContextWindow | null;
  /** Running session cost from `usage_update`. */
  sessionCost: ChatCost | null;
  /** Cost of this turn alone, from the prompt result. */
  turnCost: ChatCost | null;
};

/** Usage carried by one ACP message: a `usage_update` notification or the final prompt result. */
export function usageFromMessage(message: AcpMessage): UsageSignal | null {
  const update = record(message.params?.update);
  if (update && update.sessionUpdate === "usage_update") {
    const used = count(update.used);
    const size = count(update.size);
    const signal: UsageSignal = {
      usage: usageOf(update) ?? usageOf(update.usage),
      context: used !== null && size !== null && size > 0 ? { used, size } : null,
      sessionCost: costIn(update, record(update.usage)),
      turnCost: null,
    };
    return signal.usage || signal.context || signal.sessionCost ? signal : null;
  }
  const result = record(message.result);
  if (!result) return null;
  const meta = record(result._meta);
  const outerMeta = record(message._meta);
  const usage = usageOf(result.usage) ?? usageOf(meta?.usage) ?? usageOf(outerMeta?.usage) ?? usageOf(meta);
  const turnCost = costIn(result, record(result.usage), meta, record(meta?.usage), outerMeta);
  return usage || turnCost ? { usage, context: null, sessionCost: null, turnCost } : null;
}

/** Paths a tool call wrote, from diff content and edit-kind locations. */
export function editedPaths(item: ToolItem) {
  const paths = new Set<string>();
  for (const content of item.content) {
    if (content.type === "diff" && content.path) paths.add(content.path);
  }
  if (item.toolKind === "edit" || item.toolKind === "delete" || item.toolKind === "move") {
    for (const location of item.locations) paths.add(location.path);
  }
  return [...paths];
}

function shownPath(project: string | null, path: string) {
  if (!project) return path.replaceAll("\\", "/");
  return relativeTo(project, path) ?? path.replaceAll("\\", "/");
}

function firstText(input: Record<string, unknown> | null, keys: string[]) {
  if (!input) return null;
  for (const key of keys) {
    const value = text(input[key]);
    if (value) return value;
  }
  return null;
}

function isUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

/** Files, searches, and web addresses one tool call touched. */
export function sourcesFromTool(item: ToolItem, project: string | null): ChatSource[] {
  const sources: ChatSource[] = [];
  const input = record(item.rawInput);
  const edited = new Set<string>();
  for (const path of editedPaths(item)) {
    const shown = shownPath(project, path);
    edited.add(shown);
    sources.push({ kind: "edit", label: shown, path: shown, count: 1 });
  }
  const kind = item.toolKind;
  const url = firstText(input, ["url", "uri", "href"]);
  if (kind === "fetch" || (url && isUrl(url))) {
    if (url) sources.push({ kind: "web", label: url, url, count: 1 });
    else {
      const query = firstText(input, ["query", "q", "search", "prompt"]);
      if (query) sources.push({ kind: "web", label: query, count: 1 });
      else if (item.title) sources.push({ kind: "web", label: item.title, count: 1 });
    }
    return sources;
  }
  if (kind === "search") {
    const query = firstText(input, ["query", "pattern", "q", "regex", "glob", "search"]) ?? item.title;
    if (query) sources.push({ kind: "search", label: query, count: 1 });
    return sources;
  }
  if (kind === "read") {
    const inputPath = firstText(input, ["path", "file_path", "filePath", "file", "target_file"]);
    const locations: AcpToolLocation[] = item.locations.length > 0 ? item.locations : inputPath ? [{ path: inputPath }] : [];
    for (const location of locations) {
      const shown = shownPath(project, location.path);
      if (edited.has(shown)) continue;
      sources.push({ kind: "read", label: shown, path: shown, line: location.line ?? undefined, count: 1 });
    }
  }
  return sources;
}

/** What the user attached to a turn, plus skills injected into its prompt. */
export function sourcesFromTurn(context: AgentContext[], media: AgentAttachment[], skills: string[], project: string | null): ChatSource[] {
  const sources: ChatSource[] = [];
  for (const item of context) {
    if (item.page) {
      sources.push({ kind: "context", label: item.page.name || item.page.title || item.page.url, url: item.page.url, count: 1 });
      continue;
    }
    if (item.chat) {
      sources.push({ kind: "context", label: item.chat.title.trim() || item.chat.session, count: 1 });
      continue;
    }
    const path = item.folder ? `${item.path.replace(/\/+$/, "")}/` : item.path;
    const range = item.startLine ? `:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}` : "";
    sources.push({ kind: "context", label: `${path}${range}`, path: item.folder ? undefined : item.path, line: item.startLine ?? undefined, count: 1 });
  }
  for (const item of media) {
    const shown = shownPath(project, item.path);
    sources.push({ kind: "media", label: item.name || shown, path: shown, count: 1 });
  }
  for (const name of skills) {
    if (name.trim()) sources.push({ kind: "skill", label: name.trim(), count: 1 });
  }
  return sources;
}

function sourceId(source: ChatSource) {
  return `${source.kind}\0${source.url ?? source.path ?? source.label}`;
}

/** Joins lists of sources. Repeats of the same file, address, or query add to one entry's count. */
export function mergeSources(...lists: ChatSource[][]): ChatSource[] {
  const merged = new Map<string, ChatSource>();
  for (const list of lists) {
    for (const source of list) {
      const id = sourceId(source);
      const existing = merged.get(id);
      if (existing) existing.count += source.count;
      else merged.set(id, { ...source });
    }
  }
  return [...merged.values()];
}

export function capSources(sources: ChatSource[]) {
  return sources.length > SOURCES_PER_TURN ? sources.slice(0, SOURCES_PER_TURN) : sources;
}

/** Tool counts, permission prompts, and tool sources for one turn, read from its transcript items. */
export function toolStatsOf(items: TranscriptItem[], turnId: string, project: string | null) {
  const toolCalls: Record<string, number> = {};
  let permissionRequests = 0;
  const sources: ChatSource[][] = [];
  for (const item of items) {
    if (item.turnId !== turnId) continue;
    if (item.kind === "permission") permissionRequests += 1;
    if (item.kind !== "tool") continue;
    const kind = item.toolKind || "other";
    toolCalls[kind] = (toolCalls[kind] ?? 0) + 1;
    sources.push(sourcesFromTool(item, project));
  }
  return { toolCalls, permissionRequests, sources: mergeSources(...sources) };
}

export function sumUsage(list: TokenUsage[]): TokenUsage {
  const sum = emptyUsage();
  for (const usage of list) {
    for (const field of TOKEN_FIELDS) {
      const value = usage[field];
      if (value !== null) sum[field] = (sum[field] ?? 0) + value;
    }
  }
  return sum;
}

export function sumCost(list: (ChatCost | null)[]): ChatCost | null {
  let total: ChatCost | null = null;
  for (const cost of list) {
    if (!cost) continue;
    if (!total) total = { ...cost };
    else if (total.currency === cost.currency) total.amount += cost.amount;
  }
  return total;
}

export type StatsTotals = {
  turns: number;
  finished: number;
  done: number;
  cancelled: number;
  failed: number;
  running: number;
  usage: TokenUsage;
  cost: ChatCost | null;
  totalMs: number;
  averageMs: number;
  longestMs: number;
  toolCalls: Record<string, number>;
  toolCallCount: number;
  permissionRequests: number;
  sources: ChatSource[];
};

export function totalsOf(turns: TurnStats[], sessionCost: ChatCost | null = null): StatsTotals {
  const toolCalls: Record<string, number> = {};
  let done = 0;
  let cancelled = 0;
  let failed = 0;
  let running = 0;
  let totalMs = 0;
  let longestMs = 0;
  let permissionRequests = 0;
  for (const turn of turns) {
    if (turn.status === null) running += 1;
    else if (turn.status === "done") done += 1;
    else if (turn.status === "cancelled") cancelled += 1;
    else failed += 1;
    if (turn.status !== null) {
      totalMs += turn.durationMs;
      longestMs = Math.max(longestMs, turn.durationMs);
    }
    permissionRequests += turn.permissionRequests;
    for (const [kind, value] of Object.entries(turn.toolCalls)) toolCalls[kind] = (toolCalls[kind] ?? 0) + value;
  }
  const finished = turns.length - running;
  const turnCost = sumCost(turns.map((turn) => turn.cost));
  return {
    turns: turns.length,
    finished,
    done,
    cancelled,
    failed,
    running,
    usage: sumUsage(turns.map((turn) => turn.usage)),
    cost: sessionCost && (!turnCost || sessionCost.amount >= turnCost.amount) ? sessionCost : turnCost,
    totalMs,
    averageMs: finished > 0 ? totalMs / finished : 0,
    longestMs,
    toolCalls,
    toolCallCount: Object.values(toolCalls).reduce((sum, value) => sum + value, 0),
    permissionRequests,
    sources: mergeSources(...turns.map((turn) => turn.sources)),
  };
}

export function projectTotals(chats: ChatStats[]) {
  const totals = totalsOf(chats.flatMap((chat) => chat.turns));
  return { ...totals, chats: chats.length, cost: sumCost(chats.map((chat) => totalsOf(chat.turns, chat.cost).cost)) };
}

export function formatTokens(value: number | null) {
  if (value === null) return "—";
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(value < 10_000_000 ? 2 : 1)}M`;
}

export function formatExact(value: number | null) {
  return value === null ? "Not reported" : Math.round(value).toLocaleString();
}

export function formatCost(cost: ChatCost | null) {
  if (!cost) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cost.currency, minimumFractionDigits: 2, maximumFractionDigits: cost.amount < 1 ? 4 : 2 }).format(cost.amount);
  } catch {
    return `${cost.amount.toFixed(4)} ${cost.currency}`;
  }
}

export function formatDuration(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Maps a saved value onto the current shape. Missing or bad fields fall back to defaults. */
export function readChatStats(raw: unknown): ChatStats | null {
  const source = record(raw);
  if (!source) return null;
  const agent = text(source.agent);
  const session = text(source.session);
  if (!agent || !session) return null;
  const turns = Array.isArray(source.turns) ? source.turns.map(readTurn).filter((turn): turn is TurnStats => turn !== null) : [];
  const context = record(source.context);
  const used = count(context?.used);
  const size = count(context?.size);
  return {
    version: 1,
    agent,
    session,
    turns,
    context: used !== null && size !== null && size > 0 ? { used, size } : null,
    cost: costOf(source.cost),
    updatedAt: count(source.updatedAt) ?? 0,
  };
}

function readTurn(raw: unknown): TurnStats | null {
  const source = record(raw);
  const turnId = text(source?.turnId);
  if (!source || !turnId) return null;
  const status = text(source.status);
  const usage = record(source.usage);
  const toolCalls: Record<string, number> = {};
  for (const [kind, value] of Object.entries(record(source.toolCalls) ?? {})) {
    const n = count(value);
    if (n !== null) toolCalls[kind] = n;
  }
  const sources = Array.isArray(source.sources)
    ? source.sources.flatMap((item): ChatSource[] => {
        const entry = record(item);
        const kind = text(entry?.kind) as ChatSourceKind | null;
        const label = text(entry?.label);
        if (!entry || !kind || !SOURCE_KINDS.includes(kind) || !label) return [];
        return [{ kind, label, path: text(entry.path) ?? undefined, url: text(entry.url) ?? undefined, line: count(entry.line) ?? undefined, count: count(entry.count) ?? 1 }];
      })
    : [];
  return {
    turnId,
    startedAt: count(source.startedAt) ?? 0,
    durationMs: count(source.durationMs) ?? 0,
    // A turn saved while running never finished in this app.
    status: (status as TurnStats["status"]) ?? "cancelled",
    stopReason: text(source.stopReason),
    model: text(source.model),
    thinking: text(source.thinking),
    prompt: typeof source.prompt === "string" ? source.prompt : "",
    usage: {
      input: count(usage?.input),
      output: count(usage?.output),
      total: count(usage?.total),
      thought: count(usage?.thought),
      cachedRead: count(usage?.cachedRead),
      cachedWrite: count(usage?.cachedWrite),
    },
    cost: costOf(source.cost),
    toolCalls,
    permissionRequests: count(source.permissionRequests) ?? 0,
    sources,
  };
}

export function clipPrompt(prompt: string) {
  const flat = prompt.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 159).trimEnd()}…` : flat;
}
