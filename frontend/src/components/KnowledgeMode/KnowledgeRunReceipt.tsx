import { useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import type { VaultRun, VaultRunFile, VaultRunText, VaultUndoResult } from "../../../../types/git";
import { vaultRunText, vaultRunUndo } from "@/lib/git-client";
import { joinPath } from "@/lib/paths";
import { rememberVaultRun } from "@/lib/stores/knowledge-ai";
import { FileDiff } from "../ChatMode/LocalFileEditor";
import { Dialog } from "../Dialogs/Dialog";

const KIND: Record<VaultRunFile["kind"], string> = { modified: "Edited", created: "Created", deleted: "Removed", renamed: "Renamed" };
const button = "rounded px-1.5 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline focus-visible:outline-sky-400 disabled:opacity-40";

type Props = {
  id: string;
  root: string;
  run: VaultRun;
  onOpen: (path: string) => void;
  /** Notes that undo wrote, renamed or removed. Relative to the vault. */
  onChanged: (paths: string[]) => void;
};

/** What one AI run changed, with a comparison for each note and undo. */
export function KnowledgeRunReceipt({ id, root, run, onOpen, onChanged }: Props) {
  const [diff, setDiff] = useState<{ file: VaultRunFile; text: VaultRunText; later: boolean } | null>(null);
  const [skipped, setSkipped] = useState<VaultUndoResult["skipped"]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const left = run.files.filter(file => !file.undone && !file.yours);

  async function compare(file: VaultRunFile, later: boolean) {
    try {
      setDiff({ file, text: await vaultRunText(root, run.id, file.path), later });
      setError("");
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function undo() {
    if (run.late && !await confirm("ce-ade closed during this turn, so these changes can include edits you made later. Undo them anyway?")) return;
    setBusy(true);
    setError("");
    try {
      const result = await vaultRunUndo(root, run.id);
      rememberVaultRun(result.run);
      setSkipped(result.skipped);
      onChanged(run.files.flatMap(file => file.from ? [file.path, file.from] : [file.path]));
    } catch (caught) {
      setError(String(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id={id} className="rounded border border-zinc-800 px-2 py-1.5 text-xs">
      <div id={id + "-header"} className="flex items-center gap-1">
        <span id={id + "-title"} className="min-w-0 flex-1 truncate text-zinc-300">{run.files.length === 1 ? "1 note changed" : run.files.length + " notes changed"}</span>
        {left.length > 0
          ? <button id={id + "-undo"} type="button" disabled={busy} className={button} onClick={() => void undo()}>{busy ? "Undoing…" : "Undo all"}</button>
          : <span id={id + "-undone"} className="text-[11px] text-zinc-500">{run.files.some(file => file.undone) ? "Undone" : "Kept"}</span>}
      </div>
      <ul id={id + "-files"} className="mt-1 max-h-48 overflow-y-auto">
        {run.files.map((file, index) => {
          const key = id + "-file-" + index;
          const reason = skipped.find(item => item.path === file.path)?.reason;
          return (
            <li id={key} key={file.path}>
              <div id={key + "-row"} className="flex items-center gap-1">
                <span id={key + "-kind"} className="w-12 shrink-0 text-[11px] text-zinc-500">{file.undone ? "Undone" : KIND[file.kind]}</span>
                <button id={key + "-open"} type="button" title={file.from ? file.from + " → " + file.path : file.path} disabled={(file.kind === "deleted") !== file.undone} className="min-w-0 flex-1 truncate text-left text-zinc-200 hover:underline disabled:text-zinc-500 disabled:no-underline" onClick={() => onOpen(joinPath(root, file.undone && file.from ? file.from : file.path))}>{file.path}</button>
                <button id={key + "-diff"} type="button" aria-label={"Show changes to " + file.path} className={button} onClick={() => void compare(file, false)}>Diff</button>
              </div>
              {(file.yours || reason) && (
                <p id={key + "-note"} className="flex items-center gap-1 pl-13 text-[11px] text-amber-200">
                  <span id={key + "-reason"} className="min-w-0 flex-1">{reason ?? "You also saved this note during the run, so undo keeps it."}</span>
                  <button id={key + "-compare"} type="button" aria-label={"Compare your version of " + file.path} className={button} onClick={() => void compare(file, true)}>Compare</button>
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {run.partial && <p id={id + "-partial"} className="mt-1 text-[11px] text-amber-200">Some files were too large to record. Changes to them cannot be undone here.</p>}
      {error && <p id={id + "-error"} role="alert" className="mt-1 text-[11px] text-red-300">{error}</p>}
      <Dialog id={id + "-dialog"} title={diff ? (diff.later ? "AI version and your version of " : "Changes to ") + diff.file.path : ""} open={Boolean(diff)} onClose={() => setDiff(null)} panelClassName="max-w-4xl"
        headerActions={<button id={id + "-dialog-close"} type="button" className={button} onClick={() => setDiff(null)}>Close</button>}>
        {diff && (
          <div id={id + "-dialog-body"} className="flex h-[60vh] flex-col">
            <FileDiff id={id + "-dialog-diff"} before={(diff.later ? diff.text.after : diff.text.before) ?? ""} after={(diff.later ? diff.text.current : diff.text.after) ?? ""} />
          </div>
        )}
      </Dialog>
    </div>
  );
}
