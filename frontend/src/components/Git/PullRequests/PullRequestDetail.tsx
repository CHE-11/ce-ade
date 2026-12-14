import { Check, Download, ExternalLink, GitPullRequestDraft, Loader2, Pencil, RefreshCw, RotateCcw, X, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import type { PullRequestDetail as PullRequestDetailData } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import {
  checkoutPullRequest,
  pullRequestDetail,
  setPullRequestDraft,
  updatePullRequest,
} from "../../../lib/git-client";
import { openAppLink } from "../../../lib/open-link";
import { shortSha, stateLabel, stateTone, type RunPullRequestAction } from "../../../lib/pull-requests";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { messageOf } from "../../../lib/tree";
import { Button } from "../../Button";
import { PullRequestChecks } from "./PullRequestChecks";
import { PullRequestConversation } from "./PullRequestConversation";
import { PullRequestFiles } from "./PullRequestFiles";

type DetailTab = "conversation" | "commits" | "files" | "checks";

type PullRequestDetailProps = {
  path: string;
  number: number;
  reloadToken: number;
  busy: boolean;
  run: RunPullRequestAction;
  onChanged: () => void;
};

export function PullRequestDetail({ path, number, reloadToken, busy, run, onChanged }: PullRequestDetailProps) {
  const [detail, setDetail] = useState<PullRequestDetailData | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>("conversation");
  const [localToken, setLocalToken] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [shown, setShown] = useState({ path, number });

  if (shown.path !== path || shown.number !== number) {
    setShown({ path, number });
    setDetail(null);
    setLoadError(null);
    setActionError(null);
    setNotice(null);
    setTab("conversation");
    setEditingTitle(false);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    pullRequestDetail(path, number)
      .then((next) => {
        if (cancelled) return;
        setDetail(next);
        setLoadError(null);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setLoadError(messageOf(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, number, reloadToken, localToken]);

  const reload = () => setLocalToken((token) => token + 1);

  const act = async (label: string, work: () => Promise<string>) => {
    setWorking(label);
    setActionError(null);
    setNotice(null);
    const result = await run(work);
    setWorking(null);
    if (result.ok) {
      setNotice(result.message);
      reload();
      onChanged();
      return true;
    }
    setActionError(result.error);
    return false;
  };

  const openOnGithub = (url: string) => {
    void openAppLink(url).catch((caught: unknown) => setActionError(messageOf(caught)));
  };

  if (!detail) {
    return (
      <section id="pr-detail" className="flex min-w-0 flex-1 items-center justify-center">
        {loadError ? (
          <div id="pr-detail-load-error-wrap" className="flex flex-col items-center gap-2 px-6 text-center">
            <p id="pr-detail-load-error" className="text-sm text-red-400">
              {loadError}
            </p>
            <Button id="pr-detail-load-retry" size="sm" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : (
          <p id="pr-detail-loading" className="text-sm text-zinc-500">
            Loading pull request #{number}…
          </p>
        )}
      </section>
    );
  }

  const pull = detail.pull;
  const open = pull.state === "open";
  const disabled = busy || working !== null;
  const tabs: { id: DetailTab; label: string; count: number | null }[] = [
    { id: "conversation", label: "Conversation", count: detail.timeline.length },
    { id: "commits", label: "Commits", count: detail.commits.length },
    { id: "files", label: "Files", count: detail.files.length },
    { id: "checks", label: "Checks", count: detail.checks.length },
  ];

  return (
    <section id="pr-detail" data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header id="pr-detail-header" className="border-b border-zinc-800 px-4 py-3">
        {editingTitle ? (
          <form
            id="pr-detail-title-form"
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const title = titleDraft.trim();
              if (!title || title === pull.title) {
                setEditingTitle(false);
                return;
              }
              void act("title", () => updatePullRequest(path, { number, title })).then((ok) => {
                if (ok) setEditingTitle(false);
              });
            }}
          >
            <input
              id="pr-detail-title-input"
              autoFocus
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setEditingTitle(false);
                }
              }}
              aria-label="Pull request title"
              className="h-8 min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 text-sm text-zinc-100"
            />
            <Button id="pr-detail-title-save" type="submit" variant="primary" size="sm" disabled={disabled || !titleDraft.trim()}>
              Save
            </Button>
            <Button id="pr-detail-title-cancel" size="sm" onClick={() => setEditingTitle(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <div id="pr-detail-title-row" className="flex items-start gap-2">
            <h3 id="pr-detail-title" className="min-w-0 flex-1 text-base font-semibold text-zinc-100">
              {pull.title || "(no title)"} <span id="pr-detail-number" className="font-normal text-zinc-500">#{pull.number}</span>
            </h3>
            {pull.state !== "merged" ? (
              <Button
                id="pr-detail-title-edit"
                variant="ghost"
                size="xs"
                className="size-6 px-0"
                disabled={disabled}
                aria-label="Edit title"
                title="Edit title"
                onClick={() => {
                  setTitleDraft(pull.title);
                  setEditingTitle(true);
                }}
              >
                <Pencil id="pr-detail-title-edit-icon" className="size-3.5" />
              </Button>
            ) : null}
          </div>
        )}
        <div id="pr-detail-meta" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
          <span id="pr-detail-state" className={cn("rounded px-1.5 py-0.5 font-medium", stateTone(pull))}>
            {stateLabel(pull)}
          </span>
          <span id="pr-detail-summary">
            <span id="pr-detail-author" className="text-zinc-200">
              {pull.author}
            </span>{" "}
            wants to merge {detail.commits.length}
            {detail.commitsTruncated ? "+" : ""} {detail.commits.length === 1 ? "commit" : "commits"} into{" "}
            <span id="pr-detail-base" className="rounded bg-zinc-800 px-1 text-zinc-200">
              {pull.base}
            </span>{" "}
            from{" "}
            <span id="pr-detail-head" className="rounded bg-zinc-800 px-1 text-sky-300">
              {pull.crossRepo && pull.headRepo ? `${pull.headRepo}:${pull.head}` : pull.head}
            </span>
          </span>
          <span id="pr-detail-updated" title={absoluteTime(pull.updatedAt)}>
            updated {relativeTime(pull.updatedAt)}
          </span>
          <span id="pr-detail-size" className="tabular-nums">
            <span id="pr-detail-additions" className="text-emerald-400">
              +{pull.additions}
            </span>{" "}
            <span id="pr-detail-deletions" className="text-red-400">
              −{pull.deletions}
            </span>
          </span>
          {pull.labels.map((label) => (
            <span
              id={`pr-detail-label-${label.name.replace(/[^a-zA-Z0-9]+/g, "-")}`}
              key={label.name}
              className="rounded-full border px-1.5 text-[11px]"
              style={/^[0-9a-fA-F]{6}$/.test(label.color) ? { borderColor: `#${label.color}`, color: `#${label.color}` } : undefined}
            >
              {label.name}
            </span>
          ))}
        </div>
        <div id="pr-detail-actions" className="mt-2 flex flex-wrap items-center gap-1.5">
          {detail.checkedOut ? (
            <span id="pr-detail-checked-out" className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-950 px-2 text-xs text-emerald-300">
              <Check id="pr-detail-checked-out-icon" className="size-3.5" />
              Checked out
            </span>
          ) : open || detail.sameRepo ? (
            <Button
              id="pr-detail-checkout"
              size="sm"
              disabled={disabled}
              title={detail.sameRepo ? `Fetch ${pull.head} and switch to it` : `Fetch this pull request into a local branch and switch to it`}
              onClick={() => void act("checkout", () => checkoutPullRequest(path, number))}
            >
              {working === "checkout" ? <Loader2 id="pr-detail-checkout-spinner" className="size-3.5 animate-spin" /> : <Download id="pr-detail-checkout-icon" className="size-3.5" />}
              <span id="pr-detail-checkout-label">Check out</span>
            </Button>
          ) : null}
          {open ? (
            <Button
              id="pr-detail-draft"
              size="sm"
              disabled={disabled}
              title={pull.draft ? "Let reviewers know this is ready" : "Mark this as work in progress"}
              onClick={() => void act("draft", () => setPullRequestDraft(path, number, !pull.draft))}
            >
              {working === "draft" ? <Loader2 id="pr-detail-draft-spinner" className="size-3.5 animate-spin" /> : <GitPullRequestDraft id="pr-detail-draft-icon" className="size-3.5" />}
              <span id="pr-detail-draft-label">{pull.draft ? "Ready for review" : "Convert to draft"}</span>
            </Button>
          ) : null}
          {open ? (
            <Button
              id="pr-detail-close"
              size="sm"
              disabled={disabled}
              title="Close without merging"
              onClick={() => void act("close", () => updatePullRequest(path, { number, state: "closed" }))}
            >
              {working === "close" ? <Loader2 id="pr-detail-close-spinner" className="size-3.5 animate-spin" /> : <XCircle id="pr-detail-close-icon" className="size-3.5" />}
              <span id="pr-detail-close-label">Close</span>
            </Button>
          ) : pull.state === "closed" ? (
            <Button
              id="pr-detail-reopen"
              size="sm"
              disabled={disabled}
              onClick={() => void act("reopen", () => updatePullRequest(path, { number, state: "open" }))}
            >
              {working === "reopen" ? <Loader2 id="pr-detail-reopen-spinner" className="size-3.5 animate-spin" /> : <RotateCcw id="pr-detail-reopen-icon" className="size-3.5" />}
              <span id="pr-detail-reopen-label">Reopen</span>
            </Button>
          ) : null}
          <Button id="pr-detail-open-github" variant="ghost" size="sm" onClick={() => openOnGithub(pull.url)} title={pull.url}>
            <ExternalLink id="pr-detail-open-github-icon" className="size-3.5" />
            <span id="pr-detail-open-github-label">Open on GitHub</span>
          </Button>
          <Button
            id="pr-detail-refresh"
            variant="ghost"
            size="xs"
            className="size-7 px-0"
            disabled={loading}
            onClick={reload}
            aria-label="Refresh this pull request"
            title="Refresh this pull request"
          >
            {loading ? <Loader2 id="pr-detail-refresh-spinner" className="size-3.5 animate-spin" /> : <RefreshCw id="pr-detail-refresh-icon" className="size-3.5" />}
          </Button>
        </div>
        {actionError ? (
          <p id="pr-detail-error" className="mt-2 flex items-start gap-2 text-sm text-red-400">
            <span id="pr-detail-error-text" className="min-w-0 flex-1">
              {actionError}
            </span>
            <button id="pr-detail-error-dismiss" type="button" aria-label="Dismiss" onClick={() => setActionError(null)} className="text-red-300 hover:text-red-200">
              <X id="pr-detail-error-dismiss-icon" className="size-3.5" />
            </button>
          </p>
        ) : notice ? (
          <p id="pr-detail-notice" className="mt-2 text-sm text-emerald-400">
            {notice}
          </p>
        ) : null}
      </header>
      <div id="pr-detail-tabs" role="tablist" aria-label="Pull request sections" className="flex gap-1 border-b border-zinc-800 px-3">
        {tabs.map((item) => (
          <button
            id={`pr-detail-tab-${item.id}`}
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              "-mb-px flex items-center gap-1.5 border-b-2 border-transparent px-2.5 py-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100",
              tab === item.id && "border-sky-500 text-zinc-100",
            )}
          >
            {item.label}
            {item.count !== null ? (
              <span id={`pr-detail-tab-${item.id}-count`} className="rounded-full bg-zinc-800 px-1.5 text-[10px] tabular-nums text-zinc-300">
                {item.count}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {tab === "conversation" ? (
        <PullRequestConversation path={path} detail={detail} disabled={disabled} working={working} act={act} onOpenUrl={openOnGithub} />
      ) : tab === "commits" ? (
        <ul id="pr-commits" className="min-h-0 flex-1 overflow-auto">
          {detail.commits.length === 0 ? (
            <li id="pr-commits-empty" className="px-4 py-4 text-sm text-zinc-500">
              No commits.
            </li>
          ) : (
            detail.commits.map((commit) => (
              <li id={`pr-commit-${commit.sha}`} key={commit.sha} className="flex items-center gap-3 border-b border-zinc-900 px-4 py-2 text-sm">
                <span id={`pr-commit-subject-${commit.sha}`} className="min-w-0 flex-1 truncate text-zinc-200" title={commit.subject}>
                  {commit.subject || "(no message)"}
                </span>
                <span id={`pr-commit-author-${commit.sha}`} className="shrink-0 text-xs text-zinc-500">
                  {commit.author}
                </span>
                <span id={`pr-commit-date-${commit.sha}`} className="shrink-0 text-xs text-zinc-500" title={absoluteTime(commit.date)}>
                  {relativeTime(commit.date)}
                </span>
                {commit.url ? (
                  <button
                    id={`pr-commit-sha-${commit.sha}`}
                    type="button"
                    title="Open this commit on GitHub"
                    onClick={() => openOnGithub(commit.url)}
                    className="shrink-0 font-mono text-xs text-sky-400 hover:text-sky-300 hover:underline"
                  >
                    {shortSha(commit.sha)}
                  </button>
                ) : (
                  <span id={`pr-commit-sha-${commit.sha}`} className="shrink-0 font-mono text-xs text-zinc-500">
                    {shortSha(commit.sha)}
                  </span>
                )}
              </li>
            ))
          )}
          {detail.commitsTruncated ? (
            <li id="pr-commits-truncated" className="px-4 py-2 text-xs text-zinc-500">
              Only the first {detail.commits.length} commits are shown.
            </li>
          ) : null}
        </ul>
      ) : tab === "files" ? (
        <PullRequestFiles files={detail.files} truncated={detail.filesTruncated} />
      ) : (
        <PullRequestChecks checks={detail.checks} onOpenUrl={openOnGithub} />
      )}
    </section>
  );
}
