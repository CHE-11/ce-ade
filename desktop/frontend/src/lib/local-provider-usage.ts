import type { ChatStats, TurnStats } from "../../../types/agents";

export type Period = "Today" | "Last 7 days" | "This month";

export function localTurns(entries: [string, unknown][], names: readonly string[], period: Period,
  read: (value: unknown) => ChatStats | null, now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === "Last 7 days") start.setDate(start.getDate() - 6);
  if (period === "This month") start.setDate(1);
  const groups = new Map(names.map(name => [name, [] as TurnStats[]]));
  const seen = new Set<string>();
  for (const [project, chats] of entries) {
    if (!chats || typeof chats !== "object") continue;
    for (const raw of Object.values(chats)) {
      const chat = read(raw);
      if (!chat) continue;
      const turns = groups.get(chat.agent.toLowerCase());
      if (!turns) continue;
      for (const turn of chat.turns) {
        if (!turn.status || turn.startedAt < +start || turn.startedAt > +now) continue;
        const key = JSON.stringify([project, chat.agent, chat.session, turn.turnId]);
        if (seen.has(key)) continue;
        seen.add(key);
        turns.push(turn);
      }
    }
  }
  return groups;
}

/** Cached and reasoning tokens may already be included in the provider total. */
export function reportedTokens(turns: readonly TurnStats[]) {
  let total: number | null = null;
  for (const { usage } of turns) {
    const count = usage.total ?? (usage.input != null && usage.output != null ? usage.input + usage.output : null);
    if (count != null) total = (total ?? 0) + count;
  }
  return total;
}

export function currencies(turns: TurnStats[]) {
  return new Set(turns.flatMap(turn => turn.cost ? [turn.cost.currency] : []));
}
