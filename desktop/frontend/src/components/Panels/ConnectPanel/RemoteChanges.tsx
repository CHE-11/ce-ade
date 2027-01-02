import { useMemo, useState } from "react";
import { ArrowRight, Check, ChevronLeft, ChevronRight, CloudUpload, Ellipsis, GitBranch, GitCommitHorizontal, GitMerge, RefreshCw } from "lucide-react";
import type { Catalog, Integration, Session, SharedWorktree, Workspace } from "../../../../../../companion/src/lib/daemon";
import { fileName } from "@/lib/paths";
import { remoteDiff } from "@/lib/connect/remote-diff";
import { Button } from "../../Button";
import { Combobox } from "../../Combobox";
import { RemotePatch } from "./RemotePatch";
import { useRemotePatch, useRemoteReview } from "./useRemoteReview";

type Props = {
  session: Session; space: Workspace; computer: string; visible: boolean;
  git: Catalog["git"]; drafts: Map<string, string>; project: string; summary?: SharedWorktree;
};
const labels = { changes: "Changes", staged: "Staged", committed: "Committed", incoming: "Incoming" };
type View = keyof typeof labels;
const confirmations = { merge: "Confirm merge", publish: "Confirm push", pull: "Confirm pull", discard: "Remove worktree" };
type Confirmation = keyof typeof confirmations;
const iconButton = "size-7 shrink-0 px-0 focus-visible:ring-1 focus-visible:ring-sky-400";

