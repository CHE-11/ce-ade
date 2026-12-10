import type { ThinkingMode } from "../../../types/git";

export const THINKING_LEVELS: { id: ThinkingMode; label: string }[] = [
  { id: "none", label: "None" },
  { id: "minimal", label: "Minimal" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra high" },
  { id: "max", label: "Max" },
];

const THINKING_IDS = new Set<string>(THINKING_LEVELS.map((level) => level.id));

export function isThinkingLevel(value: string): value is ThinkingMode {
  return THINKING_IDS.has(value);
}

/** Built-in acpx agents. Used when the runtime list has not arrived yet. */
export const BUILTIN_AGENTS = ["codex", "claude", "gemini", "copilot", "cursor", "opencode", "pi", "openclaw"];

/** Known agents in the saved menu order. Names missing from the order stay at the end, in their original order. */
export function orderAgents(known: readonly string[], order: readonly string[] | null | undefined) {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const name of known) {
    const key = name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
  }
  if (!order?.length) return unique;
  const rank = new Map<string, number>();
  for (const [index, name] of order.entries()) {
    const key = name.trim().toLowerCase();
    if (key && !rank.has(key)) rank.set(key, index);
  }
  return unique
    .map((name, index) => ({ name, index, rank: rank.get(name.toLowerCase()) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.name);
}

/** Agents the editor menu offers. A missing list means every known agent, in `order` when one is saved. */
export function selectableAgents(known: readonly string[], enabledAgents: readonly string[] | null | undefined, order?: readonly string[] | null) {
  const unique = orderAgents(known, order);
  if (enabledAgents == null) return unique;
  const allowed = new Set(enabledAgents.map((name) => name.toLowerCase()));
  return unique.filter((name) => allowed.has(name.toLowerCase()));
}

/** Output price per million tokens, used to color a model. */
export function priceTone(outputPerMillion: number) {
  if (outputPerMillion <= 2) return "emerald" as const;
  if (outputPerMillion <= 10) return "sky" as const;
  if (outputPerMillion <= 30) return "amber" as const;
  return "rose" as const;
}

export function tokenPrice(value: number) {
  if (!Number.isFinite(value)) return "";
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : value >= 1 ? 2 : 3;
  const text = value.toFixed(digits).replace(/\.?0+$/, "");
  return `$${text}`;
}
