import { useEffect, useMemo, useRef, useState } from "react";
import { cancelAgentFileChange, readReviewFile } from "../../lib/agent-file-change";
import { resolveFileReview, type FileReview } from "../../lib/agent-file-review";
import { repoForPath } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { messageOf } from "../../lib/tree";
import { headFile } from "../../lib/workbench-client";
import { FileChangeCard } from "./FileChangeCard";

type Props = {
  id: string;
  project: string;
  repos: string[];
  agent: string;
  session: string;
  path: string;
  changedAt: number;
  running: boolean;
  compactSource?: boolean;
  diff?: { oldText: string | null; newText?: string };
};

export function AgentFileChange({ id, project, repos, agent, session, path, changedAt, running, diff, compactSource }: Props) {
  const location = repoForPath(repos, project, path);
  const repo = location?.repo;
  const relative = location?.path;
  const row = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  // A watcher can report hundreds of paths. Only read files as their rows approach the viewport.
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "100px" });
    observer.observe(row.current!);
    return () => observer.disconnect();
  }, []);

  const request = useMemo(() => ({ oldText: diff?.oldText, newText: diff?.newText }),
    [project, agent, session, path, changedAt, running, diff?.oldText, diff?.newText, repo, relative]);
  const [result, setResult] = useState<{ request: typeof request; review?: FileReview; error?: string }>();
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void resolveFileReview(request.oldText, request.newText,
      async () => (await readReviewFile(project, path))?.text ?? null,
      async () => {
        if (!repo || !relative) throw new Error("No Git repository or recorded edit for this file.");
        return headFile(repo, relative);
      },
    ).then(
      review => { if (active) setResult({ request, review }); },
      error => { if (active) setResult({ request, error: messageOf(error) }); },
    );
    return () => { active = false; };
  }, [request, visible, project, path, repo, relative]);

  const current = result?.request === request ? result : undefined;
  const review = current?.review;
  const target = { agent, session, changedAt };
  return (
    <div id={`${id}-container`} ref={row} className="shrink-0">
      <FileChangeCard
        id={id}
        path={path}
        oldText={review?.oldText}
        newText={review?.newText}
        source={review?.source}
        compactSource={compactSource}
        loading={!current}
        error={current?.error}
        onKeep={() => useAgents.getState().clearChanged(target, path)}
        onCancel={async () => {
          if (review) await cancelAgentFileChange(project, path, review, target, location);
        }}
      />
    </div>
  );
}
