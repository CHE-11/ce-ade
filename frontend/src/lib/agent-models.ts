import type { AdvertisedModel, AgentModelQuote, AgentSettings, SessionModelCatalog, ThinkingMode } from "../../../types/git";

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

/** The model's saved level, then the agent's. `null` leaves thinking to the agent. */
export function defaultThinking(settings: Pick<AgentSettings, "thinking" | "modelThinking">, agent: string, model: string): ThinkingMode | null {
  const id = model.trim();
  const forModel = id ? settings.modelThinking?.[agent]?.[id] : undefined;
  if (forModel && isThinkingLevel(forModel)) return forModel;
  const forAgent = settings.thinking?.[agent];
  return forAgent && isThinkingLevel(forAgent) ? forAgent : null;
}

/** Built-in acpx agents. Used when the runtime list has not arrived yet. */
export const BUILTIN_AGENTS = ["codex", "claude", "gemini", "copilot", "cursor", "opencode", "pi", "openclaw", "antigravity", "grok-build"];

const BUILTIN_AGENT_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  copilot: "GitHub Copilot",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
  openclaw: "OpenClaw",
  antigravity: "Antigravity",
  "grok-build": "Grok Build",
};

/** Display name for a built-in agent. Custom labels stay with the caller. */
export function builtinAgentLabel(name: string) {
  const key = name.trim().toLowerCase();
  if (key.startsWith("freehand-wsl-")) return `Microsoft FreeHand (${name.slice(13)})`;
  return BUILTIN_AGENT_LABELS[key] ?? name;
}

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

/** A missing list means every agent, matching a settings file that has no enabled list. */
export function agentEnabled(name: string, enabledAgents: readonly string[] | null | undefined) {
  if (enabledAgents == null) return true;
  const key = name.trim().toLowerCase();
  return key.length > 0 && enabledAgents.some((item) => item.trim().toLowerCase() === key);
}

/** Agents the editor menu offers. A missing list means every known agent, in `order` when one is saved. */
export function selectableAgents(known: readonly string[], enabledAgents: readonly string[] | null | undefined, order?: readonly string[] | null) {
  const unique = orderAgents(known, order);
  if (enabledAgents == null) return unique;
  return unique.filter((name) => agentEnabled(name, enabledAgents));
}

/** Both Settings and chat pickers use the provider-wide catalog. */
export function advertisedModelsFor(rows: readonly SessionModelCatalog[], agent: string): AdvertisedModel[] | null {
  const mine = rows.filter((row) => row.agent.toLowerCase() === agent.trim().toLowerCase());
  if (agent.trim().toLowerCase() === "codex") {
    const probe = mine.find((row) => row.session === "ce-ade-models" && !row.cwd);
    return probe?.models ?? null;
  }
  if (mine.length === 0) return null;
  const seen = new Set<string>();
  const models: AdvertisedModel[] = [];
  for (const row of mine) {
    for (const model of row.models) {
      const id = model.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id, name: model.name.trim() || id });
    }
  }
  return models;
}

/** Keeps catalog prices for advertised ids and appends advertised models the catalog does not know. */
export function quotesForAdvertised(catalog: readonly AgentModelQuote[], advertised: readonly AdvertisedModel[] | null): AgentModelQuote[] {
  if (!advertised) return [...catalog];
  const byId = new Map(catalog.map((model) => [model.id, model]));
  return advertised.map(
    (model) => byId.get(model.id) ?? { id: model.id, name: model.name || model.id, inputPerMillion: Number.NaN, outputPerMillion: Number.NaN },
  );
}

export function providerModels(agent: string, defaultModelId: string, catalog: readonly AgentModelQuote[], advertised: readonly SessionModelCatalog[] | null) {
  const accessible = advertised && advertisedModelsFor(advertised, agent);
  const quotes = agent === "codex" && accessible == null ? [] : quotesForAdvertised(catalog, accessible);
  const rows = agent !== "codex" && defaultModelId && !quotes.some(model => model.id === defaultModelId)
    ? [...quotes, { id: defaultModelId, name: defaultModelId, inputPerMillion: Number.NaN, outputPerMillion: Number.NaN }]
    : quotes;
  return { rows, quotes, accessible, defaultModelId };
}

export function composerModels(provider: ReturnType<typeof providerModels>, hiddenIds: readonly string[] = []) {
  const hidden = new Set(hiddenIds);
  const catalog = provider.rows.filter(model => !hidden.has(model.id));
  // Keep saved choices during discovery. An authoritative provider response can retire them.
  const discovering = !provider.accessible && provider.quotes.length === 0;
  const allowed = (id: string) => !hidden.has(id) && (discovering || catalog.some(model => model.id === id));
  const fallback = allowed(provider.defaultModelId) ? provider.defaultModelId : "";
  return { catalog, resolve: (id: string) => !id || allowed(id) ? id : fallback };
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
