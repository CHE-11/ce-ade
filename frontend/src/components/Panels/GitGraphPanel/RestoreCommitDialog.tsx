import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";

export type RestoreRequest = { kind: "files"; paths: string[] } | { kind: "tree" } | { kind: "pick" };

type RestoreCommitDialogProps = {
  request: RestoreRequest | null;
  hash: string;
  subject: string;
  branch: string | null;
  working: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
};

function shortHash(hash: string) {
  return hash.slice(0, 7);
}

function title(request: RestoreRequest, branch: string | null) {
  if (request.kind === "pick") return branch ? `Copy this commit onto ${branch}` : "Copy this commit onto the current branch";
  if (request.kind === "tree") return "Undo this commit's changes";
  return request.paths.length === 1 ? "Restore this file" : "Restore these files";
}

function confirmLabel(request: RestoreRequest) {
  if (request.kind === "pick") return "Copy commit";
  if (request.kind === "tree") return "Undo changes";
  return request.paths.length === 1 ? "Restore file" : `Restore ${request.paths.length} files`;
}

export function RestoreCommitDialog({ request, hash, subject, branch, working, error, onClose, onConfirm }: RestoreCommitDialogProps) {
  const label = subject.trim() || "(no message)";
  const shown = request?.kind === "files" ? request.paths.slice(0, 8) : [];
  const hidden = request?.kind === "files" ? Math.max(0, request.paths.length - shown.length) : 0;

  return (
    <Dialog
      id="restore-commit-dialog"
      title={request ? title(request, branch) : "Restore"}
      open={request !== null}
      onClose={working ? () => undefined : onClose}
      onEnter={working || !request ? undefined : onConfirm}
    >
      {request?.kind === "pick" ? (
        <p id="restore-commit-dialog-copy" className="text-sm wrap-break-word text-zinc-300">
          The changes from {shortHash(hash)}, “{label}”, are added to {branch ?? "the current branch"} as a new commit. If they clash with this branch, nothing changes and you are told why. You
          can undo this afterwards.
        </p>
      ) : request?.kind === "tree" ? (
        <p id="restore-commit-dialog-copy" className="text-sm wrap-break-word text-zinc-300">
          The changes from {shortHash(hash)}, “{label}”, will be reversed and left uncommitted in the working tree. History stays as it is. Commit or stash uncommitted edits that overlap those
          changes first.
        </p>
      ) : (
        <p id="restore-commit-dialog-copy" className="text-sm wrap-break-word text-zinc-300">
          This commit's changes to {request?.paths.length === 1 ? "this file" : "these files"} will be undone and left uncommitted in the working tree. Everything else stays as it is.
        </p>
      )}
      {request?.kind === "files" ? (
        <ul id="restore-commit-dialog-files" className="mt-3 max-h-40 overflow-auto rounded-md border border-zinc-800 bg-zinc-950/60 py-1">
          {shown.map((path, index) => (
            <li id={`restore-commit-dialog-file-${index}`} key={path} className="truncate px-2 py-0.5 font-mono text-xs text-zinc-300" title={path}>
              {path}
            </li>
          ))}
          {hidden > 0 ? (
            <li id="restore-commit-dialog-more" className="px-2 py-0.5 text-xs text-zinc-500">
              and {hidden} more
            </li>
          ) : null}
        </ul>
      ) : null}
      {error ? (
        <p id="restore-commit-dialog-error" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <div id="restore-commit-dialog-actions" className="mt-4 flex justify-end gap-2">
        <Button id="restore-commit-dialog-cancel" variant="ghost" onClick={onClose} disabled={working}>
          <span id="restore-commit-dialog-cancel-label">Cancel</span>
        </Button>
        <Button id="restore-commit-dialog-confirm" variant="primary" autoFocus disabled={working || !request} onClick={onConfirm}>
          <span id="restore-commit-dialog-confirm-label">{working ? "Working…" : request ? confirmLabel(request) : "Restore"}</span>
          {working ? null : (
            <kbd id="restore-commit-dialog-confirm-shortcut" className="rounded border border-zinc-700 bg-zinc-950 px-1 font-mono text-[10px] text-zinc-500">
              Enter
            </kbd>
          )}
        </Button>
      </div>
    </Dialog>
  );
}
