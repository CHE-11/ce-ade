import type { AgentSettings, AiChatModel, SessionModelCatalog } from "../../../types/git";

// Priority processing is separate from Vercel's Fast routing.
// https://developers.openai.com/api/docs/pricing and https://vercel.com/docs/ai-gateway/models-and-providers/service-tiers
const priorityModels = new Set([
  "openai/gpt-5.5", "openai/gpt-5.4", "openai/gpt-5.4-mini",
  "openai/gpt-6.3-astra", "openai/gpt-6.2-sol", "openai/gpt-6.1-terra", "openai/gpt-6-luna",
  "google/gemini-3.5-flash-lite", "google/gemini-3.6-flash",
]);

// Documented base models also work while the catalog loads or on the SDK
// fallback, whose /config schema drops pricing.fast and tags.
// https://vercel.com/docs/ai-gateway/models-and-providers/fast-mode
const fastModels = new Set([
  "anthropic/claude-opus-4.6", "anthropic/claude-opus-4.7", "anthropic/claude-opus-4.8",
  "anthropic/claude-opus-5", "anthropic/claude-opus-5.5",
  "moonshotai/kimi-k2.7-code", "zai/glm-5.2", "zai/glm-5.3",
]);

export type GatewayMode = "fast" | "priority";

export function gatewayFast(model: string, models: readonly AiChatModel[]): GatewayMode | undefined {
  if (/-(fast|highspeed)$/.test(model)) return undefined;
  const entry = models.find(item => item.id === model);
  if (entry?.fast) return "fast";
  if (entry?.priority) return "priority";
  if (entry?.fast === false && entry.priority === false) return undefined;
  if (fastModels.has(model)) return "fast";
  return priorityModels.has(model) ? "priority" : undefined;
}

// An explicit variant already requests Fast. Only offer to switch it off if
// the picker contains a corresponding base model with verified Fast support.
export function gatewayFastBase(model: string, models: readonly AiChatModel[]) {
  const base = model.replace(/-(fast|highspeed)$/, "");
  return base !== model && models.some(item => item.id === base) && gatewayFast(base, models) === "fast"
    ? base : undefined;
}

export function gatewayTier(mode: GatewayMode | undefined) {
  if (mode === "fast") return { providerOptions: { gateway: { speed: "fast" } } };
  if (mode === "priority") return { providerOptions: { gateway: { serviceTier: "priority" } } };
  return {};
}

export function supportsFast(rows: SessionModelCatalog[] | null, agent: string, model: string) {
  return agent === "codex" && rows?.find(row => row.agent === agent && row.session === "ce-ade-models" && !row.cwd)
    ?.models.some(item => item.id === model && item.fast === true) === true;
}

export function agentFast(settings: Pick<AgentSettings, "modelFast">, agent: string, model: string, override?: boolean | null) {
  return override ?? (settings.modelFast?.[agent]?.[model.trim()] === true);
}
