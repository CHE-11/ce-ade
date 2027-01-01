import { useContext, useState } from "react";
import type { Integration, Review, Session } from "../lib/daemon";
import { WorkspaceUI } from "./WorkspaceFiles";

export function HostReview({ session, workspace, selected, refresh }: {
  session: Session; workspace: string; selected?: string; refresh: () => void;
}) {
  const { Button } = useContext(WorkspaceUI);
  const [review, setReview] = useState<Review>();
  const [file, setFile] = useState<{ path: string; text: string; revision: string }>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"publish" | "merge" | "discard">();
  const { client, online } = session;
  const disabled = busy || !online;
  async function act(action?: Integration) {
    if (disabled) return;
    setBusy(true);
    setConfirm(undefined);
    setNotice("");
    try {
      if (action && review) {
        await client.call("integrate", { workspace, revision: review.revision, action });
        if (action.kind === "commit") setMessage("");
        if (action.kind === "discard") {
          setNotice("Workspace removed on host. Branch retained.");
          setReview(undefined);
          return;
        }
        setNotice(({ stage: "Staged", stageDeletion: "Deletion staged", unstage: "Unstaged", commit: "Committed", merge: "Merged",
          publish: "Published", fetch: "Fetched", pull: "Pulled" })[action.kind] + " on host.");
        refresh();
      }
      setFile(undefined);
      const next = await client.call("review", { workspace });
      setReview(next);
      if (selected && next.commit && !action && !next.deleted?.includes(selected) && !next.stagedDeletions?.includes(selected)) {
        const copy = await client.call("openFile", { workspace, path: selected });
        setFile({ path: selected, ...copy });
      }
    } catch (error) {
      setReview(undefined);
      setNotice(String(error));
    } finally { setBusy(false); }
  }

  return <div id="host-review" className="grid min-w-0 gap-2">
    <Button id="host-review-open" size="sm" disabled={disabled} onClick={() => act()}>Review changes</Button>
    {notice && <p id="host-review-notice" role="status">{notice}</p>}
    {review && <>
      <p id="host-review-target" className="break-all">{review.branch} → {review.target}</p>
      {review.sync && <Button id="host-fetch" size="sm" disabled={disabled} onClick={() => act({ kind:"fetch" })}>Fetch branch from origin</Button>}
      {review.incoming && <>
        <p id="host-incoming-label">Incoming changes from origin/{review.branch}</p>
        <pre id="host-incoming" className="max-h-56 overflow-auto">{review.incoming}</pre>
        <Button id="host-pull" size="sm" disabled={disabled} onClick={() => act({ kind:"pull" })}>Pull reviewed changes on host</Button>
      </>}
      {selected && review.commit && review.deleted?.includes(selected) &&
        <Button id="host-stage-deletion" size="sm" disabled={disabled}
          onClick={() => act({ kind: "stageDeletion", path: selected })}>Stage deletion of {selected}</Button>}
      {selected && review.commit && review.stagedDeletions?.includes(selected) &&
        <Button id="host-unstage-deletion" size="sm" disabled={disabled}
          onClick={() => act({ kind: "unstage", path: selected })}>Unstage deletion of {selected}</Button>}
      {file && file.path === selected && <>
        <details id="host-stage-preview">
          <summary id="host-stage-summary">File to stage · {file.path}</summary>
          <pre id="host-stage-text" className="max-h-52 overflow-auto">{file.text}</pre>
        </details>
        <div id="host-stage-actions" className="flex flex-wrap gap-1">
          <Button id="host-stage" size="sm" disabled={disabled} onClick={() => act({ kind:"stage", path:file.path, revision:file.revision })}>Stage file</Button>
          <Button id="host-unstage" size="sm" disabled={disabled} onClick={() => act({ kind:"unstage", path:file.path })}>Unstage</Button>
        </div>
      </>}
      {review.staged && review.commit && <>
        <p id="host-staged-label">Staged changes</p>
        <pre id="host-staged" className="max-h-56 overflow-auto">{review.staged}</pre>
        <input id="host-commit-message" placeholder="Commit message" aria-label="Commit message" disabled={busy}
          className="min-w-0 rounded border border-zinc-700 bg-zinc-900 p-2" value={message} onChange={e => setMessage(e.target.value)}/>
        <Button id="host-commit" size="sm" disabled={disabled || !message.trim()} onClick={() => act({ kind:"commit", message })}>Commit staged changes on host</Button>
      </>}
      {review.committed && <>
        <p id="host-committed-label">Committed changes compared with {review.target}</p>
        <pre id="host-committed" className="max-h-56 overflow-auto">{review.committed}</pre>
        {review.publish && (confirm === "publish" ? <div id="host-publish-confirm" className="grid gap-2" role="alert">
          Push {review.branch} to origin from the host?
          <Button id="host-publish-confirm-action" size="sm" disabled={disabled} onClick={() => act({ kind:"publish" })}>Push {review.branch} to origin</Button>
          <Button id="host-publish-cancel" size="sm" disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</Button>
        </div> : <Button id="host-publish" size="sm" disabled={disabled} onClick={() => setConfirm("publish")}>Publish branch to origin</Button>)}
        {review.merge && (confirm === "merge" ? <div id="host-merge-confirm" className="grid gap-2" role="alert">
          Merge {review.branch} into {review.target} on the host?
          <Button id="host-merge-confirm-action" size="sm" disabled={disabled} onClick={() => act({ kind:"merge" })}>Merge into {review.target}</Button>
          <Button id="host-merge-cancel" size="sm" disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</Button>
        </div> : <Button id="host-merge" size="sm" disabled={disabled} onClick={() => setConfirm("merge")}>Merge on host</Button>)}
      </>}
      {review.discard && (confirm === "discard" ? <div id="host-discard-confirm" className="grid gap-2" role="alert">
        Remove this checkout and detach its chats? The branch and commits stay on the host. Unsaved device drafts will lose their workspace.
        <Button id="host-discard-confirm-action" size="sm" disabled={disabled} onClick={() => act({ kind:"discard" })}>Remove {review.branch} checkout</Button>
        <Button id="host-discard-cancel" size="sm" disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</Button>
      </div> : <Button id="host-discard" size="sm" disabled={disabled} onClick={() => setConfirm("discard")}>Discard workspace</Button>)}
    </>}
  </div>;
}
