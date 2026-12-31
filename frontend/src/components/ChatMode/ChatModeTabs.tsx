import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ArrowLeftToLine, ArrowRightToLine, XCircle, CopyX, FileText, Globe, MessageSquarePlus, SquareTerminal, X } from "lucide-react";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { cn } from "@/lib/cn";
import type { ChatModeState } from "../../../../types/git";
import { TabStripActions, type TabStripActionsProps } from "../Editor/TabStripActions";
import type { ChatToolTab } from "./ChatModeToolTabs";
import { Columns2, Rows2 } from "lucide-react";
import type { createChatSession } from "@/lib/stores/ai-chat";
import { ChatModeTabIcon } from "./ChatModeTabIcon";
import { useSettings } from "../../lib/stores/settings";

type Props = {
  state: ChatModeState;
  titles: Record<string, string>;
  sessions: ReadonlyMap<string, ReturnType<typeof createChatSession>>;
  savedModels?: Record<string, string>;
  activate: (key: string) => void;
  close: (key: string) => void | Promise<void | boolean>;
  create: () => void;
  reorder: (order: string[]) => void;
  pane?: {
    id: string;
    canSplit: boolean;
    split: (keys: string[], direction: "right" | "down") => void;
    drag: (keys: string[], title: string, x: number, y: number, commit: boolean) => void;
    cancel: () => void;
  };
  prefix?: string;
  actions: TabStripActionsProps;
  files: { id: string; kind: "file"; title: string; dirty: boolean }[];
  tools: {
    tabs: ChatToolTab[];
    tail?: string[];
    active: string | null;
    select: (key: string) => void;
    close: (key: string) => void | Promise<void | boolean>;
  };
};

export type WorkspaceTabs = Pick<Props, "files" | "tools">;
export const toolIcons = { file: FileText, browser: Globe, terminal: SquareTerminal };

export function orderedTabs<T extends { id: string; kind: "chat" }>(chats: T[], { files, tools }: WorkspaceTabs) {
  const rank = new Map(tools.tail?.map((id, index) => [id, index]));
  return [...chats, ...files, ...tools.tabs].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}

function dropIndex(strip: HTMLElement, x: number, y: number) {
  const bounds = strip.getBoundingClientRect();
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return -1;
  for (let i = 0; i < strip.children.length; i++) {
    const rect = strip.children[i].getBoundingClientRect();
    if (x < rect.left + rect.width / 2) return i;
  }
  return strip.children.length;
}

