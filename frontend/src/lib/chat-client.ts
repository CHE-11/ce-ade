import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AiChatComplete,
  AiChatConversation,
  AiChatEvent,
  AiChatGatewayChunk,
  AiChatGatewayFetch,
  AiChatGatewayStart,
  AiChatModel,
  AiChatPrepared,
  AiChatProvider,
  AiChatSend,
  AiChatStatus,
  AiChatSummary,
} from "../../../types/git";

export function aiChatStatus() {
  return invoke<AiChatStatus>("ai_chat_status");
}

export function saveAiChatKey(provider: AiChatProvider, key: string) {
  return invoke<void>("save_ai_chat_key", { provider, key });
}

export function clearAiChatKey(provider: AiChatProvider) {
  return invoke<void>("clear_ai_chat_key", { provider });
}

export function testAiChatKey(
  provider: AiChatProvider,
  key = "",
  options?: { cloudflareAccountId?: string; requestyRegion?: string; litellmBaseUrl?: string },
) {
  return invoke<string>("test_ai_chat_key", {
    provider,
    key,
    cloudflareAccountId: options?.cloudflareAccountId,
    requestyRegion: options?.requestyRegion,
    litellmBaseUrl: options?.litellmBaseUrl,
  });
}

export function aiChatModels(provider?: AiChatProvider) {
  return invoke<AiChatModel[]>("ai_chat_models", provider ? { provider } : {});
}

export function aiChatGatewayKey() {
  return invoke<string>("ai_chat_gateway_key");
}

export function aiChatGatewayStart(request: AiChatGatewayFetch) {
  return invoke<AiChatGatewayStart>("ai_chat_gateway_start", { request });
}

export function aiChatGatewayAbort(id: string) {
  return invoke<void>("ai_chat_gateway_abort", { id });
}

export function listenAiChatGatewayChunks(handler: (event: AiChatGatewayChunk) => void): Promise<UnlistenFn> {
  return listen<AiChatGatewayChunk>("ai-chat-gateway-chunk", (event) => handler(event.payload));
}

export function aiChatSend(request: AiChatSend) {
  return invoke<AiChatPrepared>("ai_chat_send", { request });
}

export function aiChatComplete(request: AiChatComplete) {
  return invoke<void>("ai_chat_complete", { request });
}

export function aiChatCancel(turnId: string) {
  return invoke<void>("ai_chat_cancel", { turnId });
}

export function aiChatList(project: string) {
  return invoke<AiChatSummary[]>("ai_chat_list", { project });
}

export function aiChatLoad(id: string) {
  return invoke<AiChatConversation>("ai_chat_load", { id });
}

export function aiChatSave(conversation: AiChatConversation) {
  return invoke<AiChatConversation>("ai_chat_save", { conversation });
}

export function aiChatDelete(id: string) {
  return invoke<void>("ai_chat_delete", { id });
}

export function aiChatRename(id: string, title: string) {
  return invoke<AiChatConversation>("ai_chat_rename", { id, title });
}

export function aiChatMarkRead(id: string) {
  return invoke<void>("ai_chat_mark_read", { id });
}

export function aiChatWatch() {
  return invoke<void>("ai_chat_watch");
}

export function aiChatUnwatch() {
  return invoke<void>("ai_chat_unwatch");
}

export function listenAiChatEvents(handler: (event: AiChatEvent) => void): Promise<UnlistenFn> {
  return listen<AiChatEvent>("ai-chat-event", (event) => handler(event.payload));
}

export function listenAiChatChanged(handler: () => void): Promise<UnlistenFn> {
  return listen("ai-chat-changed", () => handler());
}
