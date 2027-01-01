import { useChatTreeStyle } from "@/lib/chat-appearance";
import { useSettings } from "@/lib/stores/settings";
import { ListCollapse, PanelsTopLeft, SquarePlus, X, MessageSquarePlus, Pencil, Trash2, MessageSquare } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import type { ChatRow } from "@/lib/stores/chat-mode";
import type { ChatModeState, ChatModeTab } from "../../../../types/git";
import { cn } from "@/lib/cn";
import { orderedTabs, toolIcons, type WorkspaceTabs } from "./ChatModeTabs";

export type Action = { kind: "rename" | "delete"; id: string; name: string; ids?: string[] };

export type ApiHistoryProps = WorkspaceTabs & {
  visible: boolean;
  history: ChatRow[];
  query: string;
  search: (value: string) => void;
  matches?: string[];
  active?: ChatModeTab;
  state: ChatModeState;
  close: (key: string) => void;
  act: (action: Action) => void;
  openMany: (chats: ChatRow[]) => void;
  select: (chat: ChatRow) => void;
  attach?: (id: string) => void;
  newChat: () => void;
  newChatInTab: () => void;
};

type MenuAction = { label: string; icon: ReactNode; run: () => void; danger?: boolean };
type SidebarMenu = { x: number; y: number; label: string; actions: MenuAction[] };

const chatAction = "flex h-7 grow items-center justify-center gap-1 whitespace-nowrap rounded px-1 text-xs font-medium enabled:hover:bg-zinc-800 enabled:hover:text-white focus-visible:outline-sky-500 disabled:cursor-not-allowed disabled:text-zinc-500";
const tool = "rounded px-1 py-px text-zinc-500 hover:bg-zinc-700 hover:text-white";

export function historyRowClass(selected: boolean) {
  return selected ? "row-selected text-zinc-100" : "hover:bg-zinc-800/60 hover:text-zinc-200";
}