export function ChatModeTabs({ state, titles, sessions, savedModels, activate, close, create, reorder, prefix = "chat", tools, files, actions, pane }: Props) {
  const tabStyle = useSettings(state => state.tabStyle);
  const selected = useRef<HTMLDivElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.active, tools.active, tools.tail, tabStyle]);
  const tabs = orderedTabs(state.tabs.map(({ key, id, options, arenaLabel }) => {
    const title = id ? titles[id] || "Conversation" : titles["draft-" + key] || "New API Chat";
    return {
      id: key, kind: "chat" as const, model: options?.model ?? (id ? savedModels?.[id] : undefined),
      title: arenaLabel ? arenaLabel + " · " + title : title,
    };
  }), { files, tools });
  const ids = tabs.map(tab => tab.id);
  const active = tools.active ?? state.active;
  const [selection, setSelection] = useState<{ anchor: string; keys: string[] } | null>(null);
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const chosen = new Set(selection?.keys ?? [active]);
  useEffect(() => {
    setSelection(null);
    setMenu(null);
  }, [active, tools.tail]);

  function pick(event: MouseEvent, key: string, chat: boolean) {
    const toggle = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const anchor = selection && ids.includes(selection.anchor) ? selection.anchor : active;
      const start = Math.max(0, ids.indexOf(anchor));
      const end = ids.indexOf(key);
      const range = ids.slice(Math.min(start, end), Math.max(start, end) + 1);
      setSelection({ anchor, keys: toggle ? [...new Set([...chosen, ...range])] : range });
    } else if (toggle) {
      const keys = new Set(chosen);
      if (!keys.delete(key)) keys.add(key);
      setSelection(keys.size ? { anchor: key, keys: [...keys] } : null);
    } else {
      setSelection(null);
      if (chat) activate(key);
      else tools.select(key);
    }
  }

  const targets = ids.filter(id => chosen.has(id));
  const press = useRef<{ pointer: number; x: number; y: number; keys: string[]; title: string; strip: HTMLElement } | null>(null);
  const moved = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [slot, setSlot] = useState(-1);

  function cancelDrag() {
    if (press.current && moved.current) pane?.cancel();
    press.current = null;
    setDragging(false);
    setSlot(-1);
  }

  useEffect(() => {
    if (!dragging) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    };
    let frame = 0;
    const scroll = () => {
      const gesture = press.current;
      if (!gesture) return;
      const { strip, x, y } = gesture;
      const rect = strip.getBoundingClientRect();
      if (y >= rect.top && y <= rect.bottom && x >= rect.left && x <= rect.right) {
        const speed = x < rect.left + 28 ? -10 : x > rect.right - 28 ? 10 : 0;
        if (speed) {
          strip.scrollLeft += speed;
          setSlot(dropIndex(strip, x, y));
        }
      }
      frame = requestAnimationFrame(scroll);
    };
    frame = requestAnimationFrame(scroll);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancelDrag);
    return () => {
      cancelAnimationFrame(frame);
      pane?.cancel();
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancelDrag);
    };
  }, [dragging]);

  function finishDrag(event: React.PointerEvent) {
    const gesture = press.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    cancelDrag();
    if (!moved.current) return;
    const index = dropIndex(gesture.strip, event.clientX, event.clientY);
    if (index < 0) return pane?.drag(gesture.keys, gesture.title, event.clientX, event.clientY, true);
    const moving = new Set(gesture.keys);
    const keep = (id: string) => !moving.has(id);
    const order = [...ids.slice(0, index).filter(keep), ...ids.filter(id => moving.has(id)), ...ids.slice(index).filter(keep)];
    if (order.some((id, i) => id !== ids[i])) reorder(order);
  }
  const menuId = prefix + "-tab-menu";
  function closeAction(action: string, label: string, keys: string[], icon: React.ReactNode) {
    return <ContextMenuItem id={menuId + "-" + action} label={label} icon={icon} disabled={!keys.length}
      onClick={async () => {
        setMenu(null);
        setSelection(null);
        for (const tab of tabs) {
          if (!keys.includes(tab.id)) continue;
          const result = await (tab.kind === "chat" ? close(tab.id) : tools.close(tab.id));
          if (result === false) break;
        }
      }} />;
  }

  return <nav id={`${prefix}-tabs`} aria-label="Chat workspace tabs"
    style={{ height: `calc(2.5rem + ${2 * tabStyle.verticalPadding}px)` }}
    className="flex shrink-0 border-b border-zinc-800 bg-chrome">
    <div id={`${prefix}-tabs-scroll`} className="editor-tabs-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden"
      data-chat-strip={pane?.id}
      onPointerDownCapture={() => { moved.current = false; }}
      onClickCapture={event => {
        if (moved.current && event.detail) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      {tabs.map((tab, index) => {
        const key = tab.id;
        const current = active === key;
        const title = tab.title || "Browser";
        const Icon = tab.kind === "chat" ? null : toolIcons[tab.kind];
        const chatIcon = tab.kind === "chat" && <ChatModeTabIcon id={`chat-tab-icon-${key}`}
          liveId={`chat-live-${key}`} session={sessions.get(key)} savedModel={tab.model} />;
        return <div id={`chat-tab-${key}`} ref={current ? selected : null} key={key} data-tab-id={key} title={title}
          style={{ width: tabStyle.width || undefined, paddingInline: tabStyle.padding,
            paddingBlock: tabStyle.verticalPadding, fontSize: `${tabStyle.textSize / 16}rem` }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || (!pane && tabs.length < 2)) return;
            const strip = event.currentTarget.parentElement!;
            press.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, strip,
              title, keys: chosen.has(key) ? targets : [key] };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const gesture = press.current;
            if (!gesture || gesture.pointer !== event.pointerId) return;
            if (!moved.current && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 5) return;
            moved.current = true;
            gesture.x = event.clientX;
            gesture.y = event.clientY;
            setDragging(true);
            pane?.drag(gesture.keys, gesture.title, gesture.x, gesture.y, false);
            setSlot(dropIndex(gesture.strip, gesture.x, gesture.y));
          }}
          onPointerUp={finishDrag}
          onLostPointerCapture={cancelDrag}
          onPointerCancel={cancelDrag}
          onContextMenu={event => {
            event.preventDefault();
            event.stopPropagation();
            if (!chosen.has(key)) setSelection({ anchor: key, keys: [key] });
            setMenu({ key, x: event.clientX, y: event.clientY });
          }}
          onClick={event => pick(event, key, tab.kind === "chat")}
          className={cn("relative flex shrink-0 touch-none cursor-pointer select-none items-center gap-2 border-r border-zinc-800 px-3 text-xs text-zinc-400 hover:bg-zinc-900",
            tabStyle.showTitle && "[&_svg]:size-[1.1em]",
            dragging && "cursor-grabbing",
            dragging && press.current?.keys.includes(key) && "bg-sky-500/15",
            current && "bg-zinc-950 text-white shadow-[inset_0_2px_#38bdf8]",
            selection && chosen.has(key) && "bg-sky-500/20 text-sky-100 hover:bg-sky-500/25")}>
          {(slot === index || (slot === tabs.length && index === slot - 1)) &&
            <span id={`${prefix}-tab-drop-marker`} className={cn("pointer-events-none absolute inset-y-0 w-0.5 bg-sky-400", slot === index ? "left-0" : "right-0")} />}
          {tabStyle.showTitle && chatIcon}
          {tabStyle.showTitle && Icon && <Icon id={`chat-tool-tab-icon-${key}`} size={13} className="shrink-0" />}
          <button id={`chat-select-${key}`} type="button" aria-current={current}
            aria-pressed={chosen.has(key)} aria-label={title} title={title}
            aria-describedby={tab.kind === "chat" ? `chat-tab-icon-${key}` : undefined}
            className={cn("h-full min-w-0 truncate", tabStyle.width ? "flex-1" : "max-w-48",
              !tabStyle.showTitle && "flex items-center justify-center")}
            onClick={event => { event.stopPropagation(); pick(event, key, tab.kind === "chat"); }}>
            {tab.kind === "file" && tab.dirty && "● "}
            {tabStyle.showTitle ? title : Icon ? <Icon id={`chat-tab-icon-${key}`} size={13} className="shrink-0" /> : chatIcon}
          </button>
          <button id={`chat-close-${key}`} type="button" aria-label={`Close ${title}`} className="rounded p-1 hover:bg-zinc-700"
            onPointerDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); setSelection(null); void (tab.kind === "chat" ? close(key) : tools.close(key)); }}>
            <X id={`chat-x-${key}`} size={13} />
          </button>
        </div>;
      })}
    </div>
    {menu && ids.includes(menu.key) && <ContextMenu id={menuId} label="Tab actions" x={menu.x} y={menu.y}
      scrollParentId={prefix + "-tabs-scroll"} onClose={() => setMenu(null)}
      onEscape={() => { document.getElementById("chat-select-" + menu.key)?.focus(); return false; }}>
      {pane && <>
        <ContextMenuItem id={menuId + "-right-split"} label="Split right" icon={<Columns2 />} disabled={!pane.canSplit}
          onClick={() => { setMenu(null); pane.split(targets, "right"); }} />
        <ContextMenuItem id={menuId + "-down-split"} label="Split down" icon={<Rows2 />} disabled={!pane.canSplit}
          onClick={() => { setMenu(null); pane.split(targets, "down"); }} />
        <ContextMenuSeparator id={menuId + "-split-separator"} />
      </>}
      {closeAction("close", targets.length > 1 ? `Close selected (${targets.length})` : "Close", targets, <X />)}
      {closeAction("others", "Close others", ids.filter(id => !chosen.has(id)), <CopyX />)}
      {closeAction("left", "Close to the left", ids.slice(0, ids.indexOf(targets[0])), <ArrowLeftToLine />)}
      {closeAction("right", "Close to the right", ids.slice(ids.indexOf(targets[targets.length - 1]) + 1), <ArrowRightToLine />)}
      <ContextMenuSeparator id={menuId + "-separator"} />
      {closeAction("saved", "Close saved files", files.filter(file => !file.dirty).map(file => file.id), <FileText />)}
      {closeAction("all", "Close all", ids, <XCircle />)}
    </ContextMenu>}
    <div id={`${prefix}-tab-actions`} data-chat-actions="" className="flex shrink-0 items-center gap-0.5 px-1">
      <TabStripActions prefix={`${prefix}-tab`} {...actions} />
      <button id={`${prefix}-tab-add`} type="button" aria-label="New chat" title="New chat" onClick={() => create()}
        className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"><MessageSquarePlus id={`${prefix}-add-icon`} size={14} strokeWidth={1.75} /></button>
    </div>
  </nav>;
}
