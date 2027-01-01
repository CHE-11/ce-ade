import { CircleCheck, Sparkles } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { permissionPreview } from "../../lib/permission-preview";
import { useSettings } from "../../lib/stores/settings";
import { messageOf } from "../../lib/tree";
import { Section, TextButton } from "./DashboardParts";
import { checkApproval, pruneChecks, useDashboardState } from "./dashboard-state";
import { mergeQueue, releaseQueue, reviewHeadline, type ApprovalReview, type QueueEntry, type ReviewChat, type ReviewItem } from "./review-queue";
import { ReviewCard, type ReviewActions } from "./ReviewCard";

/** A card must stay put this long before a click on it counts. */
const STEADY_MS = 500;
/** After an answer moves the keyboard on, the next request cannot be answered for this long. */
const READ_MS = 400;
/** A pointer that has not moved for this long no longer keeps answered cards in place. */
const RESTING_MS = 4000;

export const reviewCardId = (requestId: string) => `dashboard-review-${encodeURIComponent(requestId)}`;

/** Puts the keyboard on a request. A question listens inside its card, where the number keys pick an option. */
export function focusReview(requestId: string) {
  const id = reviewCardId(requestId);
  const card = document.getElementById(id);
  if (!card || card.inert) return false;
  (document.getElementById(`${id}-agent-question-request`) ?? card).focus({ preventScroll: true });
  card.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * Keeps an answer from reaching the wrong request. Anything above can appear or go away while the pointer is on its way to
 * "Allow once", and that click must not approve the card that slid into its place. The same goes for a second key press
 * right after an answer moved the keyboard to the next card.
 */
function useAnswerGuard(id: string, entries: readonly QueueEntry[]) {
  const moved = useRef(new WeakMap<Element, { top: number; at: number }>());
  const byKey = useRef(false);
  const focusedAt = useRef(-Infinity);
  const measure = useCallback(() => {
    const page = document.getElementById(id)?.closest("[data-dashboard-page]");
    if (!page) return;
    const base = page.getBoundingClientRect().top;
    for (const card of page.querySelectorAll("[data-review]")) {
      const top = card.getBoundingClientRect().top - base;
      const last = moved.current.get(card);
      if (!last || Math.abs(last.top - top) > 2) moved.current.set(card, { top, at: performance.now() });
    }
  }, [id]);
  useLayoutEffect(measure, [entries, measure]);
  useEffect(() => {
    const section = document.getElementById(id);
    const observer = new ResizeObserver(measure);
    for (const element of [section, section?.parentElement, section?.closest("[data-dashboard-page]")]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [id, measure]);
  return useMemo(() => ({
    blocked: (card: HTMLElement | null) => {
      const now = performance.now();
      if (byKey.current) return now - focusedAt.current < READ_MS ? "This request only just got the focus, so that key was ignored. Press it again to answer." : null;
      measure();
      const at = card ? moved.current.get(card)?.at : undefined;
      return at !== undefined && now - at < STEADY_MS ? "The list just moved, so that click was ignored. Click again to answer this one." : null;
    },
    noteFocus: () => { focusedAt.current = performance.now(); },
    input: {
      onPointerDownCapture: () => { byKey.current = false; },
      onKeyDownCapture: () => { byKey.current = true; },
    },
  }), [measure]);
}

type Props = {
  id: string;
  /** Every waiting request, oldest first. */
  items: ReviewItem[];
  matches: (item: ReviewItem) => boolean;
  onOpenChat: (chat: ReviewChat) => void;
  onShowAll: () => void;
};

/** Approvals and questions from every project, answered in place. */
export function ReviewQueue({ id, items, matches, onOpenChat, onShowAll }: Props) {
  const outcomes = useRef(new Map<string, string>());
  const [source, setSource] = useState(items);
  const [entries, setEntries] = useState<QueueEntry[]>(() => mergeQueue([], items, new Map(), Date.now()));
  if (source !== items) {
    setSource(items);
    setEntries(mergeQueue(entries, items, outcomes.current, Date.now()));
  }
  const guard = useAnswerGuard(id, entries);
  const pointer = useRef({ inside: false, movedAt: 0 });

  const holding = entries.some((entry) => entry.goneAt !== undefined);
  useEffect(() => {
    if (!holding) return;
    const timer = window.setInterval(() => {
      const { inside, movedAt } = pointer.current;
      if (inside && performance.now() - movedAt < RESTING_MS) return;
      setEntries((current) => {
        const next = releaseQueue(current, Date.now());
        return next.length === current.length ? current : next;
      });
    }, 300);
    return () => window.clearInterval(timer);
  }, [holding]);
  useEffect(() => {
    const shown = new Set(entries.map((entry) => entry.item.id));
    for (const key of outcomes.current.keys()) if (!shown.has(key)) outcomes.current.delete(key);
    pruneChecks(shown);
  }, [entries]);

  const shown = entries.filter((entry) => matches(entry.item));
  const waiting = shown.filter((entry) => entry.goneAt === undefined);
  const hidden = entries.filter((entry) => entry.goneAt === undefined).length - waiting.length;
  const askModel = useSettings((state) => state.agents.approvalAskModel?.trim() ?? "");
  const askThinking = useSettings((state) => state.agents.approvalAskThinking ?? "");
  const checks = useDashboardState((state) => state.checks);
  const uncheckedApprovals = askModel
    ? waiting
      .map((entry) => entry.item)
      .filter((item): item is ApprovalReview => item.kind === "approval" && !checks[item.id])
    : [];

  const order = useRef<string[]>([]);
  order.current = waiting.map((entry) => entry.item.id);
  const actions = useMemo<ReviewActions>(() => ({
    blocked: guard.blocked,
    openChat: onOpenChat,
    answer: async (requestId, outcome, send) => {
      const card = document.getElementById(reviewCardId(requestId));
      const focused = Boolean(card?.contains(document.activeElement));
      const at = order.current.indexOf(requestId);
      const nearby = [...order.current.slice(at + 1), ...order.current.slice(0, Math.max(0, at)).reverse()];
      outcomes.current.set(requestId, outcome);
      try {
        await send();
      } catch (caught) {
        outcomes.current.delete(requestId);
        if (focused && document.activeElement === document.body) focusReview(requestId);
        return messageOf(caught);
      }
      // Only move the keyboard on if it was here and has not gone somewhere else in the meantime.
      if (focused && card?.isConnected && (document.activeElement === document.body || card.contains(document.activeElement))) {
        window.requestAnimationFrame(() => {
          if (!card.isConnected || (document.activeElement !== document.body && !card.contains(document.activeElement))) return;
          guard.noteFocus();
          if (!nearby.some((candidate) => focusReview(candidate))) document.getElementById(`${id}-title`)?.focus({ preventScroll: true });
        });
      }
      return null;
    },
  }), [guard, id, onOpenChat]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    // A menu or dialog of a card is drawn elsewhere, but React still reports its keys here.
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target)) return;
    if (target.closest("input, textarea, pre, summary, [contenteditable=true], [role=combobox], [role=dialog], [role=menu]")) return;
    const step = event.key === "ArrowDown" || event.key === "j" ? 1 : event.key === "ArrowUp" || event.key === "k" ? -1 : 0;
    if (!step) return;
    const current = target.closest<HTMLElement>("[data-review]")?.dataset.review;
    const next = order.current[order.current.indexOf(current ?? "") + step];
    if (!next) return;
    event.preventDefault();
    focusReview(next);
  };

  return (
    <Section
      id={id}
      title={waiting.length ? reviewHeadline(waiting.map(({ item }) => item), (item) => permissionPreview(item.request).kind === "execute") : "Waiting on you"}
      action={waiting.length ? (
        <div id={`${id}-header-tools`} className="flex flex-wrap items-center gap-2">
          {uncheckedApprovals.length > 1 ? (
            <TextButton
              id={`${id}-check-all`}
              className="flex items-center gap-1 text-sky-300"
              title={`Ask ${askModel} to review all ${uncheckedApprovals.length} unchecked approvals`}
              onClick={() => {
                for (const item of uncheckedApprovals) {
                  const preview = permissionPreview(item.request);
                  void checkApproval(item.request, preview.question, askModel, askThinking);
                }
              }}
            >
              <Sparkles id={`${id}-check-all-icon`} size={12} /> Check {uncheckedApprovals.length} with AI
            </TextButton>
          ) : null}
          <p id={`${id}-keys`} className="hidden text-[10px] text-zinc-400 @2xl:block">
            <kbd id={`${id}-key-move`} className="font-sans text-zinc-400">↑ ↓</kbd> move, <kbd id={`${id}-key-allow`} className="font-sans text-zinc-400">Ctrl+Enter</kbd> allow or submit, <kbd id={`${id}-key-deny`} className="font-sans text-zinc-400">Ctrl+Backspace</kbd> deny
          </p>
        </div>
      ) : null}
    >
      {shown.length ? (
        <div
          id={`${id}-list`}
          {...guard.input}
          onKeyDown={onKeyDown}
          onPointerEnter={() => { pointer.current = { inside: true, movedAt: performance.now() }; }}
          onPointerMove={() => {
            pointer.current.movedAt = performance.now();
          }}
          onPointerLeave={() => { pointer.current.inside = false; }}
          className="divide-y divide-zinc-800 overflow-hidden rounded-lg border border-zinc-800"
        >
          {shown.map((entry) => (
            <ReviewCard
              id={reviewCardId(entry.item.id)}
              key={entry.item.id}
              entry={entry}
              tabbable={entry.item.id === order.current[0]}
              actions={actions}
            />
          ))}
        </div>
      ) : (
        <p id={`${id}-empty`} className="flex items-center gap-2 rounded-lg border border-zinc-800 px-4 py-3.5 text-[13px] text-zinc-400">
          <CircleCheck id={`${id}-empty-icon`} size={15} className="shrink-0 text-emerald-400" />
          {hidden ? "No requests match this filter." : "All caught up. No pending approvals or questions."}
        </p>
      )}
      {hidden ? (
        <p id={`${id}-hidden`} role="status" className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-amber-200">
          {hidden === 1 ? "1 waiting request is" : `${hidden} waiting requests are`} hidden by the filter.
          <TextButton id={`${id}-show-all`} className="text-zinc-200" onClick={onShowAll}>Show all</TextButton>
        </p>
      ) : null}
    </Section>
  );
}
