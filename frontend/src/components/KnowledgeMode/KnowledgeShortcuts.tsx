import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { cn } from "@/lib/cn";
import { setShortcutCapture } from "@/lib/commands";
import { knowledgeKey, knowledgeShortcutLabel, knowledgeShortcutProblem, knowledgeShortcuts } from "@/lib/knowledge-shortcuts";

type Overrides = Record<string, string>;
type Item = typeof knowledgeShortcuts[number];

export function matchingShortcuts(query: string, value: Overrides) {
  const tokens = query.toLowerCase().trim().split(/\s+/);
  return knowledgeShortcuts.filter(item => {
    const text = ("keyboard shortcuts hotkeys " + item.label + " " + knowledgeShortcutLabel(item.id, value)).toLowerCase();
    return tokens.every(token => text.includes(token));
  });
}

export function KnowledgeShortcuts({ items, value, onChange }: {
  items: Item[];
  value: Overrides;
  onChange: (next: Overrides) => void;
}) {
  const [recording, setRecording] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  useEffect(() => {
    if (!recording) return;
    setShortcutCapture(true);
    return () => setShortcutCapture(false);
  }, [recording]);

  function assign(item: Item, key: string) {
    const message = knowledgeShortcutProblem(item.id, key, value);
    if (message) {
      setError({ id: item.id, message });
      return;
    }
    const next = { ...value };
    if (key === item.binding) delete next[item.id];
    else next[item.id] = key;
    setError(null);
    setRecording(null);
    onChange(next);
  }

  const button = "rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:pointer-events-none disabled:opacity-40";
  return (
    <>
      <div id="knowledge-shortcuts-help" className="flex flex-wrap items-center justify-between gap-2 py-2">
        <p id="knowledge-shortcuts-guide" className="min-w-44 flex-1 text-xs leading-5 text-zinc-400">
          Select a shortcut and press a key combination. Escape cancels. Backspace clears it for this vault.
        </p>
        <button id="knowledge-shortcuts-reset" type="button" className={button} disabled={!Object.keys(value).length}
          onClick={() => { setError(null); onChange({}); }}>Reset shortcuts</button>
      </div>
      {items.map(item => {
        const id = "knowledge-shortcut-" + item.id;
        const active = recording === item.id;
        const label = knowledgeShortcutLabel(item.id, value) || "Unassigned";
        return (
          <div id={id} key={item.id} className="py-2">
            <div id={id + "-row"} className="flex min-h-7 items-center gap-2">
              <span id={id + "-label"} className="min-w-0 flex-1 text-sm text-zinc-200">
                {item.label}
                {item.id === "delete-file" && (
                  <span id={id + "-hint"} className="block text-xs text-zinc-400">Confirms deletion of selected files in the tree or the active file in the editor.</span>
                )}
              </span>
              <button
                id={id + "-record"}
                type="button"
                aria-pressed={active}
                aria-label={item.label + ", " + (active ? "press keys" : label)}
                className={cn(button, "min-w-24 border border-zinc-700 bg-zinc-950 tabular-nums", active && "border-sky-500 text-sky-300")}
                onClick={() => { setError(null); setRecording(active ? null : item.id); }}
                onBlur={() => setRecording(null)}
                onKeyDown={event => {
                  if (!active || (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.repeat || event.nativeEvent.isComposing) return;
                  if (event.key === "Escape") {
                    setRecording(null);
                    setError(null);
                    return;
                  }
                  const key = knowledgeKey(event.nativeEvent);
                  if (key) assign(item, key === "Backspace" || key === "Delete" ? "" : key);
                  else if (!["Control", "Meta", "Alt", "Shift"].includes(event.key)) {
                    setError({ id: item.id, message: "That key is not supported." });
                  }
                }}
              >
                {active ? "Press keys…" : label}
              </button>
              <button id={id + "-reset"} type="button" title={"Reset " + item.label} aria-label={"Reset " + item.label}
                className={cn(button, "p-1.5")} disabled={value[item.id] === undefined} onClick={() => assign(item, item.binding)}>
                <RotateCcw id={id + "-reset-icon"} size={14} aria-hidden="true" />
              </button>
            </div>
            {error?.id === item.id && <p id={id + "-error"} role="alert" className="mt-1 text-xs text-amber-400">{error.message}</p>}
          </div>
        );
      })}
    </>
  );
}
