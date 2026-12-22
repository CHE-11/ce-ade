import { listGithubIssues } from "../../../lib/git-client";
import { GithubPanel, type GithubPanelProps } from "../GithubPanel/GithubPanel";

export function IssuesPanel(props: GithubPanelProps) {
  return <GithubPanel {...props} tool="issues" loadItems={listGithubIssues} />;
}
