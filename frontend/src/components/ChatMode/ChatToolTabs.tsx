import { useCallback, useState } from "react";
import { BROWSER_TAB_LIMIT, newBrowserKey } from "@/lib/browser-address";
import type { BrowserEditorTab } from "@/lib/stores/editor";
import { TerminalView } from "../BottomPanel/Terminal/TerminalView";
import { BrowserTab } from "../Editor/BrowserTab";

type TerminalTab = {
  id: string;
  kind: "terminal";
  title: string;
  cwd: string;
  shell?: string;
  command?: string;
};
export type ChatToolTab = BrowserEditorTab | TerminalTab;
export type ChatTerminal = Omit<TerminalTab, "id" | "kind">;

export function useChatToolTabs() {
  const [state, set] = useState<{ tabs: ChatToolTab[]; active: string | null }>({ tabs: [], active: null });
  function open(tab: ChatToolTab, limit: number) {
    set(current => {
      const tabs = tab.kind === "terminal" && tab.command
        ? current.tabs.filter(item => item.kind !== "terminal" || !item.command || item.cwd !== tab.cwd || item.title !== tab.title)
        : current.tabs;
      if (tabs.filter(item => item.kind === tab.kind).length >= limit) return current;
      return { tabs: [...tabs, tab], active: tab.id };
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
        active: current.active === id ? null : current.active,
      }));
    },
    updateBrowser,
  };
}

export function ChatToolTabs({ tools, visible, error }: {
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
        : <TerminalView terminalKey={tab.id} cwd={tab.cwd} shell={tab.shell} command={tab.command}
            visible={active} focusNonce={active ? 1 : 0} clearNonce={0}
            onOpened={() => {}} onExit={() => {}} onError={error} />}
    </div>;
  });
}
