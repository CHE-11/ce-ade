import type { DirtyChoice } from "../../../../types/git";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

type DirtyWorkDialogProps = {
  id: string;
  open: boolean;
  title: string;
  /** What the action does to the branch. */
  copy: string;
  /** Label for the single button shown when there is no uncommitted work. */
  confirmLabel: string;
  changed: number;
  untracked: number;
  working: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (choice: DirtyChoice | null) => void;
};

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

export function DirtyWorkDialog({ id, open, title, copy, confirmLabel, changed, untracked, working, error, onClose, onConfirm }: DirtyWorkDialogProps) {
  const dirty = changed + untracked > 0;
  const parts = [changed > 0 ? plural(changed, "changed file", "changed files") : "", untracked > 0 ? plural(untracked, "new file", "new files") : ""].filter(Boolean);

  return (
    <Dialog
      id={id}
      title={title}
      open={open}
      onClose={working ? () => undefined : onClose}
      onEnter={working ? undefined : () => onConfirm(dirty ? "stash" : null)}
    >
      <p id={`${id}-copy`} className="text-sm wrap-break-word text-zinc-300">
        {copy}
      </p>
      {dirty ? (
        <div id={`${id}-dirty`} className="mt-3 rounded-md border border-amber-900/70 bg-amber-950/30 px-3 py-2">
          <p id={`${id}-dirty-title`} className="text-sm font-medium text-amber-200">
            You have uncommitted work: {parts.join(" and ")}.
          </p>
          <p id={`${id}-dirty-copy`} className="mt-1 text-xs text-amber-100/80">
            Keep it in a stash to bring it back later from the Stashes list, or throw it away. Either way, Undo can put everything back.
          </p>
        </div>
      ) : (
        <p id={`${id}-undo-hint`} className="mt-3 text-xs text-zinc-500">
          You can undo this afterwards.
        </p>
      )}
      {error ? (
        <p id={`${id}-error`} className="mt-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <div id={`${id}-actions`} className="mt-4 flex flex-wrap justify-end gap-2">
        <Button id={`${id}-cancel`} variant="ghost" onClick={onClose} disabled={working}>
          <span id={`${id}-cancel-label`}>Cancel</span>
        </Button>
        {dirty ? (
          <>
            <Button id={`${id}-discard`} variant="destructive" disabled={working} onClick={() => onConfirm("discard")}>
              <span id={`${id}-discard-label`}>Throw it away</span>
            </Button>
            <Button id={`${id}-stash`} variant="primary" autoFocus disabled={working} onClick={() => onConfirm("stash")}>
              <span id={`${id}-stash-label`}>{working ? "Working…" : "Keep it in a stash"}</span>
            </Button>
          </>
        ) : (
          <Button id={`${id}-confirm`} variant="destructive" autoFocus disabled={working} onClick={() => onConfirm(null)}>
            <span id={`${id}-confirm-label`}>{working ? "Working…" : confirmLabel}</span>
          </Button>
        )}
      </div>
    </Dialog>
  );
}
