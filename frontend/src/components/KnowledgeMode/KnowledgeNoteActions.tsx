import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowLeftRight, Blocks, ChevronRight, Copy, Ellipsis, FileInput, Pencil, Save, Trash2 } from "lucide-react";
import { SLASH_COMMANDS } from "@/lib/knowledge-templates";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { listVaultComponents } from "./VaultComponent";

const blocks = SLASH_COMMANDS.filter(item => ["checklist", "table", "callout", "dataview", "mermaid"].includes(item.id));

function VaultChoices({ id, root, insert }: { id: string; root: string; insert: (text: string) => void }) {
  const [names, setNames] = useState<string[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void listVaultComponents(root).then(files => {
      if (current) setNames([...new Set(files.map(file => file.name.split(".")[0]))].sort());
    }).catch(reason => {
      if (current) setError(String(reason));
    });
    return () => { current = false; };
  }, [root]);
  return (
    <>
      <ContextMenuSeparator id={id + "-vault-divider"} />
      <div id={id + "-vault"} className="px-3 py-1 text-xs text-zinc-400" role="status">
        {error || (!names ? "Loading components…" : names.length ? "Vault components" : "Add files to .ce-ade-vault/components to use them here.")}
      </div>
      {names?.map(name => (
        <ContextMenuItem id={id + "-vault-" + name} key={name} label={name} title={name} onClick={() => insert("<" + name + " />")} />
      ))}
    </>
  );
}

type Props = {
  paneId: string;
  path: string;
  root?: string | null;
  editable: boolean;
  useTrash: boolean;
  onFlipSides?: () => void;
  onInsert: (text: string) => void;
  onInsertTemplate?: () => void;
  onSave: () => void;
  onRename?: () => void;
  onDelete?: () => void;
};

export function KnowledgeNoteActions({ paneId, path, root, editable, useTrash, onFlipSides, onInsert, onInsertTemplate, onSave, onRename, onDelete }: Props) {
  const id = "knowledge-note-actions-" + paneId;
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [picking, setPicking] = useState(false);
  function open(target: HTMLButtonElement) {
    setPicking(false);
    setAnchor(target.getBoundingClientRect());
  }
  function close() {
    setAnchor(null);
    button.current?.focus({ preventScroll: true });
  }
  function run(action?: () => void) {
    close();
    action?.();
  }
  return (
    <>
      <button
        id={id}
        ref={button}
        type="button"
        title="Note actions"
        aria-label="Note actions"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 aria-expanded:bg-zinc-800 aria-expanded:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-400"
        onClick={event => anchor ? close() : open(event.currentTarget)}
        onKeyDown={event => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            open(event.currentTarget);
          }
        }}
      >
        <Ellipsis id={id + "-icon"} size={16} aria-hidden="true" />
      </button>
      {anchor && (
        <ContextMenu
          id={id + "-menu"}
          key={picking ? "components" : "actions"}
          label={picking ? "Add component" : "Note actions"}
          x={anchor.right}
          y={anchor.bottom + 4}
          alignRight
          triggerRef={button}
          className="max-h-[min(24rem,calc(100vh-1rem))] w-56 overflow-y-auto break-words"
          onClose={() => setAnchor(null)}
          onKeyDown={event => {
            if (event.key === "Tab") close();
            if (event.key === "ArrowLeft" && picking) setPicking(false);
            if (event.key === "ArrowRight" && (event.target as HTMLElement).id === id + "-add") setPicking(true);
          }}
          onEscape={() => {
            if (picking) setPicking(false);
            else close();
            return true;
          }}
        >
          {picking ? <>
            <ContextMenuItem id={id + "-back"} icon={<ArrowLeft />} label="Note actions" onClick={() => setPicking(false)} />
            <ContextMenuSeparator id={id + "-blocks"} />
            {blocks.map(block => (
              <ContextMenuItem id={id + "-" + block.id} key={block.id} label={block.label} onClick={() => run(() => onInsert(block.insert))} />
            ))}
            {root && /\.mdx$/i.test(path) && <VaultChoices id={id} root={root} insert={text => run(() => onInsert(text))} />}
          </> : <>
            <ContextMenuItem id={id + "-add"} icon={<Blocks />} label="Add component" disabled={!editable} trailing={<ChevronRight className="size-3.5" />} onClick={() => setPicking(true)} />
            <ContextMenuItem id={id + "-template"} icon={<FileInput />} label="Insert template" disabled={!editable || !onInsertTemplate} onClick={() => run(onInsertTemplate)} />
            {onFlipSides && <ContextMenuItem id={id + "-flip"} icon={<ArrowLeftRight />} label="Flip sides" onClick={() => run(onFlipSides)} />}
            <ContextMenuSeparator id={id + "-file"} />
            <ContextMenuItem id={id + "-save"} icon={<Save />} label="Save" disabled={!editable} onClick={() => run(onSave)} />
            <ContextMenuItem id={id + "-rename"} icon={<Pencil />} label="Rename note" disabled={!onRename} onClick={() => run(onRename)} />
            <ContextMenuItem id={id + "-copy"} icon={<Copy />} label="Copy path" onClick={() => run(() => void navigator.clipboard.writeText(path))} />
            <ContextMenuSeparator id={id + "-danger"} />
            <ContextMenuItem id={id + "-delete"} icon={<Trash2 />} label={useTrash ? "Move to trash" : "Delete note"} danger disabled={!onDelete} onClick={() => run(onDelete)} />
          </>}
        </ContextMenu>
      )}
    </>
  );
}
