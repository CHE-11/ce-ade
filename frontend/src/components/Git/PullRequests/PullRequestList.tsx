import { CircleCheck, CircleDot, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, Loader2, MessageSquare, Plus, RefreshCw, Search } from "lucide-react";
import type { PullRequestFilter, PullRequestList as PullRequestListData, PullRequestListState, PullRequestSummary } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { checksLabel, checkTone, reviewLabel } from "../../../lib/pull-requests";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { Button } from "../../Button";

type PullRequestListProps = {
  list: PullRequestListData | null;
  visible: PullRequestSummary[];
  loading: boolean;
  error: string | null;
  listState: PullRequestListState;
  filter: PullRequestFilter;
  query: string;
  selected: number | null;
  canCreate: boolean;
  createTitle: string;
  onListState: (state: PullRequestListState) => void;
  onFilter: (filter: PullRequestFilter) => void;
  onQuery: (query: string) => void;
  onSelect: (number: number) => void;
  onRefresh: () => void;
  onCreate: () => void;
};

const STATES: { id: PullRequestListState; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];

const FILTERS: { id: PullRequestFilter; label: string }[] = [
  { id: "all", label: "Everyone" },
  { id: "mine", label: "Mine" },
  { id: "review_requested", label: "Review requested" },
];

export function PullRequestStateIcon({ id, pull, className }: { id: string; pull: PullRequestSummary; className?: string }) {
  if (pull.state === "merged") {
    return <GitMerge id={id} aria-label="Merged" className={cn("size-4 shrink-0 text-violet-400", className)} />;
  }
  if (pull.state === "closed") {
    return <GitPullRequestClosed id={id} aria-label="Closed" className={cn("size-4 shrink-0 text-red-400", className)} />;
  }
  if (pull.draft) {
    return <GitPullRequestDraft id={id} aria-label="Draft" className={cn("size-4 shrink-0 text-zinc-400", className)} />;
  }
  return <GitPullRequest id={id} aria-label="Open" className={cn("size-4 shrink-0 text-emerald-400", className)} />;
}

function ChecksIcon({ id, state }: { id: string; state: PullRequestSummary["checks"] }) {
  if (state === null) {
    return null;
  }
  const Icon = state === "success" ? CircleCheck : state === "failure" ? CircleX : CircleDot;
  return (
    <span id={id} title={checksLabel(state)} className={cn("inline-flex", checkTone(state))}>
      <Icon id={`${id}-icon`} className="size-3.5" />
    </span>
  );
}

