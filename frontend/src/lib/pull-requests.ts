import type { PullRequestCheckState, PullRequestDetail, PullRequestMergeMethod, PullRequestSummary, RepoStatus } from "../../../types/git";

const MERGE_METHOD_KEY = "ce-ade.pr-merge-method";

export type PullRequestActionResult = { ok: true; message: string } | { ok: false; error: string };

/** Runs a pull request action, records it in the activity log, and refreshes the repository. */
export type RunPullRequestAction = (work: () => Promise<string>) => Promise<PullRequestActionResult>;

export function readMergeMethod(): PullRequestMergeMethod {
  try {
    const stored = localStorage.getItem(MERGE_METHOD_KEY);
    if (stored === "merge" || stored === "squash" || stored === "rebase") {
      return stored;
    }
  } catch {
    return "merge";
  }
  return "merge";
}

export function storeMergeMethod(method: PullRequestMergeMethod) {
  try {
    localStorage.setItem(MERGE_METHOD_KEY, method);
  } catch {
    // The choice is only a convenience.
  }
}

export function allowedMergeMethods(detail: PullRequestDetail): PullRequestMergeMethod[] {
  const methods: PullRequestMergeMethod[] = [];
  if (detail.allowMerge) methods.push("merge");
  if (detail.allowSquash) methods.push("squash");
  if (detail.allowRebase) methods.push("rebase");
  return methods.length > 0 ? methods : ["merge"];
}

export const MERGE_METHOD_LABELS: Record<PullRequestMergeMethod, string> = {
  merge: "Create a merge commit",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

export const MERGE_BUTTON_LABELS: Record<PullRequestMergeMethod, string> = {
  merge: "Merge pull request",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

export function stateLabel(pull: PullRequestSummary) {
  if (pull.state === "merged") return "Merged";
  if (pull.state === "closed") return "Closed";
  return pull.draft ? "Draft" : "Open";
}

export function stateTone(pull: PullRequestSummary) {
  if (pull.state === "merged") return "text-violet-300 bg-violet-950";
  if (pull.state === "closed") return "text-red-300 bg-red-950";
  return pull.draft ? "text-zinc-300 bg-zinc-800" : "text-emerald-300 bg-emerald-950";
}

export function checkTone(state: PullRequestCheckState | "success" | "failure" | "pending" | null) {
  switch (state) {
    case "success":
      return "text-emerald-400";
    case "failure":
      return "text-red-400";
    case "pending":
      return "text-amber-400";
    default:
      return "text-zinc-500";
  }
}

export function checksLabel(state: PullRequestSummary["checks"]) {
  switch (state) {
    case "success":
      return "All checks passed";
    case "failure":
      return "Some checks failed";
    case "pending":
      return "Checks are running";
    default:
      return "No checks";
  }
}

export function reviewLabel(decision: PullRequestSummary["reviewDecision"]) {
  switch (decision) {
    case "approved":
      return "Approved";
    case "changes_requested":
      return "Changes requested";
    case "review_required":
      return "Review required";
    default:
      return null;
  }
}

/** One line that says whether the PR can merge now, and why not. */
export function mergeReadiness(detail: PullRequestDetail): { tone: "ok" | "warn" | "block"; text: string } {
  if (detail.pull.draft) {
    return { tone: "block", text: "This pull request is a draft. Mark it ready for review before merging." };
  }
  if (detail.mergeable === false || detail.mergeableState === "dirty") {
    return { tone: "block", text: "This branch has conflicts with the base branch. Resolve them before merging." };
  }
  if (detail.mergeable === null) {
    return { tone: "warn", text: "GitHub is still checking whether this can merge. Refresh in a moment." };
  }
  switch (detail.mergeableState) {
    case "clean":
      return { tone: "ok", text: "Ready to merge." };
    case "blocked":
      return { tone: "block", text: "Branch rules block this merge until the required reviews or checks pass." };
    case "behind":
      return { tone: "warn", text: "The head branch is behind the base branch. It can still merge if the rules allow it." };
    case "unstable":
      return { tone: "warn", text: "Some checks failed or have not finished. It can still merge if the rules allow it." };
    case "has_hooks":
      return { tone: "ok", text: "Ready to merge. Hooks will run on GitHub." };
    default:
      return { tone: "warn", text: "GitHub did not report a merge status. Merging may still work." };
  }
}

/** Whether the checked-out branch can be offered as a new pull request, and why not. */
export function pullRequestAvailability(status: RepoStatus | null): { canCreate: boolean; reason: string } {
  if (!status || status.error) return { canCreate: false, reason: "Loading repository status…" };
  if (status.github !== true || status.gist) return { canCreate: false, reason: "Pull requests need a GitHub origin remote" };
  if (status.detached) return { canCreate: false, reason: "Check out a branch to open a pull request" };
  if (!status.hasCommits) return { canCreate: false, reason: "Commit something before opening a pull request" };
  if (status.defaultBranch && status.branch === status.defaultBranch) {
    return { canCreate: false, reason: `You are on ${status.defaultBranch}. Create or switch to a branch with your changes first` };
  }
  return { canCreate: true, reason: `Open a pull request from ${status.branch}` };
}

export function shortSha(sha: string) {
  return sha.slice(0, 7);
}
