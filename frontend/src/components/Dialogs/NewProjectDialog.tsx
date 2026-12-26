import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { createProject, patchAppSettings } from "../../lib/git-client";
import { joinPath } from "../../lib/paths";
import { useSettings } from "../../lib/stores/settings";
import { showToast } from "../../lib/stores/toasts";
import { messageOf, pickedFolderPath } from "../../lib/tree";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

const fieldClass =
  "min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

type NewProjectDialogStore = {
  open: boolean;
  openDialog: () => void;
  closeDialog: () => void;
};

export const useNewProjectDialog = create<NewProjectDialogStore>((set) => ({
  open: false,
  openDialog: () => set({ open: true }),
  closeDialog: () => set({ open: false }),
}));

type NewProjectDialogProps = {
  onCreated: (path: string) => Promise<void>;
};

export function NewProjectDialog({ onCreated }: NewProjectDialogProps) {
  const open = useNewProjectDialog((state) => state.open);
  const closeDialog = useNewProjectDialog((state) => state.closeDialog);
  const defaultFolder = useSettings((state) => state.settings?.defaultProjectsFolder ?? "");
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setParent(defaultFolder.trim());
    setSaveAsDefault(!defaultFolder.trim());
    setError(null);
    setCreating(false);
    window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 0);
  }, [open, defaultFolder]);

  if (!open) return null;

  const trimmedName = name.trim();
  const trimmedParent = parent.trim();
  const previewPath = trimmedParent && trimmedName ? joinPath(trimmedParent, trimmedName) : "";

  const requestClose = () => {
    if (creating) return;
    closeDialog();
  };

  const browse = async () => {
    setError(null);
    try {
      const picked = await openFolder({
        directory: true,
        multiple: false,
        title: "Choose parent folder for new project",
        defaultPath: trimmedParent || undefined,
      });
      const path = pickedFolderPath(picked);
      if (path) {
        setParent(path);
      }
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const submit = async () => {
    if (!trimmedName) {
      setError("Enter a project name.");
      return;
    }
    if (!trimmedParent) {
      setError("Choose a parent folder or set a default new project folder in App Settings.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const createdPath = await createProject(trimmedParent, trimmedName);
      if (saveAsDefault && !defaultFolder.trim()) {
        try {
          await patchAppSettings({ defaultProjectsFolder: trimmedParent });
          await useSettings.getState().load();
        } catch {
          // Non-fatal: the project was already created.
        }
      }
      await onCreated(createdPath);
      showToast(`Created project ${trimmedName}`);
      closeDialog();
    } catch (caught) {
      setError(messageOf(caught));
      setCreating(false);
    }
  };

  return (
    <Dialog id="new-project-dialog" title="New project" open onClose={requestClose}>
      <form
        id="new-project-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p id="new-project-copy" className="text-sm text-zinc-300">
          Creates a new Git-tracked folder with a default <code id="new-project-gitignore-code" className="font-mono text-xs text-zinc-200">.gitignore</code> and opens it as a project.
        </p>

        <label
          id="new-project-name-label"
          htmlFor="new-project-name-input"
          className="mt-4 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase"
        >
          Project name
        </label>
        <input
          id="new-project-name-input"
          ref={nameInputRef}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          autoComplete="off"
          spellCheck={false}
          disabled={creating}
          placeholder="my-project"
          className={`w-full ${fieldClass}`}
        />

        <label
          id="new-project-parent-label"
          htmlFor="new-project-parent-input"
          className="mt-4 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase"
        >
          Location
        </label>
        <div id="new-project-parent-row" className="flex gap-2">
          <input
            id="new-project-parent-input"
            value={parent}
            onChange={(event) => {
              setParent(event.target.value);
              setError(null);
            }}
            autoComplete="off"
            spellCheck={false}
            disabled={creating}
            placeholder="Choose a parent folder"
            className={`${fieldClass} font-mono`}
          />
          <Button id="new-project-browse" type="button" onClick={() => void browse()} disabled={creating}>
            <span id="new-project-browse-label">Browse</span>
          </Button>
        </div>

        {!defaultFolder.trim() ? (
          <label
            id="new-project-save-default-label"
            htmlFor="new-project-save-default"
            className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-zinc-400"
          >
            <input
              id="new-project-save-default"
              type="checkbox"
              checked={saveAsDefault}
              disabled={creating}
              onChange={(event) => setSaveAsDefault(event.target.checked)}
              className="rounded border-zinc-700 bg-zinc-950"
            />
            <span id="new-project-save-default-text">Save as default new project folder</span>
          </label>
        ) : null}

        {previewPath ? (
          <p
            id="new-project-preview"
            className="mt-2.5 truncate font-mono text-xs text-zinc-500"
            title={previewPath}
          >
            {previewPath}
          </p>
        ) : null}

        {error ? (
          <p id="new-project-error" role="alert" className="mt-3 text-sm text-red-400">
            {error}
          </p>
        ) : null}

        <div id="new-project-actions" className="mt-4 flex justify-end gap-2">
          <Button id="new-project-cancel" type="button" variant="ghost" onClick={requestClose} disabled={creating}>
            <span id="new-project-cancel-label">Cancel</span>
          </Button>
          <Button
            id="new-project-submit"
            variant="primary"
            type="submit"
            disabled={creating || !trimmedName || !trimmedParent}
          >
            <span id="new-project-submit-label">{creating ? "Creating…" : "Create project"}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
