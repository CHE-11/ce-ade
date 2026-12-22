import { useCallback, useState } from "react";
import { BROWSER_TAB_LIMIT, newBrowserKey } from "@/lib/browser-address";
import type { BrowserEditorTab } from "@/lib/stores/editor";
import type { ChatModeState } from "../../../../types/git";
import { TerminalPanelView } from "../Panels/TerminalPanel/TerminalPanelView";
import { BrowserTab } from "../Editor/BrowserTab";

type TerminalTab = {
  id: string;
  kind: "terminal";
  title: string;
  cwd: string;
  shell?: string;
  command?: string;
  used?: boolean;
  focusNonce?: number;
};
export type ChatToolTab = BrowserEditorTab | TerminalTab;
export type ChatTerminal = Omit<TerminalTab, "id" | "kind" | "used" | "focusNonce">;

type ToolState = { tabs: ChatToolTab[]; active: string | null; tail: string[] };

export function useChatToolTabs() {
  const [state, set] = useState<ToolState>({ tabs: [], active: null, tail: [] });
  const markUsed = useCallback((id: string) => {
    set(current => ({ ...current, tabs: current.tabs.map(tab =>
      tab.id === id && tab.kind === "terminal" ? { ...tab, used: true } : tab) }));
  }, []);
  function open(tab: ChatToolTab, limit: number) {
    set(current => {
      if (tab.kind === "terminal" && !tab.command) {
        const blank = current.tabs.find((item): item is TerminalTab => item.kind === "terminal" &&
          !item.command && !item.used && item.cwd === tab.cwd && item.shell === tab.shell);
        if (blank) {
          const reused = { ...blank, focusNonce: (blank.focusNonce ?? 1) + 1 };
          return { tabs: [...current.tabs.filter(item => item !== blank), reused], active: blank.id,
            tail: [...current.tail.filter(id => id !== blank.id), blank.id] };
        }
      }
      const tabs = tab.kind === "terminal" && tab.command
        ? current.tabs.filter(item => item.kind !== "terminal" || !item.command || item.cwd !== tab.cwd || item.title !== tab.title)
        : current.tabs;
      if (tabs.filter(item => item.kind === tab.kind).length >= limit) return current;
      const removed = current.tabs.filter(item => !tabs.includes(item));
      return { tabs: [...tabs, tab], active: tab.id,
        tail: [...current.tail.filter(id => !removed.some(item => item.id === id)), tab.id] };
    });
  }
  const updateBrowser = useCallback((id: string, patch: Partial<Pick<BrowserEditorTab, "url" | "title" | "zoom">>) => {
    set(current => ({
      ...current,
      tabs: current.tabs.map(tab => tab.id === id && tab.kind === "browser" ? { ...tab, ...patch } : tab),
    }));
  }, []);
  return {
    ...state,
    markUsed,
    moveFileTabs(ids: Map<string, string>) {
      set(current => ({
        ...current,
        active: current.active ? ids.get(current.active) ?? current.active : null,
        tail: current.tail.map(id => ids.get(id) ?? id),
      }));
    },
    reorder(order: string[]) {
      set(current => ({ ...current, tail: order }));
    },
    showNewChat(chat: ChatModeState) {
      set(current => {
        const live = new Set([...current.tabs.map(t => t.id), ...chat.tabs.map(t => t.key)]);
        return { ...current, active: null, tail: [...current.tail.filter(id => (live.has(id) || id.startsWith("file-")) && id !== chat.active), chat.active] };
      });
    },
    openBrowser() {
      const key = newBrowserKey();
      open({ id: key, key, kind: "browser", title: "", url: "" }, BROWSER_TAB_LIMIT);
    },
    openTerminal(options: ChatTerminal) {
      open({ ...options, id: crypto.randomUUID(), kind: "terminal" }, 12);
    },
    select(id: string | null) { set(current => ({ ...current, active: id })); },
    close(id: string) {
      set(current => ({
        tabs: current.tabs.filter(tab => tab.id !== id),
        tail: current.tail.filter(key => key !== id),
        active: current.active === id ? null : current.active,
      }));
    },
    updateBrowser,
  };
}

export function ChatModeToolTabs({ tools, visible, error, outputReaders }: {
  outputReaders?: Map<string, () => string>;
  tools: ReturnType<typeof useChatToolTabs>;
  visible: boolean;
  error: (message: string) => void;
}) {
  return tools.tabs.map(tab => {
    const active = visible && tools.active === tab.id;
    return <div id={`chat-tool-tab-host-${tab.id}`} key={tab.id}
      className={active ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
      {tab.kind === "browser"
        ? <BrowserTab tab={tab} active={active} updateTab={tools.updateBrowser} />
        : <TerminalPanelView terminalKey={tab.id} outputReaders={outputReaders} cwd={tab.cwd} shell={tab.shell} command={tab.command}
            visible={active} focusNonce={active ? tab.focusNonce ?? 1 : 0} clearNonce={0}
            onOpened={() => {}} onFirstInput={tools.markUsed} onExit={tools.markUsed} onError={error} />}
    </div>;
  });
}
