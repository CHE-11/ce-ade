import { useState } from "react";
import { formatPropertyValue, noteProperties, parsePropertyInput, setNoteProperty, type PropertyKind } from "@/lib/knowledge-properties";
import type { Frontmatter } from "@/lib/knowledge-wiki";

type Props = {
  id: string;
  frontmatter: Frontmatter;
  text: string;
  onChange: (text: string) => void;
};

export function KnowledgeProperties({ id, frontmatter, text, onChange }: Props) {
  const properties = noteProperties(frontmatter);
  const [draftKey, setDraftKey] = useState("");
  const [draftValue, setDraftValue] = useState("");
  return (
    <div id={id} className="border-b border-zinc-800 px-4 py-2">
      <p id={id + "-label"} className="mb-1 text-[11px] text-zinc-500">Properties</p>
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
              className="h-7 min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none"
              onChange={event => onChange(setNoteProperty(text, property.key, parsePropertyInput(property.kind, event.target.value)))}
            />
          )}
        </label>
      ))}
      <div id={id + "-add"} className="mt-1 flex items-center gap-2">
        <input id={id + "-add-key"} value={draftKey} placeholder="Property" className="h-7 w-24 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none" onChange={event => setDraftKey(event.target.value)} />
        <input id={id + "-add-value"} value={draftValue} placeholder="Value" className="h-7 min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none" onChange={event => setDraftValue(event.target.value)} />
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
  );
}
