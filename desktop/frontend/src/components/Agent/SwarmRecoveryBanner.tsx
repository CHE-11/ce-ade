import { useEffect, useState } from "react";
import type { SwarmRecovery } from "../../../../types/git";
import { swarmRecovery } from "../../lib/git-client";
import { useAgents } from "../../lib/stores/agents";

type Props = {
  id: string;
  project: string;
  agent: string;
  session: string;
  recordId: string;
};

export function SwarmRecoveryBanner({ id, project, agent, session, recordId }: Props) {
  const [saved, setSaved] = useState<SwarmRecovery | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSaved(null);
    setError("");
    void swarmRecovery(project, agent, session, recordId).then(value => {
      if (!cancelled) setSaved(value);
    }).catch(reason => {
      if (!cancelled) setError(String(reason));
    });
    return () => { cancelled = true; };
  }, [project, agent, session, recordId]);

  if (!saved && !error) return null;
  const completed = saved?.tasks.filter(t => t.state === "done").length ?? 0;
  const queued = saved?.tasks.filter(t => t.state === "queued").length ?? 0;

  async function dismiss() {
    if (!saved) return;
    setBusy(true);
    try {
      await swarmRecovery(project, agent, session, recordId, saved.turnId);
      setSaved(null);
      setError("");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside id={id} className="mx-3 my-1 max-h-48 shrink-0 overflow-auto rounded-lg border border-violet-400/25 bg-violet-400/5 p-3 text-xs text-zinc-300">
      {saved && <>
        <div id={id+"-heading"} className="flex flex-wrap justify-between gap-1">
          <strong id={id+"-title"} className="text-violet-200">Interrupted Swarm {saved.coding ? "coding" : "research"}</strong>
          <time id={id+"-when"} className="text-zinc-400">{new Date(saved.updatedAt).toLocaleString()}</time>
        </div>
        <details id={id+"-request"} className="my-2">
          <summary id={id+"-summary"} className="cursor-pointer">{completed} complete · {queued} unfinished · View request</summary>
          <p id={id+"-brief"} className="my-2 whitespace-pre-wrap break-words">{saved.brief}</p>
          {saved.tasks.map((task,i) => <p id={id+"-task-"+i} key={i}>{task.role} · {task.state}</p>)}
        </details>
        {saved.worktree ? <p id={id+"-hint"} className="break-words">
          Resume Git worktrees in {saved.worktree.settings.repo || "the project root"} on {saved.worktree.branch} at {saved.worktree.base.slice(0,8)}.
          {" "}Use the same check ({saved.worktree.settings.check}) and setup ({saved.worktree.settings.install || "none"}).
          {" "}Saved commits will be reviewed again.
        </p> : <p id={id+"-hint"}>Review saved findings and assignments before continuing with current settings. {saved.coding ? "Enable parallel coding to resume. Changed files need new drafts. Drafts are reviewed again before automatic integration." : "Files may have changed."}</p>}
        <div id={id+"-actions"} className="mt-2 flex gap-3">
          <button id={id+"-resume"} type="button" disabled={busy} className="rounded bg-violet-400/20 px-2 py-1 text-violet-100 hover:bg-violet-400/30"
            onClick={() => useAgents.getState().send(saved.brief, {
              agent, session, workMode: "swarm", context: [], media: [], resumeSwarm: saved.turnId,
            })}>Review and resume</button>
          <button id={id+"-dismiss"} type="button" disabled={busy} onClick={() => void dismiss()} className="text-zinc-400 hover:text-white">Discard checkpoint</button>
        </div>
      </>}
      {error && <p id={id+"-error"} className="text-amber-300">{error}</p>}
    </aside>
  );
}
