import { Check, ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { diffLines } from "../../lib/line-diff";
import { fileName } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { FileIcon } from "../Editor/FileIcon";

const CONTEXT = 2;
const CHANGE_LIMIT = 120;

type ViewLine = {
  key: string;
  kind: "same" | "added" | "removed" | "gap";
  text: string;
  line: number | null;
};

type Props = {
  id: string;
  path: string;
  oldText?: string | null;
  newText?: string | null;
  /** The transcript no longer has the edit text for this path. */
  missing?: boolean;
  onKeep: () => void;
  onCancel: () => void;
};

function fileChangeView(oldText: string, newText: string) {
  const rows = diffLines(oldText, newText);
  let added = 0;
  let removed = 0;
  const changeIndexes: number[] = [];
  rows.forEach((row, index) => {
    if (row.kind === "added") {
      added += 1;
      changeIndexes.push(index);
    } else if (row.kind === "removed") {
      removed += 1;
      changeIndexes.push(index);
    } else if (row.kind === "changed") {
      added += 1;
      removed += 1;
      changeIndexes.push(index);
    }
  });

  const keep = new Set<number>();
  for (const index of changeIndexes) {
    const start = Math.max(0, index - CONTEXT);
    const end = Math.min(rows.length - 1, index + CONTEXT);
    for (let cursor = start; cursor <= end; cursor += 1) keep.add(cursor);
  }

  const lines: ViewLine[] = [];
  let shown = 0;
  let hidden = 0;
  let previous: number | null = null;
  let capped = false;

  const emitChange = (kind: "added" | "removed", text: string, line: number | null, key: string) => {
    if (shown >= CHANGE_LIMIT) {
      hidden += 1;
      capped = true;
      return;
    }
    shown += 1;
    lines.push({ key, kind, text, line });
  };

  rows.forEach((row, index) => {
    if (!keep.has(index)) return;
    if (capped) {
      if (row.kind === "changed") hidden += 2;
      else if (row.kind !== "same") hidden += 1;
      return;
    }
    const start = lines.length;
    if (previous !== null && index > previous + 1) {
      lines.push({ key: `gap-${index}`, kind: "gap", text: "", line: null });
    }
    if (row.kind === "same") {
      lines.push({
        key: `same-${index}`,
        kind: "same",
        text: row.stash ?? row.remote ?? "",
        line: row.stashLine ?? row.remoteLine,
      });
    } else {
      if (row.kind === "removed" || row.kind === "changed") {
        emitChange("removed", row.remote ?? "", row.remoteLine, `old-${index}`);
      }
      if (row.kind === "added" || row.kind === "changed") {
        emitChange("added", row.stash ?? "", row.stashLine, `new-${index}`);
      }
    }
    if (lines.length === start + 1 && lines[start]?.kind === "gap") lines.pop();
    if (lines.length > start) previous = index;
  });

  return { added, removed, lines, hidden };
}

export function FileChangeCard({ id, path, oldText, newText, missing = false, onKeep, onCancel }: Props) {
  const [open, setOpen] = useState(false);
  const name = fileName(path);
  const view = useMemo(
    () => (missing ? null : fileChangeView(oldText ?? "", newText ?? "")),
    [missing, oldText, newText],
  );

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
          <span id={`${id}-name`} className="min-w-0 truncate font-mono text-[10px] leading-4 text-zinc-200">
            {name}
          </span>
        </button>
        {view && (view.added > 0 || view.removed > 0) ? (
          <span id={`${id}-counts`} className="flex shrink-0 items-center gap-1 pr-1 font-mono text-[10px] leading-4 tabular-nums">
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
        <button id={`${id}-keep`} type="button" title="Keep changes" aria-label={`Keep changes to ${name}`} onClick={onKeep} className="flex h-5 shrink-0 items-center gap-1 rounded px-1 text-[10px] text-emerald-300 hover:bg-zinc-800">
          <Check id={`${id}-keep-icon`} size={11} /> Keep
        </button>
        <button id={`${id}-cancel`} type="button" title="Cancel changes" aria-label={`Cancel changes to ${name}`} disabled={missing} onClick={onCancel} className="flex h-5 shrink-0 items-center gap-1 rounded px-1 text-[10px] text-red-300 hover:bg-zinc-800 disabled:opacity-40">
          <Undo2 id={`${id}-cancel-icon`} size={11} /> Cancel
        </button>
      </div>
      {open ? (
        <div id={`${id}-body`} className="border-t border-zinc-800">
          {missing ? (
            <p id={`${id}-missing`} className="px-2 py-1.5 text-[11px] text-zinc-500">
              The diff is no longer in the chat.
            </p>
          ) : view && view.lines.length === 0 ? (
            <p id={`${id}-empty`} className="px-2 py-1.5 text-[11px] text-zinc-500">
              No line changes.
            </p>
          ) : view ? (
            <div id={`${id}-rows`} className="max-h-72 overflow-auto font-mono text-[11px] leading-[1.45]">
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
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
