import type { ChatStats, TurnStats } from "../../../../types/agents";

export type Measure = "turns" | "time" | "tokens" | "cost";
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

export type StatChat = {
  projectId: string;
  projectName: string;
  agent: string;
  session: string;
  turns: TurnStats[];
};

export type Slice = { id: string; label: string; value: number; turns: number };
export type ChatSlice = Slice & { projectId: string; projectName: string; agent: string; session: string };

export type Totals = {
  turns: number;
  done: number;
  stopped: number;
  failed: number;
  durationMs: number;
  tokens: number;
  /** Turns whose provider reported tokens or a cost. Without them a total would look complete when it is not. */
  tokenTurns: number;
  cost: number;
  costTurns: number;
  toolCalls: number;
  approvals: number;
};

export type DailyOutcome = { done: number; stopped: number; failed: number };

export type TokenBreakdown = {
  input: number;
  cachedRead: number;
  output: number;
  thought: number;
  total: number;
};

export type Efficiency = {
  completionRate: number;
  avgDurationMs: number;
  toolsPerTurn: number;
  approvalsPerTurn: number;
};

export type Insights = {
  /** Local midnights, oldest first. */
  days: number[];
  series: { agent: string; values: number[] }[];
  totals: Totals;
  /** The same number of days just before. `null` when saved turns do not reach back that far. */
  previous: Totals | null;
  projects: Slice[];
  models: Slice[];
  tools: Slice[];
  chats: ChatSlice[];
  /** Turns started, by weekday (Monday first) and hour. */
  hours: number[][];
  /** Daily turn outcome counts, aligned with `days`. */
  dailyOutcomes: DailyOutcome[];
  /** Token split across turns that reported component usage. */
  tokenBreakdown: TokenBreakdown;
  efficiency: Efficiency;
  currency: string;
};

/** Each chat keeps its last 200 turns. */
const TURN_LIMIT = 200;

type StatProject = { id: string; name: string; owner: string };

/** Joins saved stats with the project they belong to. `owner` is the key they are saved under. */
export function statChats(entries: readonly [string, unknown][], projects: readonly StatProject[], read: (raw: unknown) => ChatStats | null): StatChat[] {
  const owners = new Map(projects.map((project) => [project.owner, project]));
  return entries.flatMap(([key, chats]) => {
    if (!chats || typeof chats !== "object" || Array.isArray(chats)) return [];
    const owner = key.slice(key.indexOf(":") + 1);
    const project = owners.get(owner);
    const name = project?.name ?? (owner.includes("/") ? owner.split("/").filter(Boolean).at(-1) ?? owner : "Removed project");
    return Object.values(chats).flatMap((raw) => {
      const chat = read(raw);
      return chat?.turns.length
        ? [{ projectId: project?.id ?? owner, projectName: name, agent: chat.agent, session: chat.session, turns: chat.turns }] : [];
    });
  });
}

/** Local midnights for the last `count` days, ending today. Calendar math keeps them right across clock changes. */
export function dayStarts(count: number, now: Date) {
  return Array.from({ length: count }, (_, index) => +new Date(now.getFullYear(), now.getMonth(), now.getDate() - (count - 1 - index)));
}

export function turnTokens({ usage }: Pick<TurnStats, "usage">) {
  return usage.total ?? (usage.input !== null && usage.output !== null ? usage.input + usage.output : null);
}

function amount(turn: TurnStats, measure: Measure, currency: string) {
  if (measure === "turns") return 1;
  if (measure === "time") return turn.durationMs;
  if (measure === "tokens") return turnTokens(turn);
  return turn.cost?.currency === currency ? turn.cost.amount : null;
}

function totalsFor(turns: readonly TurnStats[], currency: string): Totals {
  const totals: Totals = { turns: 0, done: 0, stopped: 0, failed: 0, durationMs: 0, tokens: 0, tokenTurns: 0, cost: 0, costTurns: 0, toolCalls: 0, approvals: 0 };
  for (const turn of turns) {
    totals.turns += 1;
    if (turn.status === "done") totals.done += 1;
    else if (turn.status === "cancelled") totals.stopped += 1;
    else totals.failed += 1;
    totals.durationMs += turn.durationMs;
    totals.approvals += turn.permissionRequests;
    for (const calls of Object.values(turn.toolCalls)) totals.toolCalls += calls;
    const tokens = turnTokens(turn);
    if (tokens !== null) {
      totals.tokens += tokens;
      totals.tokenTurns += 1;
    }
    if (turn.cost?.currency === currency) {
      totals.cost += turn.cost.amount;
      totals.costTurns += 1;
    }
  }
  return totals;
}

/** Costs in different currencies cannot be added, so only the most used one is counted. */
function mainCurrency(turns: readonly TurnStats[]) {
  const uses = new Map<string, number>();
  for (const { cost } of turns) if (cost) uses.set(cost.currency, (uses.get(cost.currency) ?? 0) + 1);
  return [...uses].sort((left, right) => right[1] - left[1])[0]?.[0] ?? "USD";
}

function ranked<T extends Slice>(rows: Map<string, T>) {
  return [...rows.values()].filter((row) => row.value > 0)
    .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label));
}

