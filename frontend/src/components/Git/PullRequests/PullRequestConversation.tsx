import { Check, ChevronsDownUp, ChevronsUpDown, CircleAlert, Loader2, MessageSquare, Pencil, X } from "lucide-react";
import { useState } from "react";
import type { PullRequestDetail, PullRequestReviewEvent, PullRequestTimelineItem } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { commentPullRequest, reviewPullRequest, updatePullRequest } from "../../../lib/git-client";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { Button } from "../../Button";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestMergeBox } from "./PullRequestMergeBox";

type PullRequestConversationProps = {
  path: string;
  detail: PullRequestDetail;
  disabled: boolean;
  working: string | null;
  act: (label: string, work: () => Promise<string>) => Promise<boolean>;
  onOpenUrl: (url: string) => void;
};

const REVIEW_STATES: Record<NonNullable<PullRequestTimelineItem["state"]>, { label: string; className: string }> = {
  approved: { label: "approved these changes", className: "text-emerald-400" },
  changes_requested: { label: "requested changes", className: "text-red-400" },
  commented: { label: "reviewed", className: "text-zinc-400" },
  dismissed: { label: "left a review that was dismissed", className: "text-zinc-500" },
};

function TimelineIcon({ id, item }: { id: string; item: PullRequestTimelineItem }) {
  if (item.state === "approved") {
    return <Check id={id} className="size-3.5 text-emerald-400" />;
  }
  if (item.state === "changes_requested") {
    return <CircleAlert id={id} className="size-3.5 text-red-400" />;
  }
  return <MessageSquare id={id} className="size-3.5 text-zinc-500" />;
}

