import { useMemo, useState } from "react";
import type { GraphSymbol, GraphLink } from "../../../../../types/git";
import { neighbor, why, type Row } from "./code-graph-utils";
import type { View } from "./useCodeGraphView";
import { GraphWindow } from "./GraphWindow";

type Props = {
  rows: Row[];
  v: View;
  update: (p: Partial<View>) => void;
  select: (s: GraphSymbol) => void;
  site: (e: GraphLink) => void;
};

type Header = { label: string; count: number; reason: string };

export function CodeGraphRelationships({ rows, v, update, select, site }: Props) {
  const [closed, setClosed] = useState(new Set<string>());
  const entries = useMemo(() => {
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const label = [row.incoming ? "Incoming" : "Outgoing",
        row.edge.relation.toLowerCase(), row.edge.confidence].join(" · ");
      const list = groups.get(label) ?? [];
      list.push(row);
      groups.set(label, list);
    }
    const items: (Row | Header)[] = [];
    for (const [label, list] of groups) {
      items.push({ label, count: list.length, reason: why[list[0].edge.confidence] });
      if (!closed.has(label)) items.push(...list);
    }
    return items;
  }, [rows, closed]);

  function render(i: number) {
    const item = entries[i];
    if ("label" in item) {
      const { label, count, reason } = item;
      return <button className="block w-full border-t border-zinc-800 text-left"
        aria-expanded={!closed.has(label)} title={label + " · " + reason}
        onClick={() => {
          const next = new Set(closed);
          if (!next.delete(label)) next.add(label);
          setClosed(next);
        }}>
        <span className="block truncate">{closed.has(label) ? "▸" : "▾"} {label} ({count})</span>
        <span className="block truncate text-zinc-400">{reason}</span>
      </button>;
    }
    const n = neighbor(item);
    const e = item.edge;
    const line = "block h-7 w-full truncate text-left";
    return <>
      <button className={line} disabled={!n} title={n?.path ?? e.spelling}
        onClick={() => n && select(n)}>{n?.name ?? e.spelling}</button>
      <button className={line + " text-zinc-400"} onClick={() => site(e)} title={e.source.path}>
        Open reference · {e.source.path.split("/").pop()}:{e.line}
      </button>
      {e.candidates.map(c => <button key={c.path + c.id} className={line} title={c.path}
        onClick={() => select(c)}>Candidate · {c.name} · {c.path.split("/").pop()}:{c.line}</button>)}
    </>;
  }

  return <div className="flex min-h-40 min-w-0 flex-1 flex-col p-2">
    <input className="mb-2 w-full" placeholder="Filter relationships" aria-label="Filter relationships"
      value={v.filter} onChange={e => update({filter: e.target.value, scroll: 0})}/>
    <GraphWindow heights={entries.map(item => "label" in item ? 52 : 60 + 28 * item.edge.candidates.length)}
      render={render} scroll={v.scroll} onScroll={scroll => update({scroll})}/>
  </div>;
}
