import { Button } from "../Button";
import { Dialog } from "./Dialog";

type ActionConfirmDialogProps = {
  id: string;
  title: string;
  copy: string;
  confirmLabel: string;
  confirmTone?: "primary" | "destructive";
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
};

export function ActionConfirmDialog({
  id,
  title,
  copy,
  confirmLabel,
  confirmTone = "primary",
  open,
  onClose,
  onConfirm,
  secondaryLabel,
  onSecondary,
}: ActionConfirmDialogProps) {
  return (
    <Dialog id={id} title={title} open={open} onClose={onClose} onEnter={onConfirm}>
      <p id={`${id}-copy`} className="text-sm wrap-break-word text-zinc-300">
        {copy}
      </p>
      <div id={`${id}-actions`} className="mt-4 flex justify-end gap-2">
        {secondaryLabel && onSecondary ? (
          <Button id={`${id}-secondary`} variant="secondary" onClick={onSecondary}>
            <span id={`${id}-secondary-label`}>{secondaryLabel}</span>
          </Button>
        ) : null}
        <Button id={`${id}-cancel`} variant="ghost" aria-keyshortcuts="Escape" onClick={onClose}>
          <span id={`${id}-cancel-label`}>Cancel</span>
          <kbd id={`${id}-cancel-shortcut`} className="rounded border border-zinc-600 px-1 font-mono text-[10px]">Esc</kbd>
        </Button>
        <Button id={`${id}-confirm`} variant={confirmTone} autoFocus aria-keyshortcuts="Enter" onClick={onConfirm}>
          <span id={`${id}-confirm-label`}>{confirmLabel}</span>
          <kbd id={`${id}-confirm-shortcut`} className="rounded border border-white/40 bg-black/20 px-1 font-mono text-[10px]">
            Enter
          </kbd>
        </Button>
      </div>
    </Dialog>
  );
}
