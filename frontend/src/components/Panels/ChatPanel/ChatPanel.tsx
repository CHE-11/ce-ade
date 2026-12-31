import { createContext, useContext, type ReactNode } from "react";
import { Files, MessagesSquare, Settings } from "lucide-react";
import { cn } from "@/lib/cn";
import { useEditor } from "@/lib/stores/editor";
import { closeAgentFile } from "@/lib/standalone";

export const LOCAL_CHAT = "local-workspace";

export function openLocalChat() {
  closeAgentFile();
  useEditor.getState().openApiChat(LOCAL_CHAT, "File chat");
}

export const ChatWorkspaceContext = createContext<{
  history: ReactNode;
  files: ReactNode;
  showFiles: boolean;
  toggleFiles: () => void;
  settings: () => void;
  newChat: (group?: string) => void;
  local: boolean;
  renderTab: (key: string) => ReactNode;
} | null>(null);

export function ChatPanel() {
  const chat = useContext(ChatWorkspaceContext);
  if (!chat) return null;
  const Icon = chat.showFiles ? MessagesSquare : Files;
  const label = chat.showFiles ? "Show chat history" : "Show chat files";
  const button = "rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500";
  return (
    <section id="chat-panel" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header id="chat-panel-header" className="flex h-10 shrink-0 items-center gap-1 border-b border-zinc-800 px-2">
        <h2 id="chat-panel-title" className="min-w-0 flex-1 truncate pl-1 text-xs font-medium">{chat.showFiles ? "Chat files" : "Chat"}</h2>
        {chat.local && <button id="chat-switch-local" type="button" className={cn(button, "text-xs")} onClick={openLocalChat}>File chat</button>}
        <button id="chat-toggle-files" type="button" title={label} aria-label={label} className={button} onClick={chat.toggleFiles}>
          <Icon id="chat-files-icon" size={15} />
        </button>
        <button id="chat-panel-settings" type="button" title="AI Chat settings" aria-label="AI Chat settings" className={button} onClick={chat.settings}>
          <Settings id="chat-panel-settings-icon" size={15} />
        </button>
      </header>
      {chat.showFiles ? chat.files : chat.history}
    </section>
  );
}

export function ChatEditorTab({ chatKey }: { chatKey: string }) {
  return useContext(ChatWorkspaceContext)?.renderTab(chatKey) ?? null;
}
