import { useEffect, useState } from "react";
import type { TaskProgress } from "../../../../types/workbench";
import { taskSnapshot } from "../../lib/workbench-client";

const pending = (task: TaskProgress) => ["running", "starting", "stopping", "restarting", "partial"].includes(task.state);

export function TaskProgressCard({ id, project, initial }: { id: string; project: string; initial: TaskProgress }) {
  const [task, setTask] = useState(initial);
  const [elapsed, setElapsed] = useState(0);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setTask(initial);
    setNotice("");
    setElapsed(0);
    if (!pending(initial)) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let runId = initial.runId;
    let failures = 0;
    const started = Date.now();
    const poll = async () => {
      try {
        const next = await taskSnapshot(project, initial.name);
        if (disposed) return;
        if (runId !== null && next.runId !== runId) {
          setNotice("This run was replaced or is no longer available.");
          return;
        }
        runId ??= next.runId;
        setTask(next);
        setElapsed(Math.floor((Date.now() - started) / 1000));
        setNotice("");
        failures = 0;
        if (!pending(next)) return;
      } catch {
        if (disposed) return;
        failures += 1;
        if (failures >= 3) {
          setNotice("Task status is unavailable. Check the Tasks panel.");
          return;
        }
      }
      if (!disposed) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [project, initial]);

  const waiting = !notice && pending(task);
  return (
    <div id={id} className="border-t border-zinc-800 px-2 py-1.5" role="status">
      <p id={`${id}-state`} className={task.state === "failed" || task.state === "partial" || notice ? "text-amber-300" : "text-zinc-400"}>
        Task {task.name}: {notice || task.state}
        {waiting ? ` · waiting ${elapsed}s` : task.exitCode !== null ? ` · exit ${task.exitCode}` : ""}
      </p>
      {task.error ? <p id={`${id}-error`} className="text-red-400">{task.error}</p> : null}
      {task.log.length > 0 ? (
        <details id={`${id}-details`} className="mt-1">
          <summary id={`${id}-summary`} className="cursor-pointer text-zinc-500">Latest task output</summary>
          <pre id={`${id}-log`} className="max-h-48 overflow-auto whitespace-pre-wrap text-zinc-400">{task.log.slice(-20).join("\n")}</pre>
        </details>
      ) : null}
    </div>
  );
}
