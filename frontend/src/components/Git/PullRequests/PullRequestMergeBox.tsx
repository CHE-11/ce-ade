import { CircleAlert, CircleCheck, GitMerge, Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { PullRequestDetail, PullRequestMergeMethod } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { mergePullRequest } from "../../../lib/git-client";
import {
  allowedMergeMethods,
  checksLabel,
  checkTone,
  MERGE_BUTTON_LABELS,
  MERGE_METHOD_LABELS,
  mergeReadiness,
  readMergeMethod,
  reviewLabel,
  storeMergeMethod,
} from "../../../lib/pull-requests";
import { Button } from "../../Button";

type PullRequestMergeBoxProps = {
  path: string;
  detail: PullRequestDetail;
  disabled: boolean;
  working: string | null;
  act: (label: string, work: () => Promise<string>) => Promise<boolean>;
};

export function PullRequestMergeBox({ path, detail, disabled, working, act }: PullRequestMergeBoxProps) {
  const pull = detail.pull;
  const methods = allowedMergeMethods(detail);
  const [preferred, setPreferred] = useState<PullRequestMergeMethod>(readMergeMethod);
  const method = methods.includes(preferred) ? preferred : methods[0];
  const [confirming, setConfirming] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [squashTitle, setSquashTitle] = useState(`${pull.title} (#${pull.number})`);
  const [squashMessage, setSquashMessage] = useState("");
  const readiness = mergeReadiness(detail);
  const blocked = pull.draft || detail.mergeable === false || detail.mergeableState === "dirty";
  const review = reviewLabel(pull.reviewDecision);
  const merging = working === "merge";

  const merge = async () => {
    const ok = await act("merge", () =>
      mergePullRequest(path, {
        number: pull.number,
        method,
        commitTitle: method === "squash" ? squashTitle : null,
        commitMessage: method === "squash" ? squashMessage : null,
        headSha: detail.headSha,
        deleteBranch: detail.sameRepo && deleteBranch,
      }),
    );
    if (ok) setConfirming(false);
  };

  const ReadinessIcon = readiness.tone === "ok" ? CircleCheck : readiness.tone === "warn" ? TriangleAlert : CircleAlert;

  return (
    <section
      id="pr-merge-box"
      className={cn(
        "mt-3 rounded-md border p-3",
        readiness.tone === "ok" ? "border-emerald-900 bg-emerald-950/20" : readiness.tone === "warn" ? "border-amber-900 bg-amber-950/20" : "border-zinc-700 bg-zinc-900/60",
      )}
    >
      <ul id="pr-merge-status" className="flex flex-col gap-1 text-sm">
        <li id="pr-merge-readiness" className="flex items-start gap-2">
          <ReadinessIcon
            id="pr-merge-readiness-icon"
            className={cn("mt-0.5 size-4 shrink-0", readiness.tone === "ok" ? "text-emerald-400" : readiness.tone === "warn" ? "text-amber-400" : "text-red-400")}
          />
          <span id="pr-merge-readiness-text" className="text-zinc-200">
            {readiness.text}
          </span>
        </li>
        <li id="pr-merge-checks" className={cn("pl-6 text-xs", checkTone(pull.checks))}>
          {checksLabel(pull.checks)}
          {detail.checks.length > 0 ? ` (${detail.checks.filter((check) => check.state === "success").length} of ${detail.checks.length} passed)` : ""}
        </li>
        {review ? (
          <li
            id="pr-merge-review"
            className={cn("pl-6 text-xs", pull.reviewDecision === "approved" ? "text-emerald-400" : pull.reviewDecision === "changes_requested" ? "text-red-400" : "text-amber-300")}
          >
            {review}
          </li>
        ) : null}
      </ul>

      <div id="pr-merge-controls" className="mt-3 flex flex-col gap-2">
        <div id="pr-merge-method-row" className="flex flex-wrap items-center gap-2">
          <select
            id="pr-merge-method"
            aria-label="Merge method"
            value={method}
            disabled={disabled || confirming}
            onChange={(event) => {
              const next = event.target.value as PullRequestMergeMethod;
              setPreferred(next);
              storeMergeMethod(next);
            }}
            className="h-7 rounded-md border border-zinc-700 bg-zinc-900 px-1.5 text-xs text-zinc-200"
          >
            {methods.map((option) => (
              <option id={`pr-merge-method-${option}`} key={option} value={option}>
                {MERGE_METHOD_LABELS[option]}
              </option>
            ))}
          </select>
          {detail.sameRepo ? (
            <label id="pr-merge-delete-label" className="flex items-center gap-1.5 text-xs text-zinc-300">
              <input
                id="pr-merge-delete"
                type="checkbox"
                className="size-3.5 accent-sky-500"
                checked={deleteBranch}
                disabled={disabled || confirming}
                onChange={(event) => setDeleteBranch(event.target.checked)}
              />
              Delete {pull.head} after merging
            </label>
          ) : null}
        </div>
        {method === "squash" ? (
          <div id="pr-merge-squash" className="flex flex-col gap-1.5">
            <input
              id="pr-merge-squash-title"
              value={squashTitle}
              onChange={(event) => setSquashTitle(event.target.value)}
              disabled={disabled}
              aria-label="Squash commit title"
              className="h-7 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100"
            />
            <textarea
              id="pr-merge-squash-message"
              value={squashMessage}
              onChange={(event) => setSquashMessage(event.target.value)}
              disabled={disabled}
              rows={3}
              placeholder="Commit description (optional)"
              aria-label="Squash commit description"
              className="resize-y rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-600"
            />
          </div>
        ) : null}
        {confirming ? (
          <div id="pr-merge-confirm" className="flex flex-wrap items-center gap-2 rounded-md bg-zinc-900 px-2 py-1.5">
            <span id="pr-merge-confirm-text" className="min-w-0 flex-1 text-xs text-zinc-300">
              {MERGE_BUTTON_LABELS[method]} #{pull.number} into {pull.base} on GitHub
              {detail.checkedOut ? `, then switch to ${pull.base} and pull it` : ""}?
            </span>
            <Button id="pr-merge-confirm-cancel" size="sm" disabled={merging} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button id="pr-merge-confirm-ok" variant="primary" size="sm" className="bg-emerald-600 hover:bg-emerald-500" disabled={disabled} onClick={() => void merge()}>
              {merging ? <Loader2 id="pr-merge-confirm-spinner" className="size-3.5 animate-spin" /> : <GitMerge id="pr-merge-confirm-icon" className="size-3.5" />}
              Confirm merge
            </Button>
          </div>
        ) : (
          <div id="pr-merge-actions" className="flex">
            <Button
              id="pr-merge-button"
              variant="primary"
              size="sm"
              className="bg-emerald-600 hover:bg-emerald-500"
              disabled={disabled || blocked || (method === "squash" && !squashTitle.trim())}
              title={blocked ? readiness.text : undefined}
              onClick={() => setConfirming(true)}
            >
              <GitMerge id="pr-merge-button-icon" className="size-3.5" />
              {MERGE_BUTTON_LABELS[method]}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
