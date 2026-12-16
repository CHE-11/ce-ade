import { useWorkspace } from "../../lib/stores/workspace";
import type { Run } from "../../lib/stores/swarm";
import { cn } from "../../lib/cn";

export function useSwarmCheck(turn: string) {
  return useWorkspace(state => Object.values(state.verifications).find(v => v.turnId === turn && v.status === "running"));
}

export function SwarmVerification({id, run}: {id: string; run: Run}) {
  const live = useSwarmCheck(run.turnId);
  const report = live ?? run.verification;
  if (!report && !run.verificationNote) return null;
  return <section id={id} className="space-y-1.5 rounded-md border border-zinc-800 bg-black/10 p-2">
    {report && <>
      <h4 id={id+"-status"} role="status" className={cn("font-medium",
        report.status === "verified" ? "text-emerald-300" : live ? "text-sky-300" : "text-amber-300")}>
        Verification · {report.status} · {report.summary}
      </h4>
      {report.checks.map((check,i) => <details id={id+"-check-"+i} key={check.id} className="text-zinc-300">
        <summary id={id+"-label-"+i} className="cursor-pointer break-words">
          {check.name} · {check.status}{check.exitCode != null && " · exit " + check.exitCode}
          {check.durationMs > 0 && " · " + (check.durationMs / 1000).toFixed(1) + "s"}
        </summary>
        <p id={id+"-summary-"+i} className="whitespace-pre-wrap break-words text-zinc-400">{check.summary}</p>
      </details>)}
      {!live && run.verification?.assignments.map((a,i) => <div id={id+"-owner-"+i} key={a.file} className="rounded bg-amber-400/5 p-1.5">
        <strong id={id+"-file-"+i} className="break-all text-amber-200">{a.role} · {a.file}</strong>
        <pre id={id+"-issues-"+i} className="whitespace-pre-wrap break-words">{a.issues.join("\n")}</pre>
      </div>)}
    </>}
    {run.verificationNote && <p id={id+"-note"} className="text-zinc-400">{run.verificationNote}</p>}
  </section>;
}
