import type { AgentPreset } from "../../../../types/git";
import type { Catalog, HostMode } from "../../../../../companion/src/lib/daemon";
import { BUILTIN_AGENTS, selectableAgents } from "../agent-models";

const MODES = ["agent", "ask"];

/** Every provider that ce-ade supports, in the user's order. The ones that the computer lacks say so. */
export function hostProviders(catalog: Pick<Catalog, "providers">, enabled: readonly string[] | null | undefined, order?: readonly string[] | null) {
  const known = selectableAgents(BUILTIN_AGENTS, enabled, order);
  return [...known, ...catalog.providers.filter(name => !known.includes(name))];
}

/** Why a preset of this computer cannot be used for a chat on another one. */
export function hostPresetProblem(preset: AgentPreset, catalog: Catalog, computer: string) {
  const { provider, model, thinking, mode } = preset;
  if (!catalog.providers.includes(provider)) return "Not installed on " + computer + ".";
  if (mode && !(catalog.modes ? MODES : ["agent"]).includes(mode === "plan" ? "ask" : mode)) return "This mode is unavailable on a paired computer.";
  const models = catalog.models?.[provider];
  // An empty list means that nobody asked the provider yet. The composer checks the choice before sending.
  if (model && models?.length && !models.includes(model)) return "This model is unavailable on " + computer + ".";
  const levels = catalog.efforts?.[provider]?.[model || catalog.defaultModels?.[provider] || ""];
  if (thinking && levels && !levels.includes(thinking)) return "Choose a supported thinking level.";
  return null;
}

export const presetMode = (preset: AgentPreset, current: HostMode) => preset.mode === "plan" ? "ask" : (preset.mode as HostMode | undefined) ?? current;
