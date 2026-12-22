import { Loader2, MessageSquarePlus, PanelLeftClose, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { useChatSession } from "./ChatModeSession";
import type { ResizableWidth } from "@/lib/use-resizable-width";
import { PaneResizer } from "../../PaneResizer";
import { PanelRows } from "../../PanelRows";

const rowHeight = "max(24px, 1.75rem)";

type Props = {
  sid: (id: string) => string;
  width: number;
  resizable: ResizableWidth;
  onCollapse: () => void;
};

export function ChatModeHistory({ sid, width, resizable, onCollapse }: Props) {
  const { useAiChat } = useChatSession();
  const history = useAiChat((state) => state.history);
  const refresh = useAiChat(state => state.refresh);
  const historyLoading = useAiChat((state) => state.historyLoading);
  const openingId = useAiChat((state) => state.openingId);
  const generatingId = useAiChat((state) => (state.phase !== "idle" ? state.turnConversationId ?? "" : ""));
  const active = useAiChat((state) => state.conversation?.id ?? "");
  const openConversation = useAiChat((state) => state.openConversation);
  const newConversation = useAiChat((state) => state.newConversation);
  const rename = useAiChat((state) => state.rename);
  const remove = useAiChat((state) => state.remove);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState("");

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return history;
    return history.filter((item) => item.title.toLowerCase().includes(needle) || item.model.toLowerCase().includes(needle));
  }, [history, query]);

  return (
    <aside
      id={sid("ai-chat-history")}
      style={{ width }}
      className={cn(
        "relative flex max-w-[70%] shrink-0 flex-col border-r border-zinc-800",
        "[@container(max-width:800px)]:absolute [@container(max-width:800px)]:inset-y-0 [@container(max-width:800px)]:left-0",
        "[@container(max-width:800px)]:z-40 [@container(max-width:800px)]:bg-zinc-950 [@container(max-width:800px)]:shadow-xl",
      )}
    >
      <div id={sid("ai-chat-history-tools")} className="flex items-center gap-1 px-2 py-1.5">
        <button id={sid("ai-chat-history-refresh")} type="button" disabled={historyLoading} onClick={() => void refresh(true)}
          title="Check the conversation folder for changes" className="text-xs text-zinc-400 hover:text-white">Refresh</button>
        <label id={sid("ai-chat-history-search-label")} className="flex min-w-0 flex-1 items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-1.5">
          <Search id={sid("ai-chat-history-search-icon")} size={12} className="text-zinc-500" />
          <input
            id={sid("ai-chat-history-search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search"
            className="min-w-0 flex-1 bg-transparent py-1 text-[11px] text-zinc-200 outline-none"
          />
        </label>
        <button id={sid("ai-chat-history-new")} type="button" title="New chat" onClick={newConversation} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          <MessageSquarePlus id={sid("ai-chat-history-new-icon")} size={14} />
        </button>
        <button
          id={sid("ai-chat-history-collapse")}
          type="button"
          title="Collapse history"
          aria-label="Collapse history"
          aria-expanded={true}
          aria-controls={sid("ai-chat-history")}
          onClick={onCollapse}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <PanelLeftClose id={sid("ai-chat-history-collapse-icon")} size={14} />
        </button>
      </div>
      <div id={sid("ai-chat-history-list")} data-panel-scroll="" className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {historyLoading ? (
          <div id={sid("ai-chat-history-loading")} className="flex items-center gap-2 px-2 py-3 text-[11px] text-zinc-500" role="status">
            <Loader2 id={sid("ai-chat-history-loading-icon")} size={12} className="animate-spin" />
            <span id={sid("ai-chat-history-loading-label")}>Loading chats…</span>
          </div>
        ) : null}
        {!historyLoading && shown.length === 0 ? (
          <p id={sid("ai-chat-history-empty")} className="px-2 py-3 text-[11px] text-zinc-500">{query.trim() ? "No chats match that search." : "No saved chats yet."}</p>
        ) : null}
        <PanelRows items={shown} height={rowHeight} pinned={editing === null ? -1 : shown.findIndex(item => item.id === editing)}>{item => (
          <div id={sid(`ai-chat-history-${item.id}`)} key={item.id} style={{ height: rowHeight }} className={cn("group flex items-center gap-1 rounded px-1.5", active === item.id ? "bg-zinc-800" : "hover:bg-zinc-900")}>
            {openingId === item.id || generatingId === item.id ? (
              <Loader2 id={sid(`ai-chat-history-${item.id}-busy`)} size={11} className="shrink-0 animate-spin text-sky-300" />
            ) : null}
            {editing === item.id ? (
              <input
                id={sid(`ai-chat-history-${item.id}-rename`)}
                value={title}
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
                onBlur={() => {
                  void rename(item.id, title);
                  setEditing(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void rename(item.id, title);
                    setEditing(null);
                  }
                  if (event.key === "Escape") setEditing(null);
                }}
                className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-100 outline-none"
              />
            ) : (
              <button
                id={sid(`ai-chat-history-${item.id}-open`)}
                type="button"
                onClick={() => void openConversation(item.id)}
                onDoubleClick={() => {
                  setEditing(item.id);
                  setTitle(item.title);
                }}
                className="min-w-0 flex-1 truncate text-left text-[11px] text-zinc-200"
                title={[item.title, item.sourceDevice, new Date(item.updatedAt).toLocaleString(), item.receivedBy?.length ? "Received by " + item.receivedBy.join(", ") : "Saved to folder"].filter(Boolean).join(" - ")}
              >
                {item.unread ? <span id={sid(`ai-chat-history-${item.id}-unread`)} className="mr-1 inline-block size-1.5 rounded-full bg-sky-400" /> : null}
                <span id={sid(`ai-chat-history-${item.id}-title`)} className="truncate">{item.title || "New chat"}</span>
              </button>
            )}
            <button
              id={sid(`ai-chat-history-${item.id}-delete`)}
              type="button"
              title="Delete"
              onClick={() => void remove(item.id)}
              className="rounded p-0.5 text-zinc-600 opacity-0 hover:text-red-300 group-hover:opacity-100"
            >
              <Trash2 id={sid(`ai-chat-history-${item.id}-delete-icon`)} size={12} />
            </button>
          </div>
        )}</PanelRows>
      </div>
      <PaneResizer id={sid("ai-chat-history-resizer")} label="Resize chat history" resizable={resizable} />
    </aside>
  );
}
