import { useEffect, useRef } from "react";
import { Globe, MessageSquarePlus, SquareTerminal, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { ChatModeState } from "../../../../types/git";
import { TabStripActions, type TabStripActionsProps } from "../Editor/TabStripActions";
import type { ChatToolTab } from "./ChatToolTabs";

type Props = {
  state: ChatModeState;
  titles: Record<string, string>;
  busy: Set<string>;
  activate: (key: string) => void;
  close: (key: string) => void;
  create: () => void;
  prefix?: string;
  actions: TabStripActionsProps;
  tools: {
    tabs: ChatToolTab[];
    active: string | null;
    select: (key: string) => void;
    close: (key: string) => void;
  };
};

export function ChatModeTabs({ state, titles, busy, activate, close, create, prefix = "chat", tools, actions }: Props) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.active, tools.active]);
  return <nav id={`${prefix}-tabs`} aria-label="Chat workspace tabs" className="flex h-10 shrink-0 border-b border-zinc-800 bg-chrome">
    <div id={`${prefix}-tabs-scroll`} className="flex min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
      {state.tabs.map(({ key, id }) => {
        const active = !tools.active && key === state.active;
        const title = id ? titles[id] || "Conversation" : titles["draft-" + key] || "New chat";
        return <div id={`chat-tab-${key}`} key={key} className={cn("flex shrink-0 items-center gap-2 border-r border-zinc-800 px-3 text-xs text-zinc-400 hover:bg-zinc-900", active && "bg-zinc-950 text-white shadow-[inset_0_2px_#38bdf8]")}>
          <button id={`chat-select-${key}`} ref={active ? selected : null} aria-current={active} className="h-full max-w-48 truncate" title={title} onClick={() => activate(key)}>{title}</button>
          {busy.has(key) && <span id={`chat-live-${key}`} role="status" aria-label="Responding" className="size-2 animate-pulse rounded-full bg-sky-400" />}
          <button id={`chat-close-${key}`} aria-label={`Close ${title}`} className="rounded p-1 hover:bg-zinc-700" onClick={() => close(key)}><X id={`chat-x-${key}`} size={13} /></button>
        </div>;
      })}
      {tools.tabs.map(tab => {
        const active = tools.active === tab.id;
        const title = tab.title || "Browser";
        const Icon = tab.kind === "browser" ? Globe : SquareTerminal;
        return <div id={`chat-tab-${tab.id}`} key={tab.id}
          className={cn("flex shrink-0 items-center gap-2 border-r border-zinc-800 px-3 text-xs text-zinc-400 hover:bg-zinc-900", active && "bg-zinc-950 text-white shadow-[inset_0_2px_#38bdf8]")}>
          <Icon id={`chat-tool-tab-icon-${tab.id}`} size={13} className="shrink-0" />
          <button id={`chat-select-${tab.id}`} ref={active ? selected : null} type="button" aria-current={active}
            className="h-full max-w-48 truncate" title={title} onClick={() => tools.select(tab.id)}>{title}</button>
          <button id={`chat-close-${tab.id}`} type="button" aria-label={`Close ${title}`} className="rounded p-1 hover:bg-zinc-700"
            onClick={() => tools.close(tab.id)}><X id={`chat-x-${tab.id}`} size={13} /></button>
        </div>;
      })}
    </div>
    <div id={`${prefix}-tab-actions`} className="flex shrink-0 items-center gap-0.5 px-1">
      <TabStripActions prefix={`${prefix}-tab`} {...actions} />
      <button id={`${prefix}-tab-add`} type="button" aria-label="New chat" title="New chat" onClick={() => create()}
        className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"><MessageSquarePlus id={`${prefix}-add-icon`} size={14} strokeWidth={1.75} /></button>
    </div>
  </nav>;
}
