import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import { checkOnline, useOnlineState } from "../lib/use-online";

export function InternetDownBar() {
  const { online, checking } = useOnlineState();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (online) {
      setDismissed(false);
    }
  }, [online]);

  if (online || dismissed) {
    return null;
  }

  return (
    <div
      id="internet-down"
      role="status"
      className="flex items-center gap-2 border-b border-amber-900/80 bg-amber-950/50 px-3 py-1.5 text-xs text-amber-200"
    >
      <WifiOff id="internet-down-icon" className="size-3.5 shrink-0" />
      <span id="internet-down-text" className="min-w-0 flex-1 truncate">
        Offline mode — viewing, editing, search, terminals, and local Git still work. Cloud agents, AI Chat, GitHub, and remote sync need an internet connection.
      </span>
      <button
        id="internet-down-retry"
        type="button"
        disabled={checking}
        onClick={() => void checkOnline()}
        className="shrink-0 rounded px-1.5 py-0.5 hover:bg-amber-900/50 disabled:opacity-50"
      >
        {checking ? "Checking…" : "Retry"}
      </button>
      <button
        id="internet-down-dismiss"
        type="button"
        onClick={() => setDismissed(true)}
        className="shrink-0 rounded px-1.5 py-0.5 hover:bg-amber-900/50"
      >
        Dismiss
      </button>
    </div>
  );
}
