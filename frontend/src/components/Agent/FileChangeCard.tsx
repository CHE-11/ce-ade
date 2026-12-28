import { Check, ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import { sameFileText, type FileReview } from "../../lib/agent-file-review";
import { useDiff } from "../../lib/use-diff";
import { fileName } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { FileIcon } from "../Editor/FileIcon";

type Props = {
  id: string;
  path: string;
  oldText?: string | null;
  newText?: string | null;
  source?: FileReview["source"];
  compactSource?: boolean;
  loading?: boolean;
  error?: string;
  onReview?: () => void;
  onKeep?: () => void;
  onCancel?: () => Promise<void>;
};

export function FileChangeCard({ id, path, oldText, newText, source, compactSource, loading, error, onReview, onKeep, onCancel }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = fileName(path);
  const ready = !loading && !error && oldText !== undefined && newText !== undefined;
  const canCancel = ready && !sameFileText(oldText, newText);
  const { result: view, failed } = useDiff("card", oldText ?? "", newText ?? "", ready);
  const cancelTitle = source === "head" ? "Restore the entire working file to Git HEAD"
    : oldText === null ? "Move file to trash" : "Cancel changes";

  return (
    <div id={id} className="shrink-0 overflow-hidden rounded-md border border-zinc-800 bg-zinc-950/80">
      <div id={`${id}-header`} className="flex min-w-0 items-center gap-1 px-1 py-0.5">
        <button
          id={`${id}-toggle`}
          type="button"
          aria-expanded={open}
          aria-label={open ? `Hide diff for ${name}` : `Show diff for ${name}`}
          onClick={() => setOpen((current) => !current)}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          {open ? (
            <ChevronDown id={`${id}-chevron`} size={12} />
          ) : (
            <ChevronRight id={`${id}-chevron`} size={12} />
          )}
        </button>
        <button
          id={`${id}-open`}
          type="button"
          title={path}
          onClick={() => useEditor.getState().openFile(path)}
          className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-zinc-800/80"
        >
          <FileIcon id={`${id}-icon`} path={path} size={12} />
          <span id={`${id}-name`} className="min-w-0 truncate font-mono text-xs leading-4 text-zinc-200">
            {name}
          </span>
        </button>
        {view && (view.added > 0 || view.removed > 0) ? (
          <span id={`${id}-counts`} className="flex shrink-0 items-center gap-1 pr-1 font-mono text-xs leading-4 tabular-nums">
            {view.added > 0 ? (
              <span id={`${id}-added`} className="text-emerald-400">
                +{view.added}
              </span>
            ) : null}
            {view.removed > 0 ? (
              <span id={`${id}-removed`} className="text-red-400">
                -{view.removed}
              </span>
            ) : null}
          </span>
        ) : null}
        {source === "untracked" && compactSource ? (
          <span id={`${id}-source`} className="shrink-0 font-mono text-xs leading-4 text-zinc-400 tabular-nums" title="No HEAD version">
            <span id={`${id}-source-value`} aria-hidden="true">0</span>
            <span id={`${id}-source-description`} className="sr-only">No HEAD version</span>
          </span>
        ) : source === "head" || source === "untracked" ? (
          <span id={`${id}-source`} className="shrink-0 text-[10px] text-zinc-400" title="Working file compared with Git HEAD. May include earlier edits.">
            {source === "head" ? "vs HEAD" : "No HEAD version"}
          </span>
        ) : null}
        {onReview && <button type="button" className="rounded px-1 text-xs text-sky-400 hover:bg-zinc-800" onClick={onReview}>Review ↗</button>}
        {onKeep && <button id={`${id}-keep`} type="button" title="Keep changes" aria-label={`Keep changes to ${name}`} disabled={busy} onClick={onKeep} className="flex h-5 shrink-0 items-center gap-1 rounded px-1 text-xs text-emerald-300 hover:bg-zinc-800">
          <Check id={`${id}-keep-icon`} size={11} /> Keep
        </button>}
        {onCancel && <button
          id={`${id}-cancel`}
          type="button"
          title={error ?? (loading ? "Loading comparison" : canCancel ? cancelTitle : "No changes to restore")}
          aria-label={`Cancel changes to ${name}`}
          disabled={!canCancel || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onCancel();
            } finally {
              setBusy(false);
            }
          }}
          className="flex h-5 shrink-0 items-center gap-1 rounded px-1 text-xs text-red-300 hover:bg-zinc-800 disabled:opacity-40"
        >
          <Undo2 id={`${id}-cancel-icon`} size={11} /> Cancel
        </button>}
      </div>
      {open ? (
        <div id={`${id}-body`} className="border-t border-zinc-800">
          {loading ? (
            <p id={`${id}-loading`} className="px-2 py-1.5 text-xs text-zinc-500">Loading comparison…</p>
          ) : !ready ? (
            <p id={`${id}-missing`} className="px-2 py-1.5 text-xs text-zinc-500">
              {error ?? "Open File Changes to compare this file with the working tree."}
            </p>
          ) : !view ? (
            <p id={`${id}-status`} className="px-2 py-1.5 text-xs text-zinc-500">{failed ? "Unable to compare this file." : "Comparing file…"}</p>
          ) : view.lines.length === 0 ? (
            <p id={`${id}-empty`} className="px-2 py-1.5 text-xs text-zinc-500">
              No line changes.
            </p>
          ) : (
            <div id={`${id}-rows`} className="max-h-72 overflow-auto font-mono text-xs leading-[1.45]">
              {view.lines.map((line) =>
                line.kind === "gap" ? (
                  <div id={`${id}-row-${line.key}`} key={line.key} className="px-2 text-center text-zinc-600">
                    …
                  </div>
                ) : (
                  <div
                    id={`${id}-row-${line.key}`}
                    key={line.key}
                    className={cn(
                      "flex",
                      line.kind === "added" && "bg-emerald-500/15 text-emerald-200",
                      line.kind === "removed" && "bg-red-500/15 text-red-200",
                      line.kind === "same" && "text-zinc-500",
                    )}
                  >
                    <span id={`${id}-no-${line.key}`} className="w-10 shrink-0 pr-2 text-right text-zinc-600 tabular-nums select-none">
                      {line.line ?? ""}
                    </span>
                    <span id={`${id}-text-${line.key}`} className="min-w-0 flex-1 pr-2 whitespace-pre">
                      {line.text || " "}
                    </span>
                  </div>
                ),
              )}
              {view.hidden > 0 ? (
                <div id={`${id}-more`} className="px-2 py-0.5 text-zinc-500">
                  {view.hidden} more changed lines
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
