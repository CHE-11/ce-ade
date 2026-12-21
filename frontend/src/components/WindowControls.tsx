import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";

const captionClass = "flex h-10 w-11 items-center justify-center text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let alive = true;
    void appWindow.isMaximized().then((value) => {
      if (alive) setMaximized(value);
    });
    const unlisten = appWindow.onResized(() => {
      void appWindow.isMaximized().then((value) => {
        if (alive) setMaximized(value);
      });
    });
    return () => {
      alive = false;
      void unlisten.then((stop) => stop());
    };
  }, []);

  const appWindow = getCurrentWindow();

  return (
    <div id="top-bar-window-controls" className="flex shrink-0">
      <button id="top-bar-minimize" type="button" aria-label="Minimize" title="Minimize" onClick={() => void appWindow.minimize()} className={captionClass}>
        <Minus id="top-bar-minimize-icon" size={14} strokeWidth={1.75} />
      </button>
      <button
        id="top-bar-maximize"
        type="button"
        aria-label={maximized ? "Restore" : "Maximize"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() => void appWindow.toggleMaximize()}
        className={captionClass}
      >
        {maximized ? (
          <span id="top-bar-restore-icon" className="relative size-3">
            <Square id="top-bar-restore-back" className="absolute top-0 right-0 size-2.5" strokeWidth={1.75} />
            <Square id="top-bar-restore-front" className="absolute bottom-0 left-0 size-2.5 bg-chrome" strokeWidth={1.75} />
          </span>
        ) : (
          <Square id="top-bar-maximize-icon" size={12} strokeWidth={1.75} />
        )}
      </button>
      <button
        id="top-bar-close"
        type="button"
        aria-label="Close" title="Close"
        onClick={() => void appWindow.close()}
        className="flex h-10 w-11 items-center justify-center text-zinc-400 hover:bg-red-600 hover:text-white"
      >
        <X id="top-bar-close-icon" size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}
