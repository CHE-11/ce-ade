import { MessageSquarePlus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { useAiChat } from "@/lib/stores/ai-chat";

type Props = {
  sid: (id: string) => string;
};

export function AiChatHistory({ sid }: Props) {
  const history = useAiChat((state) => state.history);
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
    <div id={sid("ai-chat-history")} className="flex w-44 shrink-0 flex-col border-r border-zinc-800">
      <div id={sid("ai-chat-history-tools")} className="flex items-center gap-1 px-2 py-1.5">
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
      </div>
      <div id={sid("ai-chat-history-list")} className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {shown.length === 0 ? (
          <p id={sid("ai-chat-history-empty")} className="px-2 py-3 text-[11px] text-zinc-500">No saved chats yet.</p>
        ) : null}
        {shown.map((item) => (
          <div id={sid(`ai-chat-history-${item.id}`)} key={item.id} className={cn("group flex items-center gap-1 rounded px-1.5 py-1", active === item.id ? "bg-zinc-800" : "hover:bg-zinc-900")}>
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
                title={item.title}
              >
                {item.unread ? <span id={sid(`ai-chat-history-${item.id}-unread`)} className="mr-1 inline-block size-1.5 rounded-full bg-sky-400" /> : null}
                {item.title || "New chat"}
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
        ))}
      </div>
    </div>
  );
}
