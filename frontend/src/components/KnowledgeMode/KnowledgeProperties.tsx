import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatPropertyValue, noteProperties, parsePropertyInput, setNoteProperty, type PropertyKind } from "@/lib/knowledge-properties";
import type { Frontmatter } from "@/lib/knowledge-wiki";
import { readState, writeState } from "@/lib/workspace-state";

const COLLAPSED = "knowledge-properties-collapsed";

type Props = {
  id: string;
  frontmatter: Frontmatter;
  text: string;
  /** Lets the block fold down to its heading. The choice is remembered. */
  collapsible?: boolean;
  onChange: (text: string) => void;
};

export function KnowledgeProperties({ id, frontmatter, text, collapsible = false, onChange }: Props) {
  const properties = noteProperties(frontmatter);
  const [draftKey, setDraftKey] = useState("");
  const [draftValue, setDraftValue] = useState("");
  const [folded, setFolded] = useState(() => readState(COLLAPSED, true));
  const open = !collapsible || !folded;
  return (
    <div id={id} className={cn("border-b border-zinc-800 py-2", collapsible ? "px-4" : "px-3")}>
      {collapsible && (
        <button
          id={id + "-toggle"}
          type="button"
          aria-expanded={open}
          aria-controls={open ? id + "-body" : undefined}
          title={open ? "Collapse properties" : "Expand properties"}
          className="-ml-1 flex h-6 items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-400"
          onClick={() => {
            setFolded(open);
            writeState(COLLAPSED, open);
          }}
        >
          <ChevronRight id={id + "-toggle-icon"} size={12} aria-hidden="true" className={cn("motion-safe:transition-transform", open && "rotate-90")} />
          <span id={id + "-label"}>Properties</span>
          {properties.length > 0 && <span id={id + "-count"} className="text-zinc-500">{properties.length}</span>}
        </button>
      )}
      {open && (
        <div id={id + "-body"} className={cn(collapsible && "mt-1")}>
          {properties.map(property => (
            <label id={id + "-" + property.key} key={property.key} className="mb-1 flex items-center gap-2 text-xs text-zinc-300">
              <span id={id + "-" + property.key + "-name"} className="w-24 shrink-0 truncate text-zinc-500">{property.key}</span>
              {property.kind === "checkbox" ? (
                <input
                  id={id + "-" + property.key + "-input"}
                  type="checkbox"
                  checked={property.value === true}
                  onChange={event => onChange(setNoteProperty(text, property.key, event.target.checked))}
                />
              ) : (
                <input
                  id={id + "-" + property.key + "-input"}
                  value={formatPropertyValue(property.value)}
                  className="h-7 min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none focus-visible:border-sky-400"
                  onChange={event => onChange(setNoteProperty(text, property.key, parsePropertyInput(property.kind, event.target.value)))}
                />
              )}
            </label>
          ))}
          <div id={id + "-add"} className={cn("mt-1 flex gap-2", collapsible ? "items-center" : "flex-wrap items-center")}>
            <input id={id + "-add-key"} value={draftKey} placeholder="Property" className="h-7 w-24 max-w-full rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none focus-visible:border-sky-400" onChange={event => setDraftKey(event.target.value)} />
            <input id={id + "-add-value"} value={draftValue} placeholder="Value" className="h-7 min-w-0 flex-1 basis-16 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none focus-visible:border-sky-400" onChange={event => setDraftValue(event.target.value)} />
            <button
              id={id + "-add-button"}
              type="button"
              className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
              onClick={() => {
                if (!draftKey.trim()) return;
                const kind: PropertyKind = draftValue === "true" || draftValue === "false" ? "checkbox" : "text";
                onChange(setNoteProperty(text, draftKey.trim(), parsePropertyInput(kind, draftValue)));
                setDraftKey("");
                setDraftValue("");
              }}
            >
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
