import { listPullRequests } from "../../../lib/git-client";
import { GithubPanel, type GithubPanelProps } from "../GithubPanel/GithubPanel";

async function loadPullRequests(path: string) {
  const result = await listPullRequests(path, "open", "all");
  if (result.notice) throw new Error(result.notice);
  return { nodes: result.pulls, totalCount: result.total };
}

export function PullRequestsPanel(props: GithubPanelProps) {
  return <GithubPanel {...props} tool="pullRequests" loadItems={loadPullRequests} />;
}
