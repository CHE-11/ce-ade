import { createContext, useContext, type ReactNode } from "react";
import { Files, MessagesSquare, Settings } from "lucide-react";
import type { ApiHistoryProps } from "./useApiHistory";
import { cn } from "@/lib/cn";
import { useEditor } from "@/lib/stores/editor";
import { closeAgentFile } from "@/lib/standalone";

export const LOCAL_CHAT = "local-workspace";

export function openLocalChat() {
  closeAgentFile();
  useEditor.getState().openApiChat(LOCAL_CHAT, "File chat");
}

export const ChatWorkspaceContext = createContext<{
  history: ApiHistoryProps;
  loading: ReactNode;
  refresh: () => void;
  namesOnly: boolean;
  setNamesOnly: (value: boolean) => void;
  files: ReactNode;
  showFiles: boolean;
  toggleFiles: () => void;
  settings: () => void;
  newChat: (group?: string) => void;
  local: boolean;
  renderTab: (key: string) => ReactNode;
} | null>(null);

export function ChatHistoryTools() {
  const chat = useContext(ChatWorkspaceContext);
  if (!chat) return null;
  const Icon = chat.showFiles ? MessagesSquare : Files;
  const label = chat.showFiles ? "Show AI History Panel" : "Show chat files";
  const button = "flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500";
  return (
    <>
      {chat.local && <button id="chat-switch-local" type="button" className={cn(button, "w-auto px-1 text-xs")} onClick={openLocalChat}>File chat</button>}
      <button id="chat-toggle-files" type="button" title={label} aria-label={label} className={button} onClick={chat.toggleFiles}>
        <Icon id="chat-files-icon" size={15} />
      </button>
      <button id="chat-panel-settings" type="button" title="AI Chat settings" aria-label="AI Chat settings" className={button} onClick={chat.settings}>
        <Settings id="chat-panel-settings-icon" size={15} />
      </button>
    </>
  );
}

export function ChatEditorTab({ chatKey }: { chatKey: string }) {
  return useContext(ChatWorkspaceContext)?.renderTab(chatKey) ?? null;
}