export function PullRequestList({
  list,
  visible,
  loading,
  error,
  listState,
  filter,
  query,
  selected,
  canCreate,
  createTitle,
  onListState,
  onFilter,
  onQuery,
  onSelect,
  onRefresh,
  onCreate,
}: PullRequestListProps) {
  const pulls = list?.pulls ?? [];
  const countLabel = !list
    ? ""
    : query.trim()
      ? `${visible.length} of ${pulls.length}`
      : list.truncated
        ? `${pulls.length} of ${list.total}`
        : `${pulls.length} ${pulls.length === 1 ? "pull request" : "pull requests"}`;

  return (
    <div id="pr-list-pane" data-find-owner="" className="flex min-h-0 flex-1 flex-col">
      <div id="pr-list-toolbar" className="flex flex-col gap-2 border-b border-zinc-800 px-3 py-2">
        <div id="pr-list-toolbar-row" className="flex items-center gap-2">
          <div id="pr-list-states" role="tablist" aria-label="Pull request state" className="flex rounded-md border border-zinc-700 p-0.5">
            {STATES.map((state) => (
              <button
                id={`pr-list-state-${state.id}`}
                key={state.id}
                type="button"
                role="tab"
                aria-selected={listState === state.id}
                onClick={() => onListState(state.id)}
                className={cn(
                  "rounded px-2 py-0.5 text-xs font-medium text-zinc-400 hover:text-zinc-100",
                  listState === state.id && "bg-zinc-700 text-zinc-100",
                )}
              >
                {state.label}
              </button>
            ))}
          </div>
          <select
            id="pr-list-filter"
            aria-label="Show pull requests from"
            value={filter}
            onChange={(event) => onFilter(event.target.value as PullRequestFilter)}
            className="h-7 min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-1.5 text-xs text-zinc-200"
          >
            {FILTERS.map((option) => (
              <option id={`pr-list-filter-${option.id}`} key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <Button
            id="pr-list-refresh"
            variant="ghost"
            size="xs"
            className="size-7 px-0"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh pull requests"
            title="Refresh pull requests"
          >
            {loading ? <Loader2 id="pr-list-refresh-spinner" className="size-3.5 animate-spin" /> : <RefreshCw id="pr-list-refresh-icon" className="size-3.5" />}
          </Button>
        </div>
        <div id="pr-list-toolbar-row-2" className="flex items-center gap-2">
          <label id="pr-list-search-wrap" className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2">
            <Search id="pr-list-search-icon" className="size-3.5 shrink-0 text-zinc-500" />
            <input
              id="pr-list-search"
              data-find-input=""
              type="search"
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder="Filter by title, number, author, or branch"
              aria-label="Filter pull requests"
              className="min-w-0 flex-1 bg-transparent text-xs text-zinc-200 outline-none placeholder:text-zinc-600"
            />
          </label>
          <span id="pr-list-create-wrap" className="inline-flex" title={createTitle}>
            <Button id="pr-list-create" variant="primary" size="sm" onClick={onCreate} disabled={!canCreate} title={createTitle}>
              <Plus id="pr-list-create-icon" className="size-3.5" />
              <span id="pr-list-create-label">New</span>
            </Button>
          </span>
        </div>
        {countLabel ? (
          <p id="pr-list-count" className="text-[11px] text-zinc-500">
            {countLabel}
          </p>
        ) : null}
      </div>
      {list?.notice ? (
        <p id="pr-list-notice" className="px-3 py-4 text-sm text-amber-300">
          {list.notice}
        </p>
      ) : error ? (
        <p id="pr-list-error" className="px-3 py-4 text-sm text-red-400">
          {error}
        </p>
      ) : !list && loading ? (
        <p id="pr-list-loading" className="px-3 py-4 text-sm text-zinc-500">
          Loading pull requests…
        </p>
      ) : visible.length === 0 ? (
        <p id="pr-list-empty" className="px-3 py-4 text-sm text-zinc-500">
          {query.trim() ? `No pull requests match “${query.trim()}”.` : listState === "open" ? "No open pull requests." : "No pull requests."}
        </p>
      ) : (
        <ul id="pr-list" className="min-h-0 flex-1 overflow-auto">
          {visible.map((pull) => {
            const active = pull.number === selected;
            const review = reviewLabel(pull.reviewDecision);
            return (
              <li id={`pr-list-item-${pull.number}`} key={pull.number}>
                <button
                  id={`pr-list-row-${pull.number}`}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(pull.number)}
                  className={cn(
                    "flex w-full items-start gap-2 border-b border-zinc-900 px-3 py-2 text-left hover:bg-zinc-800/80",
                    active && "bg-sky-950/70 hover:bg-sky-950/70",
                  )}
                >
                  <PullRequestStateIcon id={`pr-list-state-icon-${pull.number}`} pull={pull} className="mt-0.5" />
                  <span id={`pr-list-text-${pull.number}`} className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span id={`pr-list-title-${pull.number}`} className="truncate text-sm text-zinc-100" title={pull.title}>
                      {pull.title || "(no title)"}
                    </span>
                    <span id={`pr-list-meta-${pull.number}`} className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-500">
                      <span id={`pr-list-number-${pull.number}`} className="shrink-0 tabular-nums">
                        #{pull.number}
                      </span>
                      <span id={`pr-list-author-${pull.number}`} className="shrink-0">
                        {pull.author}
                      </span>
                      <span id={`pr-list-time-${pull.number}`} className="shrink-0" title={absoluteTime(pull.updatedAt)}>
                        {relativeTime(pull.updatedAt)}
                      </span>
                      <ChecksIcon id={`pr-list-checks-${pull.number}`} state={pull.checks} />
                      {pull.comments > 0 ? (
                        <span id={`pr-list-comments-${pull.number}`} className="inline-flex shrink-0 items-center gap-0.5" title={`${pull.comments} comments`}>
                          <MessageSquare id={`pr-list-comments-icon-${pull.number}`} className="size-3" />
                          {pull.comments}
                        </span>
                      ) : null}
                    </span>
                    <span id={`pr-list-branches-${pull.number}`} className="flex min-w-0 items-center gap-1.5 text-[11px]">
                      <span id={`pr-list-head-${pull.number}`} className="min-w-0 truncate rounded bg-zinc-800 px-1 text-sky-300" title={pull.crossRepo ? `${pull.headRepo}:${pull.head}` : pull.head}>
                        {pull.crossRepo && pull.headRepo ? `${pull.headRepo.split("/")[0]}:${pull.head}` : pull.head}
                      </span>
                      <span id={`pr-list-arrow-${pull.number}`} className="text-zinc-600">
                        →
                      </span>
                      <span id={`pr-list-base-${pull.number}`} className="shrink-0 rounded bg-zinc-800 px-1 text-zinc-300">
                        {pull.base}
                      </span>
                      {review ? (
                        <span
                          id={`pr-list-review-${pull.number}`}
                          className={cn(
                            "shrink-0",
                            pull.reviewDecision === "approved" ? "text-emerald-400" : pull.reviewDecision === "changes_requested" ? "text-red-400" : "text-amber-300",
                          )}
                        >
                          {review}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
