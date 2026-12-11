import { FileQuestion, RefreshCw, TriangleAlert } from "lucide-react";
import { saveFile } from "../../lib/editor-actions";
import { reloadDocument, saveDocument } from "../../lib/monaco/documents";
import { fileName } from "../../lib/paths";
import type { DocState } from "../../lib/stores/editor";
import { Button } from "../Button";

type BinaryProps = {
  path: string;
  doc: DocState;
  onOpenExternal: () => void;
};

export function BinaryNotice({ path, doc, onOpenExternal }: BinaryProps) {
  const message =
    doc.status === "tooLarge"
      ? "This file is too large to open in the editor."
      : doc.status === "error"
        ? (doc.error ?? "This file could not be opened.")
        : "This file is binary and cannot be shown as text.";
  return (
    <div id="binary-notice" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center">
      <FileQuestion id="binary-notice-icon" size={40} strokeWidth={1.25} className="text-zinc-600" />
      <p id="binary-notice-name" className="text-sm font-medium text-zinc-200">
        {fileName(path)}
      </p>
      <p id="binary-notice-message" className="max-w-sm text-xs text-zinc-500">
        {message}
      </p>
      <Button id="binary-notice-open" size="sm" onClick={onOpenExternal}>
        Open in default app
      </Button>
    </div>
  );
}

export function DocumentLoading({ id = "document-loading" }: { id?: string }) {
  return (
    <div id={id} className="flex min-h-0 flex-1 items-center justify-center text-xs text-zinc-500">
      Opening…
    </div>
  );
}

/** Shown above an editor whose file changed or vanished on disk, or whose save was refused. */
export function DiskChangedBar({ project, path, doc }: { project: string; path: string; doc: DocState }) {
  if (!doc.diskChanged && !doc.deleted && !doc.conflict) return null;
  const message = doc.deleted
    ? "This file was deleted on disk. Save to create it again."
    : doc.conflict
      ? "The file changed on disk since you opened it, so it was not saved."
      : "The file changed on disk and you have unsaved edits.";
  return (
    <div id="disk-changed-bar" className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
      <TriangleAlert id="disk-changed-icon" size={14} strokeWidth={1.75} className="shrink-0" />
      <span id="disk-changed-message" className="min-w-0 flex-1 truncate">
        {message}
      </span>
      {doc.deleted ? (
        <Button id="disk-changed-save" size="xs" onClick={() => void saveFile(path)}>
          Save
        </Button>
      ) : (
        <>
          <Button id="disk-changed-reload" size="xs" onClick={() => void reloadDocument(project, path)}>
            <RefreshCw id="disk-changed-reload-icon" size={12} strokeWidth={1.75} />
            Reload from disk
          </Button>
          <Button id="disk-changed-overwrite" size="xs" variant="ghost" onClick={() => void saveDocument(project, path, true)}>
            Keep mine and overwrite
          </Button>
        </>
      )}
    </div>
  );
}
