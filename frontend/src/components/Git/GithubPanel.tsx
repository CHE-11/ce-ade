import { ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { GithubIssueList } from "../../../../types/git";
import { listGithubIssues, listPullRequests, openGithubUrl } from "../../lib/git-client";
import { TOOL_LABELS } from "../../lib/stores/layout";
import { messageOf } from "../../lib/tree";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { Button } from "../Button";

type Tool = "issues" | "pullRequests";

async function loadItems(tool: Tool, path: string): Promise<GithubIssueList> {
  if (tool === "issues") return listGithubIssues(path);
  const result = await listPullRequests(path, "open", "all");
  if (result.notice) throw new Error(result.notice);
  return { nodes: result.pulls, totalCount: result.total };
}

export function GithubPanel({ tool, workspace, ui, instance }: {
  tool: Tool;
  workspace: Workspace;
  ui: GitUi;
  instance: string;
}) {
  const path = workspace.activePath;
  const status = workspace.activeStatus;
  const id = instance+"-"+tool;
  const [revision, refresh] = useState(0);
  return (
    <section id={id} className="flex min-h-0 flex-1 flex-col text-xs">
      <header id={id+"-header"} className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <h2 id={id+"-title"} className="font-medium">{TOOL_LABELS[tool]}</h2>
        <span id={id+"-repo"} className="ml-auto truncate text-zinc-400" title={path ?? undefined}>{status?.name}</span>
        <Button id={id+"-refresh"} variant="ghost" size="xs" disabled={!path} title="Refresh" aria-label="Refresh" onClick={() => refresh(n => n + 1)}>
          <RefreshCw id={id+"-icon"} className="size-3.5" />
        </Button>
      </header>
      {path && status?.github && !status.gist ? (
        <OpenItems key={JSON.stringify([path, tool, revision])} id={id} path={path} tool={tool} ui={ui} />
      ) : (
        <p id={id+"-empty"} className="p-3 text-zinc-400">{status?.error || "Select a GitHub repository in Source Control."}</p>
      )}
    </section>
  );
}

function OpenItems({ id, path, tool, ui }: { id: string; path: string; tool: Tool; ui: GitUi }) {
  const [data, setData] = useState<GithubIssueList>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    loadItems(tool, path).then(
      result => { if (current) setData(result); },
      reason => { if (current) setError(messageOf(reason)); },
    );
    return () => { current = false; };
  }, [tool, path]);

  return (
    <div id={id+"-list"} className="min-h-0 overflow-auto">
      {error && <p id={id+"-error"} role="alert" className="p-3 text-red-400">{error}</p>}
      {!error && <p id={id+"-count"} role="status" className="px-3 py-2 text-zinc-400">
        {!data ? "Loading…" : !data.totalCount ? "No open "+(tool === "issues" ? "issues" : "pull requests") :
          data.totalCount > data.nodes.length ? `Latest ${data.nodes.length} of ${data.totalCount} open` : `${data.totalCount} open`}
      </p>}
      {data?.nodes.map(item => (
        <button id={id+"-"+item.number} key={item.number} type="button"
          className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-zinc-800 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500"
          title={tool === "issues" ? "Open issue on GitHub" : "Review pull request"}
          onClick={() => {
            if (tool === "pullRequests") ui.openPullRequests(item.number, path);
            else void openGithubUrl(item.url).catch(reason => setError(messageOf(reason)));
          }}>
          <span id={id+"-number-"+item.number} className="text-zinc-400">#{item.number}</span>
          <span id={id+"-title-"+item.number} className="min-w-0 flex-1 wrap-anywhere">{item.title}</span>
          {tool === "issues" && <ExternalLink id={id+"-link-"+item.number} className="size-3 shrink-0 text-zinc-400" />}
        </button>
      ))}
    </div>
  );
}
