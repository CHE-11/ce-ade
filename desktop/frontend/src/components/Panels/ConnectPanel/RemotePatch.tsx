import { memo, useState } from "react";
import { FileCode2 } from "lucide-react";
import { cn } from "@/lib/cn";
import type { PatchLine } from "@/lib/connect/remote-diff";
import { Button } from "../../Button";

const colors = {
  added: "bg-emerald-500/12 text-emerald-300",
  removed: "bg-red-500/12 text-red-300",
  context: "text-zinc-200",
};

/** Keep the line numbers out of copied code and the file heading in view on long patches. */
export const RemotePatch = memo(function RemotePatch({ rows, single, id = "host-diff" }: { rows: PatchLine[]; single: boolean; id?: string }) {
  const [limit, setLimit] = useState(1500);
  return <div id={id} tabIndex={0} role="region" aria-label="Git diff"
    className="min-h-0 flex-1 overflow-auto bg-zinc-950/40 font-mono text-xs leading-5 select-text focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500">
    {rows.slice(0, limit).map(({ kind, text, before, after }, index) => {
      if (kind === "file") return single ? null : <div key={index}
        className="sticky top-0 flex items-center gap-2 border-y border-zinc-800 bg-zinc-900 px-3 py-1.5 font-sans font-medium text-zinc-100">
        <FileCode2 size={14} className="shrink-0 text-zinc-400"/><span className="wrap-anywhere">{text}</span>
      </div>;
      if (kind === "hunk" || kind === "note") return <div key={index} className={cn("px-3 py-0.5 wrap-anywhere",
        kind === "hunk" ? "bg-sky-500/10 text-sky-400" : "text-zinc-400")}>{text}</div>;
      return <div key={index} className={cn("grid grid-cols-[5ch_5ch_2.5ch_minmax(0,1fr)] pr-2", colors[kind])}>
        <span aria-hidden className="pr-2 text-right text-zinc-400 select-none">{before}</span>
        <span aria-hidden className="border-r border-zinc-700/50 pr-2 text-right text-zinc-400 select-none">{after}</span>
        <span aria-hidden className="text-center font-semibold select-none">{kind === "added" ? "+" : kind === "removed" ? "−" : ""}</span>
        <span className="min-h-5 whitespace-pre-wrap wrap-anywhere [tab-size:4]">{text}</span>
      </div>;
    })}
    {rows.length > limit && <Button id={id === "host-diff" ? "host-more-lines" : id + "-more-lines"} className="m-2 font-sans" size="sm"
      onClick={() => setLimit(limit + 1500)}>Show more lines ({rows.length - limit} remaining)</Button>}
  </div>;
});
