import type { AiChatAttachment, AiChatModel, AiChatSettings, ChatTabOptions } from "../../../types/git";

// Match ai_chat::image_mime. Selections and folder listings travel as text.
export function chatHasImages(attachments: readonly AiChatAttachment[], project = "") {
  const image = /\.(?:png|jpe?g|gif|webp|bmp|avif|ico|heic|heif)$/i;
  return (project.startsWith("standalone:") && image.test(project)) ||
    attachments.some(item => !item.folder && !item.selection?.trim() && image.test(item.path));
}

export function hiddenAiChatModels(settings: Pick<AiChatSettings, "hiddenModels" | "provider">, provider = settings.provider) {
  return settings.hiddenModels?.[provider] ?? [];
}

type Ignored = (id: string) => boolean;

export function shownAiChatModels<T extends { id: string }>(models: readonly T[], hidden: readonly string[] | undefined, ignored?: Ignored) {
  const hiddenSet = new Set(hidden);
  return models.filter(item => !hiddenSet.has(item.id) && !ignored?.(item.id));
}

export function chosenAiChatModel(
  models: readonly AiChatModel[],
  hidden: readonly string[] | undefined,
  selected: string,
  ignored?: Ignored,
) {
  const shown = shownAiChatModels(models, hidden, ignored);
  if (selected && shown.some((item) => item.id === selected)) return selected;
  return shown[0]?.id || (hidden?.includes(selected) || ignored?.(selected) ? "" : selected);
}

// A tab may contain a custom gateway ID that isn't in the catalog. Only the
// global fallback needs to be resolved against the available models.
export function chatTabSelection(
  settings: AiChatSettings, models: readonly AiChatModel[], options: ChatTabOptions = {}, savedModel: string | undefined, ignored: Ignored,
) {
  const selected = options.model ?? savedModel;
  return {
    // Never silently reroute an explicitly selected tab (including an Arena entry).
    model: selected ? (ignored(selected) ? "" : selected)
      : chosenAiChatModel(models, hiddenAiChatModels(settings, "vercel"), settings.models.vercel || "", ignored),
    thinking: options.thinking ?? settings.thinking ?? "",
    fast: options.fast ?? settings.fast,
  };
}

export function aiChatModelDomId(provider: string, id: string) {
  return `ai-chat-settings-model-${provider}-${encodeURIComponent(id).replaceAll("%", "_")}`;
}
