import { Undo2, X } from "lucide-react";
import type { UndoSummary } from "../../../../../types/git";
import { Button } from "../../Button";

type UndoBannerProps = {
  undo: UndoSummary;
  busy: boolean;
  onUndo: () => void;
  onDismiss: () => void;
};

export function UndoBanner({ undo, busy, onUndo, onDismiss }: UndoBannerProps) {
  return (
    <div id="undo-banner" role="status" className="flex items-center gap-2 border-b border-emerald-900 bg-emerald-950/40 px-4 py-1.5 text-xs text-emerald-100">
      <span id="undo-banner-label" className="min-w-0 flex-1 truncate" title={undo.label}>
        {undo.label}
      </span>
      <Button id="undo-banner-undo" variant="secondary" size="xs" disabled={busy} onClick={onUndo} title="Put things back the way they were before this">
        <Undo2 id="undo-banner-undo-icon" className="size-3.5" aria-hidden="true" />
        <span id="undo-banner-undo-label">Undo</span>
      </Button>
      <button
        id="undo-banner-dismiss"
        type="button"
        aria-label="Hide this message"
        title="Hide this message. Undo stays in the repository menu."
        onClick={onDismiss}
        className="rounded p-0.5 text-emerald-300/70 hover:bg-emerald-900/60 hover:text-emerald-100"
      >
        <X id="undo-banner-dismiss-icon" className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