export function RemoteChanges({ session, space, computer, git, drafts, visible, project, summary }: Props) {
  const workspace = space.id;
  const { snapshot, busy, loading, error, notice, act, refresh } = useRemoteReview(session, workspace, !!git && (space.managed || !!git.worktrees), visible);
  const [selected, select] = useState("");
  const [requested, setView] = useState<View>("changes");
  const [message, setMessage] = useState(() => drafts.get(workspace) ?? "");
  const [more, setMore] = useState(false);
  const [confirmation, setConfirmation] = useState<{ kind: Confirmation; revision: string }>();
  const review = snapshot?.review;
  const entries = snapshot?.entries ?? [];
  const branch = review?.branch ?? space.branch ?? space.name;
  const target = review?.target;
  const location = [computer, project].filter(Boolean).join(" / ");
  const description = `${location} · ${branch}${target ? " → " + target : ""}`;
  const staged = useMemo(() => remoteDiff(review?.staged ?? ""), [review?.staged]);
  const views: View[] = entries.length ? ["changes"] : [];
  if (review?.staged) views.push("staged");
  if (review?.committed) views.push("committed");
  if (review?.incoming) views.push("incoming");
  const view = views.includes(requested) ? requested : views[0] ?? "changes";
  const working = view === "changes";
  const index = Math.max(0, entries.findIndex(entry => entry.path === selected));
  const entry = working ? entries[index] : undefined;
  const path = entry?.path ?? "";
  const deleted = review?.deleted?.includes(path);
  const stagedDeletion = review?.stagedDeletions?.includes(path);
  const inIndex = staged.files.has(path) || stagedDeletion;
  const partial = inIndex && entry?.status?.length === 2 && entry.status !== "??";
  const canStage = !!(git?.commit && review?.commit && !deleted && !stagedDeletion && (!inIndex || partial));
  const preview = useRemotePatch(session, workspace, entry, canStage);
  const text = working ? preview?.text : review?.[view];
  const stage: Integration | undefined = !preview || preview.entry !== entry || preview.error || preview.warning ? undefined
    : deleted ? { kind: "stageDeletion", path }
    : preview.revision ? { kind: "stage", path, revision: preview.revision } : undefined;
  const untracked = entry?.status === "??";
  const patch = useMemo(() => view === "staged" ? staged : remoteDiff(text ?? "", untracked), [view, staged, text, untracked]);
  const confirm = confirmation && confirmation.revision === review?.revision ? confirmation.kind : undefined;
  const disabled = !!busy || loading || !session.online || !visible;
  const next = [...entries.slice(index + 1), ...entries.slice(0, index)].find(file => !staged.files.has(file.path) || file.status?.length === 2);
  const stageLabel = deleted ? "Stage deletion" : next ? "Stage & next" : "Stage file";
  const status = inIndex ? partial ? "Partly staged" : "Staged" : untracked ? "New file" : entry?.status === "D" ? "Deleted" : "Modified";
  function show(next: View) {
    setView(next);
    setConfirmation(undefined);
    setMore(false);
  }
  async function run(action: Integration, success: string) {
    setConfirmation(undefined);
    setMore(false);
    if (!await act(action, success)) return;
    if (action.kind === "stage" || action.kind === "stageDeletion") {
      if (next) select(next.path);
      else show("staged");
    } else if (action.kind === "commit") {
      if (drafts.get(workspace) === message) drafts.delete(workspace);
      setMessage("");
      show("committed");
    } else if (action.kind === "pull" || action.kind === "merge") show("changes");
    else if (action.kind === "fetch") show("incoming");
  }
  function ask(kind: Confirmation) {
    if (review) setConfirmation({ kind, revision: review.revision });
    setMore(false);
  }
  const prompts = {
    merge: `Merge ${branch} into ${target} on ${computer}? This updates the Agent only. It does not push to origin.`,
    publish: `Push ${branch} to origin from ${computer}? This publishes the branch for review without changing ${target}.`,
    pull: `Bring the incoming changes from origin/${branch} into this worktree on ${computer}?`,
    discard: `Remove the ${branch} worktree and detach its chats? The branch stays on the Agent. Unsaved drafts will lose their workspace.`,
  };
  const results = {
    merge: `Merged on ${computer}. Push ${target} to origin from the Agent before pulling it on your main machine.`,
    publish: `Published ${branch}. Open a pull request into ${target} on your Git host, then pull ${target} after it merges.`,
    pull: `Updated ${branch} on ${computer}.`, discard: "Worktree removed. The branch is still on the Agent.",
  };
  const problem = !session.online ? `Waiting for ${computer} to reconnect…` : error || snapshot?.error;
  const editable = review?.commit && git?.commit;
  return <section id="host-review" aria-label="Changes on Agent" className="@container flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-auto text-xs text-zinc-200">
    <header className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-2">
      <GitBranch size={15} className="shrink-0 text-zinc-400"/>
      <div id="host-review-target" className="flex min-w-0 flex-1 items-center gap-2" aria-label={description} title={description}>
        <span id="host-review-location" className="hidden max-w-1/3 truncate text-zinc-400 @md:block">{location} /</span>
        <span className="truncate font-medium text-zinc-100">{branch}</span>
        {target && <><ArrowRight size={13} className="shrink-0 text-zinc-500"/><span className="max-w-1/3 truncate font-medium text-sky-400">{target}</span></>}
      </div>
      <Button id="host-review-open" size="sm" variant="ghost" className={iconButton} disabled={disabled} title="Refresh changes" aria-label="Refresh changes"
        onClick={() => { setConfirmation(undefined); refresh(); }}><RefreshCw size={14} className={loading ? "motion-safe:animate-spin" : ""}/></Button>
      {(review?.sync || review?.discard) && <Button id="host-more" size="sm" variant="ghost" className={iconButton} disabled={disabled}
        title="More Git actions" aria-label="More Git actions" aria-expanded={more} onClick={() => { setConfirmation(undefined); setMore(!more); }}><Ellipsis size={16}/></Button>}
    </header>
    {more && <div className="grid shrink-0 gap-2 border-b border-zinc-800 p-3 text-zinc-400">
      {review?.sync && <div className="flex flex-wrap items-center gap-2">
        <Button id="host-fetch" size="sm" disabled={disabled} onClick={() => run({ kind: "fetch" }, "Checked origin for changes.")}>Fetch branch</Button>
        <span className="min-w-32 flex-1">Only needed if this branch is already on origin. You can commit without fetching.</span>
      </div>}
      {review?.discard && <Button id="host-discard" size="sm" variant="ghost" className="justify-self-start text-red-400" disabled={disabled} onClick={() => ask("discard")}>Remove worktree…</Button>}
    </div>}
    {(views.length > 1 || !working) && <nav className="flex shrink-0 flex-wrap gap-x-3 border-b border-zinc-800 px-3" aria-label="Compare changes">
      {views.map(tab => <button key={tab} id={`host-${tab}-tab`} type="button" disabled={!!busy} aria-pressed={view === tab}
        className="border-b-2 border-transparent py-2 font-medium text-zinc-400 hover:text-zinc-100 focus-visible:outline-sky-400 aria-pressed:border-sky-400 aria-pressed:text-zinc-100"
        onClick={() => show(tab)}>{labels[tab]}{tab === "changes" ? ` (${entries.length})` : tab === "staged" ? ` (${staged.files.size})` : ""}</button>)}
    </nav>}
    {problem && <div id="host-review-error" role="alert" className="flex shrink-0 flex-wrap items-center gap-2 bg-amber-500/10 px-3 py-2 text-amber-300">
      <span className="min-w-24 flex-1 whitespace-pre-wrap wrap-anywhere">{problem}{problem.includes("Cannot fetch this branch") && " You can stage and commit without fetching first."}</span>
      {session.online && <Button id="host-retry" size="xs" disabled={disabled} onClick={refresh}>Refresh</Button>}
    </div>}
    {notice && <p id="host-review-notice" role="status" className="shrink-0 px-3 pt-2 wrap-anywhere text-emerald-400">{notice}</p>}
    {entry && <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-2">
      <Combobox id="host-file" aria-label="Changed file" className="h-8 min-w-32 flex-1" value={path} title={path} disabled={!!busy}
        onValueChange={select} searchLabel="Find a changed file" renderValue={value => <span className="flex min-w-0 items-baseline gap-2">
          <span className="max-w-full shrink-0 truncate">{fileName(value)}</span>
          <span className="truncate text-zinc-400" dir="rtl">{value.slice(0, -fileName(value).length)}</span></span>}>
        {entries.map((file, i) => <option id={`host-file-${i}`} key={file.path} value={file.path}>{(staged.files.has(file.path) ? "✓ " : "") + file.path}</option>)}
      </Combobox>
      <div className="flex items-center gap-1 text-zinc-400">
        <Button id="host-previous" size="xs" variant="ghost" className={iconButton} aria-label="Previous file" title="Previous file" disabled={!!busy || !index} onClick={() => select(entries[index - 1].path)}><ChevronLeft size={14}/></Button>
        <span className="tabular-nums">{index + 1} of {entries.length}</span>
        <Button id="host-next" size="xs" variant="ghost" className={iconButton} aria-label="Next file" title="Next file" disabled={!!busy || index + 1 >= entries.length} onClick={() => select(entries[index + 1].path)}><ChevronRight size={14}/></Button>
      </div>
    </div>}
    {(entry || !working) && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2 text-zinc-400">
      <span className="min-w-0 wrap-anywhere">{entry ? status : view === "staged" ? "Ready to commit" : view === "incoming" ? `From origin/${branch}` : `Compared with ${target}`}</span>
      {text != null && <span className="flex gap-2 font-mono"><span className="text-emerald-400">+{patch.additions}</span><span className="text-red-400">−{patch.deletions}</span></span>}
      {entry && editable && <div className="ml-auto flex flex-wrap gap-2">
        {inIndex && <Button id="host-unstage" size="sm" disabled={disabled} onClick={() => run({ kind: "unstage", path }, `Unstaged ${fileName(path)}. Your edits are still here.`)}>Unstage</Button>}
        {(deleted || canStage) && <Button id="host-stage" size="sm" variant="primary" disabled={disabled || !stage}
          onClick={() => stage && run(stage, `Staged ${fileName(path)}.`)}>
          <Check size={14}/>{stageLabel}</Button>}
      </div>}
    </div>}
    {preview?.warning && <p role="alert" className="px-3 py-2 text-amber-300">{preview.warning}</p>}
    {patch.rows.length ? <RemotePatch key={view + path} rows={patch.rows} single={working}/> :
      <div id="host-diff-empty" role="status" className="grid min-h-24 flex-1 place-content-center gap-2 p-4 text-center text-zinc-400">
        {preview?.error ? <>{preview.error}<Button id="host-retry-file" disabled={disabled} size="sm" onClick={refresh}>Retry diff</Button></>
          : loading || (entry && !preview) ? "Loading changes…" : entry ? untracked ? "New empty file" : "No text changes compared with HEAD."
          : problem ? "No preview available."
          : summary?.dirty ? `Git reports changes that aren’t available for preview. Review them directly on ${computer}.`
          : summary?.ahead ? `This checkout has commits not on main but no patch to display here. Review the history on ${computer}.`
          : <><Check size={20} className="mx-auto text-emerald-400"/><span className="font-medium text-zinc-200">No pending changes</span>Saved edits on the Agent will appear here.</>}
      </div>}
    <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-zinc-800 bg-zinc-900 px-3 py-3 text-zinc-400 [&_p]:min-w-32 [&_p]:flex-1 [&_p]:wrap-anywhere">
      {busy ? <p role="status">Updating Git on {computer}…</p> : confirm ? <>
        <p>{prompts[confirm]}</p>
        <Button id="host-cancel" size="sm" onClick={() => setConfirmation(undefined)}>Cancel</Button>
        <Button id={`host-${confirm}-confirm-action`} size="sm" variant={confirm === "discard" ? "destructive" : "primary"} disabled={disabled}
          onClick={() => run({ kind: confirm }, results[confirm])}>{confirmations[confirm]}</Button>
      </> : !space.managed ? <p>Open a chat’s worktree to stage and commit changes. This is the original project folder.</p>
        : !git?.commit ? <p>Read only. Staging and committing require Chats and edits access on the Agent.</p>
        : snapshot?.error ? <p>Refresh to try again, or review this worktree directly on {computer}.</p>
        : working ? <>
          <p>{entry ? inIndex ? "Unstage keeps your edits but leaves this file out of the commit." : "Stage the files you want to commit. Use the arrows to skip a file." : `Watching ${branch} on ${computer}.`}</p>
          {review?.staged && <Button id="host-review-staged" size="sm" onClick={() => show("staged")}>Review staged ({staged.files.size}) <ArrowRight size={13}/></Button>}
        </> : view === "staged" && editable ? <form className="flex w-full flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault();
          if (message.trim()) void run({ kind: "commit", message }, `Committed on ${computer}.`);
        }}>
          <p className="basis-full!">Only the staged changes above will be committed on {computer}. Nothing is pushed.</p>
          <input id="host-commit-message" autoFocus aria-label="Commit message" placeholder="Describe what changed" value={message} disabled={!!busy}
            className="h-7 min-w-32 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-zinc-100 focus-visible:outline-sky-500"
            onChange={event => { setMessage(event.target.value); drafts.set(workspace, event.target.value); }}/>
          <Button id="host-commit" type="submit" size="sm" variant="primary" disabled={disabled || !message.trim()}><GitCommitHorizontal size={15}/>Commit staged</Button>
        </form> : view === "incoming" ? <><p>Update this worktree with the reviewed changes from origin.</p>
          <Button id="host-pull" size="sm" disabled={disabled} onClick={() => ask("pull")}>Pull on Agent</Button></>
        : <>
          <p>{!git.merge && !git.publish ? "Merging and publishing require Full control on the Agent."
            : entries.length ? "Commit any remaining changes before merging or publishing."
            : !review?.merge ? `To merge, ${target} must be clean and able to fast-forward on the Agent.`
            : `Merge locally into ${target} on ${computer}, or publish the worktree branch for a pull request.`}</p>
          {review?.publish && git.publish && <Button id="host-publish" size="sm" disabled={disabled} onClick={() => ask("publish")}><CloudUpload size={14}/>Publish branch</Button>}
          {review?.merge && git.merge && <Button id="host-merge" size="sm" variant="primary" disabled={disabled} onClick={() => ask("merge")}><GitMerge size={14}/>Merge on Agent</Button>}
        </>}
    </footer>
  </section>;
}
