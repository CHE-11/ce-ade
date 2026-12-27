import type { GraphActivity } from "../../../../../types/git";
import { savings, size } from "./code-graph-utils";

export function GraphUsage({ activity }: { activity: GraphActivity[] }) {
  if (!activity.length) {
    return <p>No agent calls in this project’s recent history. Panel searches are excluded.</p>;
  }

  // The activity log is newest first. Status probes never search the graph.
  const lookups = activity.filter(row => row.op !== "status");
  const last = lookups[0] ?? activity[0];
  const matches: GraphActivity[] = [];
  const counts = new Map<string, number>();
  for (const row of lookups) {
    const reason = row.outcome !== "success" ? row.outcome :
      !row.fresh ? "stale" : !row.count ? "empty" : null;
    if (reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    else matches.push(row);
  }
  const followed = matches.filter(row => (row.reads ?? 0) > 0).length;
  const { bytes, baseline, reduction } = savings(matches);
  const checks = activity.length - lookups.length;
  return <div className="space-y-1 break-words tabular-nums">
    {lookups.length ? <>
      <p className="font-medium text-zinc-100">
        {matches.length} of {lookups.length} {lookups.length === 1 ? "lookup" : "lookups"} returned fresh matches
      </p>
      {!!matches.length && <p>{followed} followed by a matching source read</p>}
      {!!counts.size && <p className="text-zinc-400">
        {Array.from(counts, ([reason, count]) => count + " " + reason).join(" · ")}
      </p>}
      {baseline > 0 && <details>
        <summary className="cursor-pointer">
          Estimated context {bytes === baseline ? "unchanged" :
            reduction.replace(/^-/, "") + (bytes > baseline ? " larger" : " smaller")}
        </summary>
        <p className="text-zinc-400">
          Graph results and overlapping reads used {size(bytes)} versus {size(baseline)} for equivalent
          80-line source pages. Only measurable matches count. Pages count once per turn and index version.
          Cost and answer quality are unmeasured.
        </p>
      </details>}
    </> : <p>No agent lookups recorded. Only status checks.</p>}
    <p className="text-zinc-400">
      Last {lookups.length ? "lookup" : "check"} · {last.agent} · {new Date(last.time).toLocaleTimeString()}
      {checks > 0 && <> · {checks} status {checks === 1 ? "check" : "checks"}</>}
    </p>
  </div>;
}
