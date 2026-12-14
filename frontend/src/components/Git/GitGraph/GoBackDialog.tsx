import { Check, CloudOff, GitCommitHorizontal, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { DirtyChoice, GoBackPreview } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { goBackPreview } from "../../../lib/git-client";
import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";

export type GoBackChoice = {
  dirty: DirtyChoice | null;
  updateRemote: boolean;
};

type GoBackDialogProps = {
  path: string;
  hash: string;
  subject: string;
  changed: number;
  untracked: number;
  working: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (choice: GoBackChoice) => void;
  /** Hashes that drop off the branch, so the graph can cross them out. `null` clears it. */
  onPreview: (hashes: string[] | null) => void;
};

type LoadedPreview = {
  preview: GoBackPreview | null;
  error: string | null;
};

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function errorText(reason: unknown) {
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === "string" && reason.trim()) return reason;
  return "Couldn't work out what would change.";
}

export function GoBackDialog({ path, hash, subject, changed, untracked, working, error, onClose, onConfirm, onPreview }: GoBackDialogProps) {
  const [loaded, setLoaded] = useState<LoadedPreview | null>(null);
  const [dirtyChoice, setDirtyChoice] = useState<DirtyChoice>("stash");
  const [updateRemote, setUpdateRemote] = useState(true);

  useEffect(() => {
    let cancelled = false;
    goBackPreview(path, hash)
      .then((preview) => {
        if (cancelled) return;
        setLoaded({ preview, error: null });
        onPreview(preview.dropped.map((commit) => commit.hash));
      })
      .catch((reason: unknown) => {
        if (!cancelled) setLoaded({ preview: null, error: errorText(reason) });
      });
    return () => {
      cancelled = true;
      onPreview(null);
    };
  }, [path, hash, onPreview]);

  const preview = loaded?.preview ?? null;
  const short = hash.slice(0, 7);
  const label = subject.trim() || "(no message)";
  const branch = preview?.branch ?? "this branch";
  const dirty = changed + untracked > 0;
  const dirtyParts = [changed > 0 ? plural(changed, "changed file", "changed files") : "", untracked > 0 ? plural(untracked, "new file", "new files") : ""].filter(Boolean);
  const isHead = preview?.isHead ?? false;
  const dropping = preview?.droppedTotal ?? 0;
  const hidden = dropping - (preview?.dropped.length ?? 0);
  const canUpdateRemote = (preview?.onRemote ?? 0) > 0 && preview?.upstream != null;
  const moveRemote = canUpdateRemote && updateRemote;
  const nothingToDo = preview !== null && isHead && !dirty;
  const ready = preview !== null && !working && !nothingToDo;
  const title = isHead ? "Discard local changes" : "Go back to this commit";
  const confirmLabel = working ? "Working…" : isHead ? "Discard changes" : dropping > 0 ? `Remove ${plural(dropping, "commit", "commits")}` : `Go back to ${short}`;

  const submit = () => {
    if (ready) onConfirm({ dirty: dirty ? dirtyChoice : null, updateRemote: moveRemote });
  };

  return (
    <Dialog id="go-back-dialog" title={title} open onClose={working ? () => undefined : onClose} onEnter={working ? undefined : submit} panelClassName="max-w-xl">
      <div id="go-back-target" className="flex items-start gap-2 rounded-md border border-sky-900/70 bg-sky-950/30 px-3 py-2">
        <GitCommitHorizontal id="go-back-target-icon" className="mt-0.5 size-4 shrink-0 text-sky-300" aria-hidden="true" />
        <div id="go-back-target-text" className="min-w-0">
          <p id="go-back-target-heading" className="text-xs text-sky-200/80">
            {isHead ? `${branch} stays on` : `${branch} will point at`}
          </p>
          <p id="go-back-target-subject" className="truncate text-sm font-medium text-sky-100" title={label}>
            <span id="go-back-target-hash" className="mr-1.5 font-mono text-sky-300">
              {short}
            </span>
            {label}
          </p>
        </div>
      </div>

      {!loaded ? (
        <p id="go-back-loading" className="mt-3 text-sm text-zinc-500">
          Checking what will change…
        </p>
      ) : loaded.error ? (
        <p id="go-back-preview-error" className="mt-3 text-sm text-red-300">
          {loaded.error}
        </p>
      ) : preview ? (
        <ol id="go-back-steps" className="mt-3 flex flex-col gap-3">
          <li id="go-back-step-files" className="flex gap-2 text-sm text-zinc-300">
            <Check id="go-back-step-files-icon" className="mt-0.5 size-4 shrink-0 text-emerald-400" aria-hidden="true" />
            <span id="go-back-step-files-text">Your files will look exactly like they did at this commit.</span>
          </li>

          {dropping > 0 ? (
            <li id="go-back-step-dropped" className="flex gap-2 text-sm text-zinc-300">
              <Trash2 id="go-back-step-dropped-icon" className="mt-0.5 size-4 shrink-0 text-rose-400" aria-hidden="true" />
              <div id="go-back-step-dropped-body" className="min-w-0 flex-1">
                <p id="go-back-step-dropped-text">
                  {plural(dropping, "newer commit is", "newer commits are")} removed from {branch}. They're crossed out in the history.
                </p>
                <ul id="go-back-dropped-list" className="mt-1.5 max-h-40 overflow-auto rounded-md border border-zinc-800 bg-zinc-950/60 py-1">
                  {preview.dropped.map((commit) => (
                    <li id={`go-back-dropped-${commit.hash}`} key={commit.hash} className="flex min-w-0 items-center gap-2 px-2 py-0.5 text-xs">
                      <span id={`go-back-dropped-hash-${commit.hash}`} className="shrink-0 font-mono text-zinc-500">
                        {commit.hash.slice(0, 7)}
                      </span>
                      <span id={`go-back-dropped-subject-${commit.hash}`} className="min-w-0 flex-1 truncate text-rose-200/90 line-through decoration-rose-500/60" title={commit.subject}>
                        {commit.subject || "(no message)"}
                      </span>
                      {commit.onRemote ? (
                        <span id={`go-back-dropped-remote-${commit.hash}`} className="shrink-0 rounded bg-zinc-800 px-1 text-[0.625rem] text-zinc-400">
                          on GitHub
                        </span>
                      ) : null}
                    </li>
                  ))}
                  {hidden > 0 ? (
                    <li id="go-back-dropped-more" className="px-2 py-0.5 text-xs text-zinc-500">
                      …and {plural(hidden, "more", "more")}
                    </li>
                  ) : null}
                </ul>
                {!preview.onBranch ? (
                  <p id="go-back-off-branch" className="mt-1.5 text-xs text-amber-200/90">
                    This commit isn't part of {branch}'s history, so {branch} jumps over to it.
                  </p>
                ) : null}
              </div>
            </li>
          ) : null}

          {dirty ? (
            <li id="go-back-step-dirty" className="rounded-md border border-amber-900/70 bg-amber-950/30 px-3 py-2">
              <p id="go-back-dirty-title" className="text-sm font-medium text-amber-200">
                You have uncommitted work: {dirtyParts.join(" and ")}.
              </p>
              <fieldset id="go-back-dirty-choices" className="mt-2 flex flex-col gap-1.5" disabled={working}>
                <legend id="go-back-dirty-legend" className="sr-only">
                  What to do with uncommitted work
                </legend>
                <label id="go-back-dirty-stash-row" className="flex cursor-pointer items-start gap-2 text-sm text-zinc-200">
                  <input
                    id="go-back-dirty-stash"
                    type="radio"
                    name="go-back-dirty"
                    className="mt-1 accent-sky-500"
                    checked={dirtyChoice === "stash"}
                    onChange={() => setDirtyChoice("stash")}
                  />
                  <span id="go-back-dirty-stash-text">
                    Keep it in a stash{" "}
                    <span id="go-back-dirty-stash-hint" className="text-xs text-zinc-500">
                      — bring it back later from the Stashes list
                    </span>
                  </span>
                </label>
                <label id="go-back-dirty-discard-row" className="flex cursor-pointer items-start gap-2 text-sm text-zinc-200">
                  <input
                    id="go-back-dirty-discard"
                    type="radio"
                    name="go-back-dirty"
                    className="mt-1 accent-rose-500"
                    checked={dirtyChoice === "discard"}
                    onChange={() => setDirtyChoice("discard")}
                  />
                  <span id="go-back-dirty-discard-text">Throw it away</span>
                </label>
              </fieldset>
            </li>
          ) : null}

          {canUpdateRemote ? (
            <li id="go-back-step-remote" className="rounded-md border border-zinc-800 bg-zinc-950/40 px-3 py-2">
              <label id="go-back-remote-row" className="flex cursor-pointer items-start gap-2 text-sm text-zinc-200">
                <input
                  id="go-back-remote"
                  type="checkbox"
                  className="mt-1 accent-rose-500"
                  checked={updateRemote}
                  disabled={working}
                  onChange={(event) => setUpdateRemote(event.target.checked)}
                />
                <span id="go-back-remote-text">
                  Also remove {plural(preview.onRemote, "it", "them")} from GitHub ({preview.upstream})
                </span>
              </label>
              <p id="go-back-remote-hint" className={cn("mt-1 ml-6 text-xs", updateRemote ? "text-rose-200/80" : "text-amber-200/80")}>
                {updateRemote
                  ? `${plural(preview.onRemote, "commit is", "commits are")} already on GitHub. GitHub's copy of ${branch} moves back too, so anyone else using it loses ${preview.onRemote === 1 ? "it" : "them"} as well.`
                  : `${plural(preview.onRemote, "commit stays", "commits stay")} on GitHub, so the next Pull brings ${preview.onRemote === 1 ? "it" : "them"} back.`}
              </p>
            </li>
          ) : null}

          {nothingToDo ? (
            <li id="go-back-step-nothing" className="text-sm text-zinc-400">
              There's nothing to discard. Your files already match this commit.
            </li>
          ) : null}
        </ol>
      ) : null}

      {preview && !nothingToDo ? (
        <p id="go-back-undo-hint" className="mt-3 flex items-start gap-1.5 text-xs text-zinc-500">
          {moveRemote ? <CloudOff id="go-back-undo-hint-icon" className="mt-px size-3.5 shrink-0" aria-hidden="true" /> : null}
          <span id="go-back-undo-hint-text">
            Changed your mind? Click Undo afterwards to get the commits and your files back.
            {moveRemote ? " GitHub stays moved back until you push again." : ""}
          </span>
        </p>
      ) : null}

      {error ? (
        <p id="go-back-error" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}

      <div id="go-back-actions" className="mt-4 flex justify-end gap-2">
        <Button id="go-back-cancel" variant="ghost" onClick={onClose} disabled={working}>
          <span id="go-back-cancel-label">Cancel</span>
        </Button>
        <Button id="go-back-confirm" variant="destructive" autoFocus disabled={!ready} onClick={submit}>
          <span id="go-back-confirm-label">{confirmLabel}</span>
        </Button>
      </div>
    </Dialog>
  );
}
