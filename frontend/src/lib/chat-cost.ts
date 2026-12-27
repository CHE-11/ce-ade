import type { ChatCost, TokenUsage, TurnStats } from "../../../types/agents";
import type { AgentModelQuote } from "../../../types/git";

export type DisplayCost = ChatCost & { estimated?: boolean; partial?: boolean };
export type PricedTurn = TurnStats & { cost: DisplayCost | null };

// Rates are USD per million tokens. Sum in microdollars before converting to USD.
function microdollars(tokens: number, rate: number | undefined) {
  if (tokens === 0) return 0;
  if (rate == null || !Number.isFinite(rate) || rate < 0) return null;
  return tokens * rate;
}

function estimate(agent: string, usage: TokenUsage, quote: AgentModelQuote) {
  const { input, output, total } = usage;
  if (input == null || output == null) return null;
  const read = usage.cachedRead ?? 0;
  const write = usage.cachedWrite ?? 0;
  // Codex includes cache hits in input. Other adapters can report separate buckets.
  // Use the reported total when it disambiguates the two conventions.
  const included = total === input + output ||
    (agent === "codex" && total !== input + output + read + write);
  const fresh = included ? input - read - write : input;
  if (fresh < 0) return null;
  // Some adapters report reasoning separately. Only add it when the total confirms it.
  const thought = usage.thought ?? 0;
  const generated = total === fresh + read + write + output + thought ? output + thought : output;
  const inputCost = microdollars(fresh, quote.inputPerMillion);
  const outputCost = microdollars(generated, quote.outputPerMillion);
  const readCost = microdollars(read, quote.cacheReadPerMillion);
  const writeCost = microdollars(write, quote.cacheWritePerMillion);
  if (inputCost == null || outputCost == null || readCost == null || writeCost == null) return null;
  return { input: inputCost, output: outputCost, read: readCost, write: writeCost };
}

/** Price each turn at its own model's rates without persisting estimates as reported costs. */
export function priceChat(agent: string, turns: TurnStats[], session: ChatCost | null, quotes: AgentModelQuote[]) {
  const rates = new Map(quotes.map(quote => [quote.id, quote]));
  const breakdown = { input: 0, output: 0, read: 0, write: 0 };
  let estimates = 0;
  const priced: PricedTurn[] = turns.map(turn => {
    if (turn.cost || !turn.model) return turn;
    const quote = rates.get(turn.model);
    const parts = quote && estimate(agent, turn.usage, quote);
    if (!parts) return turn;
    estimates++;
    breakdown.input += parts.input / 1_000_000;
    breakdown.output += parts.output / 1_000_000;
    breakdown.read += parts.read / 1_000_000;
    breakdown.write += parts.write / 1_000_000;
    const amount = (parts.input + parts.output + parts.read + parts.write) / 1_000_000;
    return { ...turn, cost: { amount, currency: "USD", estimated: true } };
  });

  // A reported session amount already covers its turns, including any estimates.
  const currency = session?.currency ?? turns.find(turn => turn.cost)?.cost?.currency ?? "USD";
  const costs = priced.flatMap(turn => turn.cost?.currency === currency ? [turn.cost] : []);
  const total: DisplayCost | null = session ?? (costs.length ? {
    currency,
    amount: costs.reduce((sum, cost) => sum + cost.amount, 0),
    estimated: costs.some(cost => cost.estimated),
    partial: costs.length < turns.length,
  } : null);
  return { turns: priced, total, breakdown: estimates ? breakdown : null, estimates };
}
