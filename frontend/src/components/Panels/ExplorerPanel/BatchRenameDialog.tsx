import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../../lib/monaco/options";
import { monaco, setupMonaco } from "../../../lib/monaco/setup";
import { MONACO_THEME } from "../../../lib/monaco/theme";
import { fileName } from "../../../lib/paths";
import { useSettings } from "../../../lib/stores/settings";
import { messageOf } from "../../../lib/tree";
import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";
import type { MoveOpenFiles } from "../../../lib/paths";
import { batchRename, type BatchFile } from "./BatchRename";

export type { BatchFile };

type Props = { id: string; files: BatchFile[]; moveOpenFiles?: MoveOpenFiles; onClose: () => void; onApplied: () => void };

export function BatchRenameDialog({ id, files, moveOpenFiles, onClose, onApplied }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<ReturnType<typeof monaco.editor.create> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  async function save() {
    const instance = editor.current;
    if (!instance || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    instance.updateOptions({ readOnly: true });
    try {
      await batchRename(files, instance.getValue(), moveOpenFiles);
      onApplied();
    } catch (cause) {
      saving.current = false;
      setBusy(false);
      setError(messageOf(cause));
      editor.current?.updateOptions({ readOnly: false });
    }
  }

  useEffect(() => {
    if (!host.current) return;
    setupMonaco();
    const instance = monaco.editor.create(host.current, {
      ...BASE_EDITOR_OPTIONS,
      ...editorOptions(useSettings.getState().editor),
      automaticLayout: true,
      theme: MONACO_THEME,
      value: files.map((file) => fileName(file.relativePath)).join("\n"),
      language: "plaintext",
      ariaLabel: "New file and folder names",
      minimap: { enabled: false },
      wordWrap: "off",
      lineNumbers: "on",
      scrollBeyondLastLine: false,
    });
    editor.current = instance;
    instance.focus();
    return () => {
      editor.current = null;
      instance.dispose();
    };
  }, [files]);

  return createPortal(
    <Dialog id={id} title="Batch Rename" open onClose={() => { if (!saving.current) onClose(); }}>
      <p id={id + "-help"} className="mb-3 text-xs text-zinc-300">
        Edit {files.length} names in selection order, one per line. Taken names get _1, _2 and so on. For files, the number goes before the extension.
      </p>
      <div
        id={id + "-editor"}
        ref={host}
        className="h-[42vh] overflow-hidden rounded border border-zinc-700"
        onKeyDownCapture={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            event.stopPropagation();
            void save();
          }
        }}
      />
      {error && <p id={id + "-error"} role="alert" className="mt-2 text-xs wrap-anywhere text-red-400">{error}</p>}
      <div id={id + "-actions"} className="mt-3 flex justify-end gap-2">
        <Button id={id + "-cancel"} variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button id={id + "-save"} variant="primary" disabled={busy} onClick={() => void save()}>
          {busy ? "Renaming…" : "Save and rename"}
        </Button>
      </div>
    </Dialog>,
    document.body,
  );
}
