import { useEffect, useMemo, useRef, useState } from "react";
import { fuzzyScore } from "@/lib/commands";
import { cn } from "@/lib/cn";

export type PaletteItem = {
  id: string;
  label: string;
  detail?: string;
  group: string;
  run: (options?: { newPane?: boolean }) => void;
};

type Props = {
  open: boolean;
  mode: "files" | "commands";
  items: PaletteItem[];
  onClose: () => void;
  queryHint?: string;
  onCreate?: (query: string, newPane?: boolean) => void;
  onAsk?: (question: string) => void;
};

export function KnowledgePalette({ open, mode, items, onClose, onCreate, onAsk }: Props) {
  const [query, setQuery] = useState(mode === "commands" ? ">" : "");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery(mode === "commands" ? ">" : "");
    setSelected(0);
    const timer = window.setTimeout(() => input.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, mode]);

  const commandMode = query.startsWith(">");
  const needle = commandMode ? query.slice(1).trim() : query.trim();
  const rows = useMemo(() => {
    const pool = items.filter(item => commandMode ? item.group === "Commands" : item.group !== "Commands" || !needle);
    const matched = pool
      .map(item => ({ item, score: fuzzyScore(item.label + " " + (item.detail ?? ""), needle) }))
      .filter(row => row.score > 0)
      .sort((left, right) => right.score - left.score || left.item.label.localeCompare(right.item.label))
      .slice(0, 40)
      .map(row => row.item);
    if (!commandMode && needle && onCreate && !matched.some(item => item.label.toLowerCase() === needle.toLowerCase())) {
      matched.push({ id: "create:" + needle, label: "Create " + needle, detail: "New note", group: "Notes", run: options => onCreate(needle, options?.newPane) });
    }
    if (!commandMode && needle && onAsk) {
      matched.push({ id: "ask:" + needle, label: "Ask vault: " + needle, detail: "Chat", group: "Notes", run: () => onAsk(needle) });
    }
    return matched;
  }, [items, commandMode, needle, onCreate, onAsk]);

  useEffect(() => { setSelected(0); }, [query]);

  if (!open) return null;

  function accept(index: number, newPane = false) {
    const row = rows[index];
    if (!row) return;
    onClose();
    row.run({ newPane });
  }

  return (
    <div id="knowledge-palette-backdrop" className="fixed inset-0 z-50 flex justify-center bg-black/30 pt-[12vh]" onMouseDown={onClose}>
      <div
        id="knowledge-palette"
        role="dialog"
        aria-modal="true"
        aria-label={commandMode ? "Command palette" : "Quick switcher"}
        className="flex max-h-[60vh] w-full max-w-xl flex-col self-start overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 shadow-2xl"
        onMouseDown={event => event.stopPropagation()}
      >
        <input
          id="knowledge-palette-input"
          ref={input}
          value={query}
          spellCheck={false}
          autoComplete="off"
          placeholder={commandMode ? "Type a command" : "Open a note, create one, or type > for commands"}
          className="border-b border-zinc-800 bg-transparent px-3 py-2 text-sm text-zinc-100 outline-none"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape") { event.preventDefault(); onClose(); }
            else if (event.key === "ArrowDown") { event.preventDefault(); setSelected(current => Math.min(rows.length - 1, current + 1)); }
            else if (event.key === "ArrowUp") { event.preventDefault(); setSelected(current => Math.max(0, current - 1)); }
            else if (event.key === "Enter") { event.preventDefault(); accept(selected, event.ctrlKey || event.metaKey || event.shiftKey); }
          }}
        />
        <div id="knowledge-palette-list" className="min-h-0 overflow-auto py-1">
          {rows.map((row, index) => (
            <button
              id={"knowledge-palette-row-" + index}
              key={row.id}
              type="button"
              className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm", index === selected ? "bg-zinc-800 text-white" : "text-zinc-300 hover:bg-zinc-800/70")}
              onMouseEnter={() => setSelected(index)}
              onClick={event => accept(index, event.ctrlKey || event.metaKey || event.shiftKey)}
            >
              <span id={"knowledge-palette-label-" + index} className="min-w-0 flex-1 truncate">{row.label}</span>
              {row.detail && <span id={"knowledge-palette-detail-" + index} className="truncate text-[11px] text-zinc-500">{row.detail}</span>}
            </button>
          ))}
          {!rows.length && <p id="knowledge-palette-empty" className="px-3 py-2 text-xs text-zinc-500">No matches.</p>}
        </div>
      </div>
    </div>
  );
}
