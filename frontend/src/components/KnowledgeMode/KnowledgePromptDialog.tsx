import { useEffect, useRef, useState } from "react";
import { Dialog } from "../Dialogs/Dialog";

type Props = {
  open: boolean;
  title: string;
  label: string;
  value?: string;
  confirmLabel?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
};

export function KnowledgePromptDialog({ open, title, label, value = "", confirmLabel = "Save", onSubmit, onClose }: Props) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setDraft(value);
    const timer = window.setTimeout(() => input.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, value]);
  return (
    <Dialog id="knowledge-prompt-dialog" title={title} open={open} onClose={onClose} onEnter={() => { if (draft.trim()) onSubmit(draft.trim()); }}>
      <label id="knowledge-prompt-label" htmlFor="knowledge-prompt-input" className="mb-1 block text-xs text-zinc-400">{label}</label>
      <input
        id="knowledge-prompt-input"
        ref={input}
        value={draft}
        spellCheck={false}
        className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500"
        onChange={event => setDraft(event.target.value)}
      />
      <div id="knowledge-prompt-actions" className="mt-3 flex justify-end gap-2">
        <button id="knowledge-prompt-cancel" type="button" className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800" onClick={onClose}>Cancel</button>
        <button id="knowledge-prompt-save" type="button" className="rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-100 hover:bg-zinc-700" onClick={() => { if (draft.trim()) onSubmit(draft.trim()); }}>{confirmLabel}</button>
      </div>
    </Dialog>
  );
}

export function KnowledgeChoiceDialog({ open, title, items, onPick, onClose }: {
  open: boolean;
  title: string;
  items: { id: string; label: string; detail?: string }[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Dialog id="knowledge-choice-dialog" title={title} open={open} onClose={onClose}>
      <div id="knowledge-choice-list" className="flex max-h-72 flex-col overflow-auto">
        {items.map((item, index) => (
          <button id={"knowledge-choice-" + index} key={item.id} type="button" className="flex items-center justify-between rounded px-2 py-1.5 text-left text-sm text-zinc-200 hover:bg-zinc-800" onClick={() => onPick(item.id)}>
            <span id={"knowledge-choice-label-" + index}>{item.label}</span>
            {item.detail && <span id={"knowledge-choice-detail-" + index} className="text-[11px] text-zinc-500">{item.detail}</span>}
          </button>
        ))}
        {!items.length && <p id="knowledge-choice-empty" className="px-2 py-2 text-xs text-zinc-500">Nothing to choose yet.</p>}
      </div>
    </Dialog>
  );
}
