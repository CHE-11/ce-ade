import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Download, FolderOpen, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrowserDownload } from "../../../../types/git";
import { revealInExplorer } from "@/lib/git-client";
import { messageOf } from "@/lib/tree";

export function BrowserDownloads({ label, active }: { label: string; active: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [items, setItems] = useState<BrowserDownload[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const busy = items.some((item) => item.status === "downloading");
  const id = "browser-downloads-" + label;

  useEffect(() => {
    let disposed = false;
    const subscription = getCurrentWebview().listen<BrowserDownload>("browser-download", ({ payload }) => {
      if (disposed || payload.label !== label) return;
      setItems((current) => [payload, ...current.filter((item) => item.id !== payload.id)]
        .filter((item, index) => index < 50 || item.status === "downloading"));
    });
    void subscription.catch((reason) => { if (!disposed) setError(messageOf(reason)); });
    return () => {
      disposed = true;
      void subscription.then((stop) => stop(), () => {});
    };
  }, [label]);

  useEffect(() => {
    if (!active) panel.current?.hidePopover();
  }, [active]);

  return (
    <>
      <button
        id={id}
        type="button"
        title="Downloads"
        aria-label="Downloads"
        aria-expanded={open}
        ref={trigger}
        popoverTarget={id + "-panel"}
        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 aria-expanded:bg-zinc-800 aria-expanded:text-sky-300"
      >
        {busy ? <LoaderCircle id={id + "-busy"} size={14} className="animate-spin text-sky-400" />
          : <Download id={id + "-icon"} size={14} />}
      </button>
      <div
        id={id + "-panel"}
        ref={panel}
        popover="auto"
        data-covers-browser={open || undefined}
        onBeforeToggle={(event) => {
          const rect = trigger.current?.getBoundingClientRect();
          if (event.newState === "open" && rect) {
            event.currentTarget.style.top = rect.bottom + 6 + "px";
            event.currentTarget.style.left = Math.max(8, rect.right - 320) + "px";
            event.currentTarget.style.maxHeight = Math.max(80, window.innerHeight - rect.bottom - 16) + "px";
          }
        }}
        onToggle={(event) => setOpen(event.newState === "open")}
        className="fixed inset-auto m-0 w-80 max-w-[calc(100vw-16px)] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-xs text-zinc-200 shadow-xl"
      >
        <h3 id={id + "-title"} className="px-2 py-1 font-semibold">Downloads</h3>
        {!items.length && !error && <p id={id + "-empty"} className="p-2 text-zinc-400">No downloads in this tab yet.</p>}
        {error && <p id={id + "-error"} role="alert" className="p-2 text-red-300">{error}</p>}
        {items.map(({ id: key, name, path, status }) => (
          <div id={id + key} key={key} className="flex items-center gap-2 rounded p-2 hover:bg-zinc-800">
            <div id={id + key + "-file"} className="min-w-0 flex-1">
              <div id={id + key + "-name"} className="truncate" title={path ?? name}>{name}</div>
              <div id={id + key + "-status"} className="text-zinc-400">
                {status === "complete" ? "Saved" : status === "failed" ? "Download failed" : "Downloading…"}
              </div>
            </div>
            {path && (
              <button
                id={id + key + "-reveal"}
                type="button"
                title="Show in folder"
                aria-label={"Show " + name + " in folder"}
                className="rounded p-1 hover:bg-zinc-700"
                onClick={() => {
                  setError("");
                  void revealInExplorer(path).catch((reason) => setError(messageOf(reason)));
                }}
              >
                <FolderOpen id={id + key + "-icon"} size={15} />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
