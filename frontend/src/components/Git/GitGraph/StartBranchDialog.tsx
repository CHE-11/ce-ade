import { useState } from "react";
import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";

type StartBranchDialogProps = {
  open: boolean;
  hash: string;
  subject: string;
  working: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (name: string) => void;
};

export function StartBranchDialog({ open, hash, subject, working, error, onClose, onConfirm }: StartBranchDialogProps) {
  const [name, setName] = useState("");
  const trimmed = name.trim();
  const submit = () => {
    if (trimmed && !working) onConfirm(trimmed);
  };

  return (
    <Dialog id="start-branch-dialog" title="Start a branch here" open={open} onClose={working ? () => undefined : onClose} panelClassName="max-w-lg">
      <form
        id="start-branch-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p id="start-branch-copy" className="text-sm wrap-break-word text-zinc-300">
          A new branch starts at {hash.slice(0, 7)}, “{subject.trim() || "(no message)"}”, and becomes the current branch. Your other branches stay as they are, so you can switch back at any
          time.
        </p>
        <label id="start-branch-label" htmlFor="start-branch-name" className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          Branch name
        </label>
        <input
          id="start-branch-name"
          type="text"
          value={name}
          autoFocus
          disabled={working}
          onChange={(event) => setName(event.target.value)}
          placeholder="try-something"
          className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 text-sm text-zinc-100 outline-none focus:border-sky-600"
        />
        {error ? (
          <p id="start-branch-error" className="mt-3 text-sm text-red-300">
            {error}
          </p>
        ) : null}
        <div id="start-branch-actions" className="mt-4 flex justify-end gap-2">
          <Button id="start-branch-cancel" variant="ghost" onClick={onClose} disabled={working}>
            <span id="start-branch-cancel-label">Cancel</span>
          </Button>
          <Button id="start-branch-confirm" variant="primary" type="submit" disabled={working || !trimmed}>
            <span id="start-branch-confirm-label">{working ? "Working…" : "Start branch"}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