export function buildInsights(chats: readonly StatChat[], period: number, measure: Measure, now: Date): Insights {
  const days = dayStarts(period, now);
  const [start] = days;
  const dayIndex = new Map(days.map((day, index) => [day, index]));
  const [before] = dayStarts(period * 2, now);
  const end = +now;
  const finished = chats.map((chat) => ({ chat, turns: chat.turns.filter((turn) => turn.status !== null && turn.startedAt <= end) }));
  const current = finished.flatMap(({ turns }) => turns.filter((turn) => turn.startedAt >= start));
  const earlier = finished.flatMap(({ turns }) => turns.filter((turn) => turn.startedAt >= before && turn.startedAt < start));
  const currency = mainCurrency(current);
  // A full chat may have dropped older turns. Comparing against what is left would invent a trend.
  const dropped = finished.some(({ turns }) => turns.length >= TURN_LIMIT && turns[0].startedAt > before);

  const series = new Map<string, number[]>();
  const projects = new Map<string, Slice>();
  const models = new Map<string, Slice>();
  const tools = new Map<string, Slice>();
  const chatRows = new Map<string, ChatSlice>();
  const hours = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const dailyOutcomes: DailyOutcome[] = days.map(() => ({ done: 0, stopped: 0, failed: 0 }));
  const tokenBreakdown: TokenBreakdown = { input: 0, cachedRead: 0, output: 0, thought: 0, total: 0 };
  const add = <T extends Slice>(rows: Map<string, T>, row: T) => {
    const known = rows.get(row.id);
    if (!known) rows.set(row.id, row);
    else {
      known.value += row.value;
      known.turns += row.turns;
    }
  };

  for (const { chat, turns } of finished) {
    for (const turn of turns) {
      if (turn.startedAt < start) continue;
      const at = new Date(turn.startedAt);
      hours[(at.getDay() + 6) % 7][at.getHours()] += 1;
      const dayIdx = dayIndex.get(new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime());
      if (dayIdx !== undefined) {
        if (turn.status === "done") dailyOutcomes[dayIdx].done += 1;
        else if (turn.status === "cancelled") dailyOutcomes[dayIdx].stopped += 1;
        else dailyOutcomes[dayIdx].failed += 1;
      }
      if (turn.usage.input) tokenBreakdown.input += turn.usage.input;
      if (turn.usage.cachedRead) tokenBreakdown.cachedRead += turn.usage.cachedRead;
      if (turn.usage.output) tokenBreakdown.output += turn.usage.output;
      if (turn.usage.thought) tokenBreakdown.thought += turn.usage.thought;
      for (const [kind, calls] of Object.entries(turn.toolCalls)) add(tools, { id: kind, label: kind, value: calls, turns: 1 });
      const value = amount(turn, measure, currency);
      if (value === null) continue;
      const day = dayIdx ?? dayIndex.get(at.setHours(0, 0, 0, 0))!;
      const values = series.get(chat.agent) ?? new Array<number>(days.length).fill(0);
      values[day] += value;
      series.set(chat.agent, values);
      const model = turn.model?.trim() || "Default model";
      add(projects, { id: chat.projectId, label: chat.projectName, value, turns: 1 });
      add(models, { id: model, label: model, value, turns: 1 });
      add(chatRows, {
        id: `${chat.projectId}\0${chat.agent}\0${chat.session}`, label: turn.prompt || chat.session, value, turns: 1,
        projectId: chat.projectId, projectName: chat.projectName, agent: chat.agent, session: chat.session,
      });
    }
  }

  tokenBreakdown.total = tokenBreakdown.input + tokenBreakdown.cachedRead + tokenBreakdown.output + tokenBreakdown.thought;
  const totals = totalsFor(current, currency);
  const efficiency: Efficiency = {
    completionRate: totals.turns ? Math.round((totals.done / totals.turns) * 100) : 0,
    avgDurationMs: totals.turns ? Math.round(totals.durationMs / totals.turns) : 0,
    toolsPerTurn: totals.turns ? Math.round((totals.toolCalls / totals.turns) * 10) / 10 : 0,
    approvalsPerTurn: totals.turns ? Math.round((totals.approvals / totals.turns) * 10) / 10 : 0,
  };

  return {
    days, hours, currency, dailyOutcomes, tokenBreakdown, efficiency,
    series: [...series].map(([agent, values]) => ({ agent, values })),
    totals,
    previous: earlier.length && !dropped ? totalsFor(earlier, currency) : null,
    projects: ranked(projects),
    models: ranked(models),
    tools: ranked(tools),
    chats: ranked(chatRows),
  };
}

const MINUTE = 60_000;
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240, 360, 720, 1440, 2880, 7200].map((minutes) => minutes * MINUTE);

/** Round axis values from zero to at least `max`, in about three steps. */
export function axisTicks(max: number, measure: Measure) {
  if (max <= 0) return [0, measure === "time" ? MINUTE : 1];
  const rough = max / 3;
  let step: number;
  if (measure === "time") {
    step = TIME_STEPS.find((size) => size >= rough) ?? Math.ceil(rough / TIME_STEPS.at(-1)!) * TIME_STEPS.at(-1)!;
  } else {
    const power = 10 ** Math.floor(Math.log10(rough));
    step = [1, 2, 5, 10].map((size) => size * power).find((size) => size >= rough) ?? 10 * power;
    if (measure !== "cost") step = Math.max(1, Math.round(step));
  }
  const ticks = [0];
  while (ticks.at(-1)! < max) ticks.push(step * ticks.length);
  return ticks;
}

/** Change against the days before, such as "+20%". Empty when there is nothing to compare with. */
export function changeLabel(current: number, previous: number | undefined) {
  if (!previous) return "";
  const change = Math.round(((current - previous) / previous) * 100);
  return change === 0 ? "No change" : `${change > 0 ? "+" : "−"}${Math.abs(change).toLocaleString()}%`;
}
