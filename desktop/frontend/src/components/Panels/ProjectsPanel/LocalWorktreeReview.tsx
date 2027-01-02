import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw, X } from "lucide-react";
import type { WorktreeReview } from "../../../../../types/git";
import { remoteDiff } from "@/lib/connect/remote-diff";
import { worktreeReview } from "@/lib/git-client";
import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";
import { RemotePatch } from "../ConnectPanel/RemotePatch";
import type { LocalCheckout } from "./WorktreeSelector";

export function LocalWorktreeReview({ checkout, title, onClose }: { checkout: LocalCheckout; title: string; onClose: () => void }) {
  const [review, setReview] = useState<WorktreeReview>();
  const [error, setError] = useState("");
  const [request, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [committed, setCommitted] = useState(false);
  useEffect(() => {
    let live = true;
    setError("");
    setLoading(true);
    worktreeReview(checkout.project, checkout.repo, checkout.row).then(result => {
      if (live) setReview(result);
    }, reason => {
      if (live) { setReview(undefined); setError(String(reason)); }
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [checkout, request]);
  const history = !!review?.committed && (committed || !review.changes);
  const text = history ? review?.committed : review?.changes;
  const patch = useMemo(() => remoteDiff(text ?? ""), [text]);
  return createPortal(<Dialog id="local-worktree-review" title="Worktree changes" open onClose={onClose}
    panelClassName="h-[80vh] max-w-5xl" bodyClassName="flex flex-col overflow-hidden p-0 text-xs text-zinc-200"
    headerActions={<>
      <Button id="local-worktree-refresh" variant="ghost" size="sm" aria-label="Refresh changes" title="Refresh changes" disabled={loading}
        onClick={() => refresh(value => value + 1)}><RefreshCw size={14} className={loading ? "motion-safe:animate-spin" : ""}/></Button>
      <Button id="local-worktree-close" autoFocus variant="ghost" size="sm" aria-label="Close review" title="Close review (Esc)" onClick={onClose}><X size={16}/></Button>
    </>}>
    <div id="local-worktree-tools" className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-2">
      <span id="local-worktree-target" className="min-w-0 flex-1 truncate font-medium" title={checkout.row.path}>{title}</span>
      {review?.changes && <Button id="local-worktree-changes" size="sm" variant={history ? "ghost" : "secondary"} aria-pressed={!history} onClick={() => setCommitted(false)}>Changes</Button>}
      {review?.committed && <Button id="local-worktree-committed" size="sm" variant={history ? "secondary" : "ghost"} aria-pressed={history} onClick={() => setCommitted(true)}>Committed vs {review.target}</Button>}
      {text && <span id="local-worktree-counts" className="font-mono text-emerald-400">+{patch.additions} <span id="local-worktree-removed" className="text-red-400">−{patch.deletions}</span></span>}
    </div>
    {review?.truncated && <p id="local-worktree-truncated" className="px-4 py-2 text-amber-400">Large diff. Only the first part is shown.</p>}
    {patch.rows.length ? <RemotePatch key={String(history)} id="local-worktree-diff" rows={patch.rows} single={false}/> :
      <div id="local-worktree-status" role="status" className="grid flex-1 place-content-center p-4 text-zinc-400">
        {loading ? "Loading changes…" : error || (review?.target ? `No pending changes compared with ${review.target}.` : "No uncommitted changes. No main branch found for comparison.")}
      </div>}
  </Dialog>, document.body);
}
