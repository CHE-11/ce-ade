import { usePrompts } from "../../lib/editor-actions";
import { fileName } from "../../lib/paths";
import { domId } from "../../lib/tree";
import { Button } from "../Button";
import { Dialog } from "../Dialogs/Dialog";

/** The unsaved-changes and save-conflict prompts, plus a short-lived error notice. */
export function EditorPrompts() {
  const unsaved = usePrompts((state) => state.unsaved);
  const conflict = usePrompts((state) => state.conflict);
  return (
    <>
      <Dialog
        id="unsaved-dialog"
        title={unsaved && unsaved.paths.length === 1 ? `Save changes to ${fileName(unsaved.paths[0])}?` : "Save your changes?"}
        open={unsaved !== null}
        onClose={() => unsaved?.resolve("cancel")}
        onEnter={() => unsaved?.resolve("save")}
        panelClassName="max-w-md"
      >
        {unsaved ? (
          <div id="unsaved-dialog-content" className="flex flex-col gap-3 text-sm text-zinc-300">
            <p id="unsaved-dialog-copy">
              {unsaved.paths.length === 1
                ? `Your edits will be lost if you ${unsaved.action} without saving.`
                : `${unsaved.paths.length} files have unsaved edits. They will be lost if you ${unsaved.action} without saving.`}
            </p>
            {unsaved.paths.length > 1 ? (
              <ul id="unsaved-dialog-files" className="max-h-40 overflow-auto rounded-md border border-zinc-800 bg-zinc-950/50 px-3 py-2 font-mono text-xs">
                {unsaved.paths.map((path) => (
                  <li id={domId("unsaved-file", path)} key={path} className="truncate" title={path}>
                    {path}
                  </li>
                ))}
              </ul>
            ) : null}
            <div id="unsaved-dialog-actions" className="flex justify-end gap-2">
              <Button id="unsaved-dialog-cancel" variant="ghost" onClick={() => unsaved.resolve("cancel")}>
                Cancel
              </Button>
              <Button id="unsaved-dialog-discard" variant="outline" onClick={() => unsaved.resolve("discard")}>
                Don't save
              </Button>
              <Button id="unsaved-dialog-save" variant="primary" onClick={() => unsaved.resolve("save")}>
                {unsaved.paths.length === 1 ? "Save" : "Save all"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
      <Dialog
        id="conflict-dialog"
        title="File changed on disk"
        open={conflict !== null}
        onClose={() => conflict?.resolve("cancel")}
        panelClassName="max-w-md"
      >
        {conflict ? (
          <div id="conflict-dialog-content" className="flex flex-col gap-3 text-sm text-zinc-300">
            <p id="conflict-dialog-copy">
              <span id="editor-conflict-file" className="font-mono text-zinc-100">{fileName(conflict.path)}</span> changed on disk after you opened it. Overwrite it with your
              version, or reload and lose your edits?
            </p>
            <div id="conflict-dialog-actions" className="flex justify-end gap-2">
              <Button id="conflict-dialog-cancel" variant="ghost" onClick={() => conflict.resolve("cancel")}>
                Cancel
              </Button>
              <Button id="conflict-dialog-reload" variant="outline" onClick={() => conflict.resolve("reload")}>
                Reload from disk
              </Button>
              <Button id="conflict-dialog-overwrite" variant="destructive" onClick={() => conflict.resolve("overwrite")}>
                Overwrite
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
