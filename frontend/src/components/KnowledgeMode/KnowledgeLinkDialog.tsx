import { X } from "lucide-react";
import { createContext, useCallback, useLayoutEffect, useRef, useState } from "react";
import { newBrowserKey } from "@/lib/browser-address";
import { openAppLink } from "@/lib/open-link";
import type { BrowserEditorTab } from "@/lib/stores/editor";
import { BrowserTab } from "../Editor/BrowserTab";

export const OpenKnowledgeLink = createContext<(url: string) => Promise<void>>(url => openAppLink(url, "default"));

export function KnowledgeLinkDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<BrowserEditorTab>(() => ({
    kind: "browser", id: "knowledge-link", key: newBrowserKey(), url, title: "",
  }));
  const updateTab = useCallback((_id: string, patch: Partial<Pick<BrowserEditorTab, "url" | "title" | "zoom">>) => {
    setTab(current => ({ ...current, ...patch }));
  }, []);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  // The browser lives inside this dialog. Marking it data-covers-browser would hide its own webview.
  return (
    <dialog
      id="knowledge-link-dialog"
      ref={dialog}
      aria-labelledby="knowledge-link-title"
      onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto h-[90vh] w-[94vw] max-w-7xl overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 p-0 text-zinc-100 shadow-2xl backdrop:bg-black/60"
    >
      <div id="knowledge-link-panel" className="flex h-full min-w-0 flex-col">
        <div id="knowledge-link-header" className="flex h-10 shrink-0 items-center gap-3 border-b border-zinc-800 pl-3 pr-2">
          <h2 id="knowledge-link-title" className="min-w-0 flex-1 truncate text-sm font-medium" title={tab.url}>
            {tab.title || tab.url}
          </h2>
          <button id="knowledge-link-close" type="button" aria-label="Close web page" title="Close web page (Esc)" onClick={onClose}
            className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500">
            <X id="knowledge-link-close-icon" size={16} aria-hidden="true" />
          </button>
        </div>
        <BrowserTab tab={tab} active updateTab={updateTab} />
      </div>
    </dialog>
  );
}
