import type { AiChatModel, AiChatSettings } from "../../../types/git";

export function hiddenAiChatModels(settings: Pick<AiChatSettings, "hiddenModels" | "provider">, provider = settings.provider) {
  return settings.hiddenModels?.[provider] ?? [];
}

export function shownAiChatModels(models: readonly AiChatModel[], hidden: readonly string[] | undefined) {
  if (!hidden?.length) return [...models];
  const hiddenSet = new Set(hidden);
  return models.filter((item) => !hiddenSet.has(item.id));
}

export function chosenAiChatModel(
  models: readonly AiChatModel[],
  hidden: readonly string[] | undefined,
  selected: string,
) {
  const shown = shownAiChatModels(models, hidden);
  if (selected && shown.some((item) => item.id === selected)) return selected;
  if (selected && shown.length === 0 && models.length === 0) return selected;
  return shown[0]?.id || selected || models[0]?.id || "";
}

export function aiChatModelDomId(provider: string, id: string) {
  return `ai-chat-settings-model-${provider}-${encodeURIComponent(id).replaceAll("%", "_")}`;
}