export function PullRequestConversation({ path, detail, disabled, working, act, onOpenUrl }: PullRequestConversationProps) {
  const pull = detail.pull;
  const number = pull.number;
  const [editingBody, setEditingBody] = useState(false);
  const [bodyCollapsed, setBodyCollapsed] = useState(false);
  const [bodyDraft, setBodyDraft] = useState("");
  const [comment, setComment] = useState("");

  const submitReview = async (event: PullRequestReviewEvent) => {
    const ok = await act(`review-${event}`, () => reviewPullRequest(path, number, event, comment));
    if (ok) setComment("");
  };

  const submitComment = async () => {
    const ok = await act("comment", () => commentPullRequest(path, number, comment));
    if (ok) setComment("");
  };

  const reviewable = pull.state === "open" && !detail.viewerIsAuthor;
  const hasText = comment.trim().length > 0;
  const hasBody = detail.body.trim().length > 0;

  return (
    <div id="pr-conversation" className="min-h-0 flex-1 overflow-auto px-4 py-3">
      <article id="pr-description" className="rounded-md border border-zinc-800">
        <header id="pr-description-header" className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs text-zinc-400">
          <span id="pr-description-author">
            <span id="pr-description-author-name" className="font-medium text-zinc-200">
              {pull.author}
            </span>{" "}
            opened this <span title={absoluteTime(pull.createdAt)}>{relativeTime(pull.createdAt)}</span>
          </span>
          <div id="pr-description-actions" className="flex items-center gap-1">
            {!editingBody && hasBody ? (
              <Button
                id="pr-description-collapse"
                variant="ghost"
                size="xs"
                aria-expanded={!bodyCollapsed}
                aria-controls="pr-description-body"
                title={bodyCollapsed ? "Show the full description" : "Shrink the description"}
                onClick={() => setBodyCollapsed((collapsed) => !collapsed)}
              >
                {bodyCollapsed ? (
                  <ChevronsUpDown id="pr-description-collapse-icon" className="size-3" />
                ) : (
                  <ChevronsDownUp id="pr-description-collapse-icon" className="size-3" />
                )}
                <span id="pr-description-collapse-label">{bodyCollapsed ? "Expand" : "Collapse"}</span>
              </Button>
            ) : null}
            {!editingBody && pull.state !== "merged" ? (
              <Button
                id="pr-description-edit"
                variant="ghost"
                size="xs"
                disabled={disabled}
                onClick={() => {
                  setBodyDraft(detail.body);
                  setEditingBody(true);
                }}
              >
                <Pencil id="pr-description-edit-icon" className="size-3" />
                <span id="pr-description-edit-label">Edit</span>
              </Button>
            ) : null}
          </div>
        </header>
        {editingBody ? (
          <div id="pr-description-editor" className="flex flex-col gap-2 p-3">
            <textarea
              id="pr-description-input"
              value={bodyDraft}
              onChange={(event) => setBodyDraft(event.target.value)}
              rows={10}
              aria-label="Pull request description"
              className="w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-100"
            />
            <div id="pr-description-editor-actions" className="flex justify-end gap-2">
              <Button id="pr-description-cancel" size="sm" onClick={() => setEditingBody(false)}>
                Cancel
              </Button>
              <Button
                id="pr-description-save"
                variant="primary"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  void act("body", () => updatePullRequest(path, { number, body: bodyDraft })).then((ok) => {
                    if (ok) setEditingBody(false);
                  })
                }
              >
                {working === "body" ? <Loader2 id="pr-description-save-spinner" className="size-3.5 animate-spin" /> : null}
                Save
              </Button>
            </div>
          </div>
        ) : (
          hasBody ? (
            <div id="pr-description-body-frame" className="relative">
              <PullRequestMarkdown
                id="pr-description-body"
                source={detail.body}
                className={cn("px-3 py-2.5", bodyCollapsed && "max-h-24 overflow-hidden")}
                onOpenUrl={onOpenUrl}
              />
              {bodyCollapsed ? (
                <button
                  id="pr-description-collapsed-fade"
                  type="button"
                  aria-label="Show the full description"
                  onClick={() => setBodyCollapsed(false)}
                  className="absolute inset-x-0 bottom-0 h-12 rounded-b-md bg-linear-to-b from-transparent to-zinc-950"
                />
              ) : null}
            </div>
          ) : (
            <div id="pr-description-body" className="px-3 py-2.5 text-sm text-zinc-500 italic">
              No description provided.
            </div>
          )
        )}
      </article>

      {detail.timeline.length > 0 ? (
        <ol id="pr-timeline" className="mt-3 flex flex-col gap-2">
          {detail.timeline.map((item) => {
            const review = item.state ? REVIEW_STATES[item.state] : null;
            return (
              <li id={`pr-timeline-${item.id}`} key={item.id} className="rounded-md border border-zinc-800">
                <header id={`pr-timeline-header-${item.id}`} className="flex items-center gap-2 border-b border-zinc-800/70 bg-zinc-900/60 px-3 py-1.5 text-xs text-zinc-400">
                  <TimelineIcon id={`pr-timeline-icon-${item.id}`} item={item} />
                  <span id={`pr-timeline-author-${item.id}`} className="font-medium text-zinc-200">
                    {item.author}
                  </span>
                  <span id={`pr-timeline-action-${item.id}`} className={review?.className}>
                    {review ? review.label : "commented"}
                  </span>
                  <span id={`pr-timeline-time-${item.id}`} title={absoluteTime(item.createdAt)}>
                    {relativeTime(item.createdAt)}
                  </span>
                  {item.url ? (
                    <button
                      id={`pr-timeline-open-${item.id}`}
                      type="button"
                      onClick={() => onOpenUrl(item.url)}
                      className="ml-auto text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      View on GitHub
                    </button>
                  ) : null}
                </header>
                {item.body.trim() ? (
                  <PullRequestMarkdown id={`pr-timeline-body-${item.id}`} source={item.body} className="px-3 py-2" onOpenUrl={onOpenUrl} />
                ) : (
                  <div id={`pr-timeline-body-${item.id}`} className="px-3 py-2 text-sm text-zinc-500 italic">
                    {item.kind === "review" ? "Left comments on specific lines. View them on GitHub." : "(empty comment)"}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : null}

      {pull.state === "open" ? (
        <PullRequestMergeBox path={path} detail={detail} disabled={disabled} working={working} act={act} />
      ) : (
        <p id="pr-closed-note" className={cn("mt-3 rounded-md border px-3 py-2 text-sm", pull.state === "merged" ? "border-violet-900 bg-violet-950/40 text-violet-200" : "border-red-900 bg-red-950/30 text-red-200")}>
          {pull.state === "merged"
            ? `Merged${detail.mergedBy ? ` by ${detail.mergedBy}` : ""}${detail.mergedAt ? ` ${relativeTime(detail.mergedAt)}` : ""}.`
            : "This pull request is closed. Reopen it to merge."}
        </p>
      )}

      <section id="pr-composer" className="mt-3 rounded-md border border-zinc-800 p-3">
        <label id="pr-composer-label" htmlFor="pr-composer-input" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          {reviewable ? "Comment or review" : "Add a comment"}
        </label>
        <textarea
          id="pr-composer-input"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          rows={4}
          placeholder={reviewable ? "Leave a comment. Approve works without one." : "Leave a comment"}
          className="mt-1.5 w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600"
        />
        <div id="pr-composer-actions" className="mt-2 flex flex-wrap items-center justify-end gap-2">
          {detail.viewerIsAuthor && pull.state === "open" ? (
            <span id="pr-composer-own-note" className="mr-auto text-xs text-zinc-500">
              GitHub does not let you approve your own pull request.
            </span>
          ) : null}
          <Button id="pr-composer-comment" size="sm" disabled={disabled || !hasText} onClick={() => void submitComment()}>
            {working === "comment" ? <Loader2 id="pr-composer-comment-spinner" className="size-3.5 animate-spin" /> : <MessageSquare id="pr-composer-comment-icon" className="size-3.5" />}
            Comment
          </Button>
          {reviewable ? (
            <>
              <Button
                id="pr-composer-request-changes"
                size="sm"
                className="border-red-900 text-red-300 hover:bg-red-950"
                disabled={disabled || !hasText}
                title={hasText ? "Submit a review that asks for changes" : "Write what should change first"}
                onClick={() => void submitReview("REQUEST_CHANGES")}
              >
                {working === "review-REQUEST_CHANGES" ? <Loader2 id="pr-composer-request-spinner" className="size-3.5 animate-spin" /> : <X id="pr-composer-request-icon" className="size-3.5" />}
                Request changes
              </Button>
              <Button
                id="pr-composer-approve"
                variant="primary"
                size="sm"
                className="bg-emerald-600 hover:bg-emerald-500"
                disabled={disabled}
                onClick={() => void submitReview("APPROVE")}
              >
                {working === "review-APPROVE" ? <Loader2 id="pr-composer-approve-spinner" className="size-3.5 animate-spin" /> : <Check id="pr-composer-approve-icon" className="size-3.5" />}
                Approve
              </Button>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