export function useApiHistory({ visible, history, query = "", search, matches, active, state, close, act, openMany, select, newChat, newChatInTab, attach, files, tools }: ApiHistoryProps, namesOnly = false, oldest = false) {
  const press = useRef<{ x: number; y: number; target: string; moved: boolean } | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; valid: boolean }>();
  const overChat = (x: number, y: number) => !!document.elementFromPoint(x, y)?.closest("#chat-column");
  const treeStyle = useChatTreeStyle();
  const timeZone = useSettings(s => s.settings?.backupTimeZone ?? "UTC");
  const modifiedDate = useMemo(() => {
    const options = { dateStyle: "short", timeStyle: "short" } as const;
    try {
      return new Intl.DateTimeFormat(undefined, { ...options, timeZone });
    } catch {
      // A portable setting can name a zone unavailable in this webview.
      return new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" });
    }
  }, [timeZone]);
  const [menu, setMenu] = useState<SidebarMenu | null>(null);
  const [openOnly, setOpenOnly] = useState(false);
  useEffect(() => { setMenu(null); }, [visible, query, state.active, tools.active, openOnly]);

  const [details, setDetails] = useState(false);
  const [picked, setPicked] = useState(new Set<string>());
  const [anchor, setAnchor] = useState<string>();
  useEffect(() => {
    setPicked(new Set());
    setAnchor(undefined);
  }, [query, visible, openOnly]);

  useEffect(() => {
    if (!visible || !picked.size) return;
    function clearOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      setPicked(new Set());
      setAnchor(undefined);
      setMenu(null);
    }
    window.addEventListener("keydown", clearOnEscape);
    return () => window.removeEventListener("keydown", clearOnEscape);
  }, [visible, picked.size]);

  function showMenu(event: MouseEvent, label: string, actions: MenuAction[]) {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, label, actions });
  }

  const needle = query.trim().toLowerCase();
  const openTabs = new Map(state.tabs.map(tab => [tab.id ?? "draft-" + tab.key, tab]));
  const match = useMemo(() => {
    const ids = new Set(matches);
    return (chat: ChatRow) => !needle || chat.title.toLowerCase().includes(needle) || (!namesOnly &&
      (ids.has(chat.id) || chat.draft?.toLowerCase().includes(needle)));
  }, [matches, namesOnly, needle]);
  const filtered = useMemo(() => {
    if (!visible || openOnly) return [];
    if (!needle) return history;
    const found = history.filter(match);
    if (oldest) found.sort((a, b) => (a.updatedAt || Infinity) - (b.updatedAt || Infinity));
    return found;
  }, [history, match, needle, oldest, openOnly, visible]);

  function openEntries() {
    const byId = new Map(history.map(chat => [chat.id, chat]));
    // Empty new tabs don't have a history row yet.
    const chats = Array.from(openTabs, ([id, tab]) => ({
      kind: "chat" as const, id: tab.key, chat: byId.get(id) ?? {
        id, project: tab.project, title: tab.draftTitle || (tab.id ? "Conversation" : "New API Chat"),
        updatedAt: tab.editedAt ?? 0, draft: tab.draft,
      },
    }));
    return orderedTabs(chats, { files, tools }).filter(tab => {
      if (tab.kind === "chat") return match(tab.chat);
      return tab.kind.includes(needle) || tab.title.toLowerCase().includes(needle)
        || (tab.kind === "browser" && tab.url.toLowerCase().includes(needle));
    });
  }
  const entries = openOnly && visible ? openEntries() : [];
  const results = openOnly ? entries.flatMap(tab => tab.kind === "chat" ? [tab.chat] : []) : filtered;
  const selected = picked.size ? results.filter(chat => picked.has(chat.id)) : [];
  const activeId = active?.id ?? "draft-" + active?.key;

  function click(event: MouseEvent, chat: ChatRow) {
    const toggle = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const from = results.findIndex(row => row.id === (anchor ?? activeId));
      const to = results.indexOf(chat);
      const range = from < 0 ? [chat] : results.slice(Math.min(from, to), Math.max(from, to) + 1);
      if (from < 0) setAnchor(chat.id);
      setPicked(new Set([...(toggle ? picked : []), ...range.map(row => row.id)]));
    } else if (toggle) {
      const next = new Set(picked);
      if (!next.delete(chat.id)) next.add(chat.id);
      setPicked(next);
      setAnchor(chat.id);
    } else {
      setPicked(new Set());
      setAnchor(chat.id);
      select(chat);
    }
  }

  function tabFor(chat: ChatRow) {
    const tab = openTabs.get(chat.id);
    return tab?.project === chat.project ? tab : undefined;
  }

  function chatRow(chat: ChatRow) {
    const tab = tabFor(chat);
    const closeTab = tab ? () => close(tab.key) : undefined;
    const marked = picked.has(chat.id);
    const info = details && [
      chat.updatedAt ? modifiedDate.format(chat.updatedAt) : "Unknown date",
      chat.model || "Draft",
    ].join(" | ");
    return <div id={`history-row-${chat.id}`} key={`api-${chat.id}`} style={openOnly ? undefined : { height: details ? 44 : 22 }}
      onContextMenu={event => {
        if (marked && selected.length > 1) {
          const tabs = selected.map(tabFor).filter(tab => tab !== undefined);
          showMenu(event, "Selected chats", [
            { label: "Open selected", icon: <MessageSquare />, run: () => { setPicked(new Set()); openMany(selected); } },
            ...(tabs.length ? [{ label: "Close selected tabs", icon: <X />, run: () => {
              tabs.forEach(tab => close(tab.key));
              setPicked(new Set());
            } }] : []),
            { label: "Delete selected", icon: <Trash2 />, danger: true, run: () =>
              act({ kind: "delete", id: chat.id, name: chat.title, ids: selected.map(row => row.id) }) },
          ]);
          return;
        }
        if (!marked) setPicked(new Set());
        showMenu(event, chat.title, [
          { label: "Open chat", icon: <MessageSquare />, run: () => select(chat) },
          ...(closeTab ? [{ label: "Close tab", icon: <X />, run: closeTab }] : []),
          { label: "Rename chat", icon: <Pencil />, run: () => act({ kind: "rename", id: chat.id, name: chat.title }) },
          { label: "Delete chat", icon: <Trash2 />, danger: true, run: () => act({ kind: "delete", id: chat.id, name: chat.title }) },
        ]);
      }}
      className={cn("group flex select-none items-center rounded leading-tight",
        marked ? "bg-sky-700/50 text-white" : openOnly
          ? cn("hover:bg-zinc-800", activeId === chat.id && "bg-sky-400/10 text-sky-300")
          : historyRowClass(activeId === chat.id))}>
        <button id={`history-open-${chat.id}`} aria-pressed={marked} className={cn("flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-sky-500", openOnly ? "min-h-[var(--chat-row-height)]" : "h-full")} aria-label={`API chat: ${chat.title}`} title={info ? chat.title + "\nModified " + info : chat.title}
          onPointerDown={event => {
            press.current = null;
            if (!attach || !active || chat.id === activeId || chat.id.startsWith("draft-") ||
                event.button !== 0 || !event.isPrimary || event.ctrlKey || event.shiftKey || event.metaKey) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            press.current = { x: event.clientX, y: event.clientY, target: active.key, moved: false };
          }}
          onPointerMove={event => {
            const start = press.current;
            if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const { clientX: x, clientY: y } = event;
            if (!start.moved && Math.hypot(x - start.x, y - start.y) < 6) return;
            start.moved = true;
            setDrag({ x, y, valid: start.target === active?.key && overChat(x, y) });
          }}
          onPointerUp={event => {
            const start = press.current;
            if (start?.moved && start.target === active?.key && overChat(event.clientX, event.clientY)) attach?.(chat.id);
          }}
          onLostPointerCapture={() => setDrag(undefined)}
          onClick={event => {
            if (!event.detail || !press.current?.moved) click(event, chat);
            press.current = null;
          }}>
          <MessageSquare id={`chat-icon-${chat.id}`} size={12} className="ml-2 shrink-0 text-sky-300" />
          <span id={`history-content-${chat.id}`} className={cn("min-w-0", details && "py-1")}>
            <span id={`history-title-${chat.id}`} className="block truncate">{chat.draft && <span id={`draft-${chat.id}`} className="mr-1 text-amber-400">Draft</span>}{chat.title}</span>
            {info && <span id={`history-details-${chat.id}`} className="block truncate text-[0.9em] text-zinc-400">{info}</span>}
          </span>
        </button>
        {(["rename", "delete"] as const).map(kind => {
          const Icon = kind === "rename" ? Pencil : Trash2;
          return <button id={`history-${kind}-${chat.id}`} key={kind} aria-label={`${kind} ${chat.title}`} className={cn(tool, "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100")} onClick={() => act({ kind, id: chat.id, name: chat.title })}><Icon id={`history-icon-${kind}-${chat.id}`} size="0.92em" /></button>;
        })}
        {closeTab && (
          <button id={`history-close-${chat.id}`} aria-label={`Close tab for ${chat.title}`} title="Close tab"
            className={cn(tool, "text-zinc-400")} onClick={closeTab}>
            <X id={`history-close-icon-${chat.id}`} size="0.92em" />
          </button>
        )}
      </div>;
  }

  const onContextMenu = (event: MouseEvent) => showMenu(event, "AI History Panel", [
    { label: "New API chat", icon: <MessageSquarePlus />, run: newChat },
  ]);
  const overlay = <>
    {drag && <div id="chat-context-drag" style={{ left: drag.x + 12, top: drag.y + 12 }}
      className={cn("pointer-events-none fixed z-50 rounded px-3 py-2 text-white shadow-lg", drag.valid ? "bg-sky-700" : "bg-zinc-700")}>
      {drag.valid ? "Release to attach chat" : "Drag into chat to attach"}
    </div>}
    {visible && menu && <ContextMenu id="chat-sidebar-menu" label={menu.label} x={menu.x} y={menu.y}
      scrollParentId={openOnly ? "chat-history" : "agent-history-list"} onClose={() => setMenu(null)}>
      {menu.actions.map(action => <ContextMenuItem id={`chat-sidebar-menu-${action.label.toLowerCase().replaceAll(" ", "-")}`}
        key={action.label} label={action.label} icon={action.icon} danger={action.danger}
        onClick={() => { setMenu(null); action.run(); }} />)}
    </ContextMenu>}
  </>;
  const actions = (
    <div id="chat-new-actions" className="flex grow gap-1">
      <button id="chat-new" type="button" className={cn(chatAction, "bg-zinc-800/70 text-white")} onClick={newChat}>
        <MessageSquarePlus id="chat-new-icon" size={15} className="hidden @[270px]:block" />
        New API chat
      </button>
      <button id="chat-new-tab" type="button" className={cn(chatAction, "grow-0")} disabled={!state.tabs.length} aria-label="API chat in new tab"
        title={state.tabs.length ? "API chat in new tab" : "Open a chat first"} onClick={newChatInTab}>
        <SquarePlus id="chat-new-tab-icon" size={15} className="shrink-0" />
      </button>
    </div>
  );
  const controls = (
    <div id="chat-search-tools" className="flex gap-1">
      <button id="chat-details-toggle" aria-label="Show API chat details" title="Show modified date and model"
        aria-pressed={details} onClick={() => setDetails(!details)}
        className={cn(tool, "flex size-6 items-center justify-center", details && "bg-sky-400/15 text-sky-300")}>
        <ListCollapse id="chat-details-icon" size={15} />
      </button>
      <button id="chat-open-only-toggle" aria-label="Show open API chat and file tabs" title={openOnly ? "Show all chats" : "Show open tabs"}
        aria-pressed={openOnly} onClick={() => setOpenOnly(!openOnly)}
        className={cn(tool, "flex size-6 items-center justify-center", openOnly && "bg-sky-400/15 text-sky-300")}>
        <PanelsTopLeft id="chat-open-only-icon" size={15} />
      </button>
    </div>
  );
  const openTabsView = openOnly && (
    <div id="chat-history" style={treeStyle} className="leading-tight min-h-0 flex-1 overflow-y-auto" onContextMenu={onContextMenu}>
      {entries.map(tab => {
        if (tab.kind === "chat") return chatRow(tab.chat);
        const Icon = toolIcons[tab.kind];
        const title = tab.title || "Browser";
        const current = tools.active === tab.id;
        const activate = () => {
          setPicked(new Set());
          setAnchor(undefined);
          search("");
          tools.select(tab.id);
        };
        const dismiss = () => void tools.close(tab.id);
        return <div id={`sidebar-tab-${tab.id}`} key={tab.id}
          className={cn("flex items-center rounded hover:bg-zinc-800", current && "bg-sky-400/10 text-sky-300")}
          onContextMenu={event => showMenu(event, title, [
            { label: "Open tab", icon: <Icon />, run: activate },
            { label: "Close tab", icon: <X />, run: dismiss },
          ])}>
          <button id={`sidebar-open-${tab.id}`} title={title} aria-label={`${tab.kind} ${title}`} aria-pressed={current}
            className="flex min-h-[var(--chat-row-height)] min-w-0 flex-1 items-center gap-1 text-left" onClick={activate}>
            <Icon id={`sidebar-icon-${tab.id}`} size="0.92em" className="ml-2 shrink-0 text-zinc-500" />
            <span id={`sidebar-title-${tab.id}`} className="truncate">{tab.kind === "file" && tab.dirty && "● "}{title}</span>
          </button>
          <button id={`sidebar-close-${tab.id}`} aria-label={`Close tab for ${title}`} title="Close tab"
            className={cn(tool, "text-zinc-400")} onClick={dismiss}>
            <X id={`sidebar-close-icon-${tab.id}`} size="0.92em" />
          </button>
        </div>;
      })}
      {!entries.length && <p id="chat-history-empty" className="p-2 text-zinc-500">
        {needle ? (matches || namesOnly ? "No matching tabs" : "Searching…") : "No open tabs"}
      </p>}
    </div>
  );
  return { results, chatRow, fontSize: treeStyle.fontSize, details, openOnly, openTabsView, controls, actions, overlay, onContextMenu };
}
