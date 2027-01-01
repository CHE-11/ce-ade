import { createContext, useContext } from "react";
import { X } from "lucide-react";
import type { UpdateState } from "../lib/updates";

export const UpdateContext = createContext<(UpdateState & {
  check: () => void;
  apply: () => void;
  dismiss: () => void;
  dismissed: boolean;
}) | null>(null);

export function UpdateBanner() {
  const update = useContext(UpdateContext);
  if (!update?.available || update.dismissed) return null;
  const failed = update.status === "error";
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--line)] px-4 text-sm">
      <span role="status" className="min-w-0 flex-1">
        {failed ? "Couldn’t check for updates" : update.status === "checking" ? "Checking…" : "Update available"}
        {update.status === "ready" && update.available.version && ` · ${update.available.version}`}
      </span>
      <button type="button" className="px-2 text-[var(--accent)]" disabled={update.status === "checking"}
        onClick={failed ? update.check : update.apply}>
        {failed ? "Retry" : "Reload"}
      </button>
      <button type="button" className="w-11" aria-label="Dismiss update" title="Dismiss update" onClick={update.dismiss}>
        <X size={18} />
      </button>
    </div>
  );
}

export function UpdateControls() {
  const update = useContext(UpdateContext);
  if (!update) return null;
  const { status, available } = update;
  return (
    <div className="mt-3 grid gap-2 text-sm">
      <p role="status" className="text-[var(--muted)]">
        {status === "checking" ? "Checking for updates…"
          : status === "error" ? "Couldn’t check for updates. Check your connection and try again."
          : update.olderVersion ? `The server is running an older version (${update.olderVersion}). Try again later.`
          : !available ? "Companion is up to date."
          : available.version ? `Available version · ${available.version}` : "A new build is available."}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="border border-[var(--line)] px-3 text-[var(--accent)]" disabled={status === "checking"}
          onClick={update.check}>Check for updates</button>
        {available && status !== "error" && <button type="button" className="primary px-3"
          disabled={status === "checking"} onClick={update.apply}>Reload to update</button>}
      </div>
    </div>
  );
}
