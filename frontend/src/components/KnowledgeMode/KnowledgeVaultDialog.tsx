import { FolderOpen, FolderPlus } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { vaultName } from "@/lib/knowledge-recent";

type Props = {
  opening: boolean;
  error: string;
  onClearError: () => void;
  recent: string[];
  onOpen: (newName?: string) => Promise<void>;
  onRecent: (path: string) => Promise<void>;
};

const action = "inline-flex h-8 items-center justify-center gap-2 rounded-md px-3 text-xs font-medium focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-50";
const primary = cn(action, "bg-zinc-100 text-zinc-900 enabled:hover:bg-zinc-200");
const secondary = cn(action, "border border-zinc-700 text-zinc-200 enabled:hover:bg-zinc-800");

export function KnowledgeVaultDialog({ opening, error, onClearError, recent, onOpen, onRecent }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const invalid = trimmed === "." || trimmed === ".." || /[\\/]/.test(trimmed);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useLayoutEffect(() => {
    if (!opening && !busy) dialog.current?.querySelector<HTMLElement>(creating ? "input" : "button")?.focus();
  }, [opening, creating, busy]);

  async function pick(request: () => Promise<void>) {
    if (opening || busy) return;
    onClearError();
    setBusy(true);
    try {
      await request();
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      id="knowledge-vault-dialog"
      ref={dialog}
      data-covers-browser=""
      aria-modal="true"
      aria-labelledby="knowledge-vault-title"
      onCancel={event => event.preventDefault()}
      className="m-auto max-h-[90vh] w-96 max-w-[92vw] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-5 text-zinc-100 shadow-2xl backdrop:bg-black/60"
    >
      <h2 id="knowledge-vault-title" className="text-base font-medium">{creating ? "Create a vault" : "Select a vault"}</h2>
      {opening ? (
        <p id="knowledge-vault-opening" role="status" className="mt-2 text-sm text-zinc-400">Opening vault…</p>
      ) : creating ? (
        <form id="knowledge-vault-create-form" className="mt-4" onSubmit={event => {
          event.preventDefault();
          if (trimmed && !invalid) void pick(() => onOpen(trimmed));
        }}>
          <label id="knowledge-vault-name-label" htmlFor="knowledge-vault-name" className="block text-xs text-zinc-300">Vault name</label>
          <input
            id="knowledge-vault-name"
            className="mt-1 h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 text-sm outline-none focus:border-sky-500"
            value={name}
            onChange={event => setName(event.target.value)}
            aria-invalid={invalid}
            aria-describedby="knowledge-vault-name-hint"
            disabled={busy}
            spellCheck={false}
            required
          />
          <p id="knowledge-vault-name-hint" className="mt-2 text-xs text-zinc-400">
            {invalid ? "Enter a folder name without a path." : "Choose where to create the new vault folder."}
          </p>
          <div id="knowledge-vault-create-actions" className="mt-4 flex flex-wrap justify-end gap-2">
            <button id="knowledge-vault-back" type="button" className={secondary} disabled={busy} onClick={() => { onClearError(); setCreating(false); }}>Back</button>
            <button id="knowledge-vault-location" type="submit" className={primary} disabled={!trimmed || invalid || busy}>Choose location…</button>
          </div>
        </form>
      ) : (
        <>
          <p id="knowledge-vault-description" className="mt-1 text-sm text-zinc-400">Open a folder of notes or create a new vault.</p>
          <div id="knowledge-vault-actions" className="mt-4 flex flex-wrap gap-2">
            <button id="knowledge-vault-open" type="button" className={primary} disabled={busy} onClick={() => void pick(() => onOpen())}>
              <FolderOpen id="knowledge-vault-open-icon" size={15} aria-hidden="true" />Open vault
            </button>
            <button id="knowledge-vault-create" type="button" className={secondary} disabled={busy} onClick={() => { onClearError(); setCreating(true); }}>
              <FolderPlus id="knowledge-vault-create-icon" size={15} aria-hidden="true" />Create vault
            </button>
          </div>
          {recent.length > 0 && (
            <div id="knowledge-vault-recent" role="group" aria-labelledby="knowledge-vault-recent-title" className="mt-5 border-t border-zinc-800 pt-4">
              <h3 id="knowledge-vault-recent-title" className="mb-1 text-xs font-medium text-zinc-400">Recent vaults</h3>
              {recent.map((path, index) => (
                <button
                  id={"knowledge-vault-recent-" + index}
                  key={path}
                  type="button"
                  title={path}
                  disabled={busy}
                  className="group -mx-2 flex w-[calc(100%+1rem)] flex-col rounded px-2 py-1.5 text-left text-xs enabled:hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-50"
                  onClick={() => void pick(() => onRecent(path))}
                >
                  <span id={"knowledge-vault-recent-name-" + index} className="max-w-full truncate">{vaultName(path)}</span>
                  <span id={"knowledge-vault-recent-path-" + index} className="max-w-full truncate text-zinc-400 group-focus-visible:wrap-anywhere group-focus-visible:whitespace-normal">{path}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {!opening && error && <p id="knowledge-vault-error" role="alert" className="mt-3 text-xs wrap-anywhere text-red-300">{error}</p>}
    </dialog>
  );
}
