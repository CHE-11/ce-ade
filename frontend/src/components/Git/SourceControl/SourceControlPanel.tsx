import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  GitBranch,
  GitGraph as GitGraphIcon,
  GitPullRequest,
  GitPullRequestCreate,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { StashFile } from "../../../../../types/git";
import { ActivityLog } from "../../SidePanels/ActivityPanel/ActivityLog";
import { cn } from "../../../lib/cn";
import { stashFiles as listStashFiles } from "../../../lib/git-client";
import { useEditor } from "../../../lib/stores/editor";
import { useLayout } from "../../../lib/stores/layout";
import { baseName, messageOf, pathEquals, type RepoTreeFilter } from "../../../lib/tree";
import type { GitUi, Workspace } from "../../../lib/use-git-ui";
import { useOnline } from "../../../lib/use-online";
import { fileOpenMode } from "../../../lib/editors";
import { Button } from "../../Button";
import { ChangedFiles } from "../RepoDetails/ChangedFiles/ChangedFiles";
import { CommitBox } from "../RepoDetails/CommitBox";
import { RepoTree } from "../RepoTree/RepoTree";
import { UndoBanner } from "../UndoBanner";

type SourceControlPanelProps = {
  workspace: Workspace;
  ui: GitUi;
  /** Prefixes field ids when a second source-control panel is open. */
  instance?: string;
};

function CountPill({ id, count, tone }: { id: string; count: number; tone: "pull" | "push" }) {
  if (count <= 0) return null;
  return (
    <span
      id={id}
      className={cn(
        "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums",
        tone === "pull" ? "bg-sky-950 text-sky-100" : "bg-emerald-950 text-emerald-300",
      )}
    >
      {count}
    </span>
  );
}

export function SourceControlPanel({ workspace, ui, instance }: SourceControlPanelProps) {
  const online = useOnline();
  const [reposOpen, setReposOpen] = useState(true);
  const [treeFilter, setTreeFilter] = useState<RepoTreeFilter | null>(null);
  const [dismissedUndo, setDismissedUndo] = useState<string | null>(null);
  const [stashId, setStashId] = useState<string | null>(null);
  const [stashFileList, setStashFileList] = useState<StashFile[]>([]);
  const [stashFilesLoading, setStashFilesLoading] = useState(false);
  const visitStartedAt = useRef(Math.floor(Date.now() / 1000));
  const path = workspace.activePath;
  const status = workspace.activeStatus;
  const busy = ui.busy;
  const diff = workspace.diff;
  const files = diff?.files ?? [];
  const activeTab = useEditor((state) => {
    const group = state.groups.find((item) => item.id === state.activeGroup);
    return group?.active ? state.tabs[group.active] : null;
  });
  const selectedPath = activeTab?.kind === "diff" && path && pathEquals(activeTab.repo, path) ? activeTab.path : null;
  const selectedStashPath = activeTab?.kind === "stash" && path && pathEquals(activeTab.repo, path) ? activeTab.path : null;

  const [visitRepo, setVisitRepo] = useState(path);
  if (visitRepo !== path) {
    setVisitRepo(path);
    visitStartedAt.current = Math.floor(Date.now() / 1000);
    setDismissedUndo(null);
    setStashId(null);
  }

  useEffect(() => {
    if (stashId && !workspace.stashes.some((stash) => stash.id === stashId)) setStashId(null);
  }, [workspace.stashes, stashId]);

  const selectedStash = workspace.stashes.find((stash) => stash.id === stashId) ?? null;
  useEffect(() => {
    if (!path || !stashId) {
      setStashFileList([]);
      setStashFilesLoading(false);
      return;
    }
    let cancelled = false;
    setStashFilesLoading(true);
    void listStashFiles(path, stashId)
      .then((next) => {
        if (!cancelled) setStashFileList(next);
      })
      .catch((caught) => {
        if (!cancelled) {
          setStashFileList([]);
          workspace.reportError(messageOf(caught));
        }
      })
      .finally(() => {
        if (!cancelled) setStashFilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, stashId, selectedStash?.committedAt]);

  const undo = workspace.undo;
  const undoKey = undo ? `${undo.createdAt}:${undo.label}` : null;
  const showUndo = undo !== null && undo.createdAt >= visitStartedAt.current && undoKey !== dismissedUndo;
  const multiRepo = workspace.repos.length > 1;
  const name = status?.name ?? (path ? baseName(path) : "");
  const unpublished = status !== null && status.github === null && !status.error;
  const published = status !== null && status.github !== null && !status.error;
  const ahead = status?.ahead ?? 0;
  const behind = status?.behind ?? 0;
  const untrackedBranch = Boolean(status?.hasCommits) && status?.upstream == null && !status?.detached;
  const canPush = online && !busy && (ahead > 0 || untrackedBranch);
  const githubRepo = status !== null && status.github === true && !status.gist && !status.error;
  const branchPr = workspace.activePrCounts?.currentBranchPr ?? null;
  const openPrs = workspace.activePrCounts?.open ?? 0;

  const repoTree = (
    <RepoTree
      embedded
      trees={workspace.trees}
      rootPaths={workspace.rootPaths}
      onAddRoot={() => void workspace.addRootFolder()}
      statuses={workspace.statuses}
      prCounts={workspace.prCounts}
      activePath={path}
      discovering={workspace.discovering}
      onOpen={(repo) => workspace.selectRepo(repo, "replace")}
      onOpenBranch={ui.openBranches}
      onOpenPullRequests={(repo) => {
        workspace.selectRepo(repo, "replace");
        ui.openPullRequests(workspace.prCounts[repo]?.currentBranchPr ?? null, repo);
      }}
      onViewRepo={(repo) => {
        workspace.selectRepo(repo, "replace");
        useLayout.getState().showTool("explorer");
      }}
      busy={busy}
      removedRepos={workspace.removedRepos}
      menuEditors={workspace.menuEditors}
      onOpenInEditor={(repo, editor) => void workspace.openInEditor(repo, editor)}
      onOpenGitignore={(repo, editor) => void workspace.openChange(repo, ".gitignore", fileOpenMode(editor))}
      onOpenInTerminal={(repo) => void workspace.openInTerminal(repo)}
      onRevealInExplorer={(repo) => void workspace.revealInExplorer(repo)}
      onRemoveRepo={(repo) => void workspace.removeRepo(repo)}
      onDeleteFolder={(repo) => void workspace.deleteFolder(repo)}
      onRestoreRemoved={() => ui.setRestoreOpen(true)}
      onMatchRemote={ui.openMatchRemote}
      onUndoLast={(repo) => void workspace.undoLast(repo)}
      filter={treeFilter}
      onFilter={setTreeFilter}
      treeStyle={workspace.treeStyle}
    />
  );

  return (
    <div id="scm-panel" data-text-find="" className="flex min-h-0 flex-1 flex-col">
      {multiRepo ? (
        <section id="scm-repos" className={cn("flex min-h-0 flex-col border-b border-zinc-800", reposOpen && "max-h-[42%]")}>
          <button
            id="scm-repos-toggle"
            type="button"
            aria-expanded={reposOpen}
            onClick={() => setReposOpen((open) => !open)}
            className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] font-semibold tracking-wide text-zinc-500 uppercase hover:text-zinc-300"
          >
            <ChevronDown id="scm-repos-chevron" className={cn("size-3.5 transition-transform", !reposOpen && "-rotate-90")} />
            <span id="scm-repos-title">Repositories</span>
            <span id="scm-repos-count" className="text-zinc-600">
              {workspace.repos.length}
            </span>
          </button>
          {reposOpen ? repoTree : null}
        </section>
      ) : null}

      {!path ? (
        <div id="scm-empty" className="flex min-h-0 flex-1 overflow-auto flex-col items-center justify-center gap-3 px-6 text-center">
          {workspace.discovering ? (
            <p id="scm-empty-scanning" className="text-sm text-zinc-500">
              Looking for git repositories…
            </p>
          ) : workspace.repos.length === 0 ? (
            <>
              <p id="scm-empty-copy" className="text-sm text-zinc-500">
                This project is not a git repository.
              </p>
              <Button id="scm-init" variant="secondary" size="sm" disabled={busy || workspace.rootPaths.length === 0} onClick={() => ui.setCreateRepoOpen(true)}>
                <GitBranch id="scm-init-icon" className="size-3.5" />
                <span id="scm-init-label">Initialize repository</span>
              </Button>
            </>
          ) : (
            <p id="scm-empty-pick" className="text-sm text-zinc-500">
              Pick a repository above.
            </p>
          )}
        </div>
      ) : (
        <>
          <header id="scm-repo-header" className="border-b border-zinc-800 px-3 py-2">
            <div id="scm-repo-row" className="flex items-center gap-1.5">
              <h2 id="scm-repo-name" className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-100" title={path}>
                {name}
              </h2>
              <Button
                id="scm-refresh"
                variant="ghost"
                size="xs"
                className="size-6 px-0"
                onClick={() => void workspace.refreshActive()}
                disabled={busy || workspace.refreshingActive}
                title={online ? "Refresh and check the remote for new commits" : "Refresh local status (offline)"}
                aria-label="Refresh"
              >
                {workspace.refreshingActive ? <Loader2 id="scm-refresh-spin" className="size-3.5 animate-spin" /> : <RefreshCw id="scm-refresh-icon" className="size-3.5" />}
              </Button>
              <Button id="scm-graph" variant="ghost" size="xs" className="size-6 px-0" onClick={() => ui.openGraph()} title="Commit graph" aria-label="Commit graph">
                <GitGraphIcon id="scm-graph-icon" className="size-3.5" />
              </Button>
              {githubRepo ? (
                <Button id="scm-prs" variant="ghost" size="xs" className="relative size-6 px-0" onClick={() => ui.openPullRequests(null)} disabled={!online} title={online ? "Pull requests" : "Requires an internet connection"} aria-label="Pull requests">
                  <GitPullRequest id="scm-prs-icon" className="size-3.5" />
                  {openPrs > 0 ? (
                    <span id="scm-prs-count" className="absolute -top-0.5 -right-0.5 rounded-full bg-emerald-800 px-1 text-[9px] leading-3 text-emerald-100 tabular-nums">
                      {openPrs}
                    </span>
                  ) : null}
                </Button>
              ) : null}
            </div>
            <div id="scm-branch-actions" className="mt-2.5 flex items-center justify-between gap-2">
              <div id="scm-branch-row" className="flex min-w-0 flex-wrap items-center gap-1.5">
                <button
                  id="scm-branch"
                  type="button"
                  disabled={busy}
                  onClick={() => ui.openBranches(path)}
                  title="Switch branch or create a new one"
                  className="inline-flex max-w-full items-center gap-1 rounded bg-sky-950 px-1.5 py-0.5 text-xs font-medium text-sky-300 hover:bg-sky-900 disabled:opacity-40"
                >
                  <GitBranch id="scm-branch-icon" className="size-3 shrink-0" />
                  <span id="scm-branch-name" className="truncate">
                    {status?.branch ?? "…"}
                  </span>
                  <ChevronDown id="scm-branch-chevron" className="size-3 shrink-0" />
                </button>
                {status?.upstream ? (
                  <span id="scm-upstream" className="truncate text-[11px] text-zinc-500" title={status.upstream}>
                    {status.upstream}
                  </span>
                ) : status?.hasCommits ? (
                  <span id="scm-upstream-none" className="text-[11px] text-zinc-500">
                    No upstream
                  </span>
                ) : null}
              </div>
              <div id="scm-actions" className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
              {published ? (
                <>
                  <Button id="scm-pull" variant="primary" size="xs" onClick={workspace.requestPullActive} disabled={busy || !online} title={!online ? "Requires an internet connection" : behind > 0 ? `Pull ${behind} commits` : "Pull"}>
                    <ArrowDownToLine id="scm-pull-icon" className="size-3.5" />
                    <span id="scm-pull-label">Pull</span>
                    <CountPill id="scm-pull-count" count={behind} tone="pull" />
                  </Button>
                  <Button id="scm-push" variant="secondary" size="xs" onClick={workspace.requestPushActive} disabled={!canPush} title={!online ? "Requires an internet connection" : ahead > 0 ? `Push ${ahead} commits` : untrackedBranch ? "Push and set upstream" : "Nothing to push"}>
                    <ArrowUpToLine id="scm-push-icon" className="size-3.5" />
                    <span id="scm-push-label">Push</span>
                    <CountPill id="scm-push-count" count={ahead} tone="push" />
                  </Button>
                </>
              ) : null}
              {unpublished ? (
                <Button
                  id="scm-publish"
                  variant="primary"
                  size="xs"
                  className="bg-violet-600 hover:bg-violet-500"
                  onClick={() => ui.setPublishOpen(true)}
                  disabled={busy || !status?.hasCommits || !online}
                  title={!online ? "Requires an internet connection" : status?.hasCommits ? "Publish to GitHub or as a gist" : "Commit something before publishing"}
                >
                  <Upload id="scm-publish-icon" className="size-3.5" />
                  <span id="scm-publish-label">Publish</span>
                </Button>
              ) : null}
              {githubRepo && branchPr !== null ? (
                <Button id="scm-branch-pr" variant="secondary" size="xs" className="text-emerald-300" disabled={!online} title={online ? undefined : "Requires an internet connection"} onClick={() => ui.openPullRequests(branchPr)}>
                  <GitPullRequest id="scm-branch-pr-icon" className="size-3.5" />
                  <span id="scm-branch-pr-label">PR #{branchPr}</span>
                </Button>
              ) : githubRepo && ui.activePrs.canCreate ? (
                <Button id="scm-create-pr" variant="secondary" size="xs" onClick={ui.openCreatePullRequest} disabled={busy || !online} title={online ? ui.activePrs.reason : "Requires an internet connection"}>
                  <GitPullRequestCreate id="scm-create-pr-icon" className="size-3.5" />
                  <span id="scm-create-pr-label">Create PR</span>
                </Button>
              ) : null}
              {ui.dirtyCount > 1 ? (
                <Button
                  id="scm-ai-all"
                  variant="ghost"
                  size="xs"
                  disabled={busy || workspace.generating || workspace.generatingBox || !online}
                  onClick={() => workspace.startAiForDirty(workspace.selectedPrompt)}
                  title={online ? "Write AI commit messages for every repository with changes" : "Requires an internet connection"}
                >
                  <Sparkles id="scm-ai-all-icon" className="size-3.5" />
                  <span id="scm-ai-all-label">AI commit all</span>
                </Button>
              ) : null}
              </div>
            </div>
            {status?.error ? (
              <p id="scm-repo-error" className="mt-2 text-xs text-red-400">
                {status.error}
              </p>
            ) : null}
          </header>
          {showUndo && undo ? <UndoBanner undo={undo} busy={busy} onUndo={() => void workspace.undoLast(path)} onDismiss={() => setDismissedUndo(undoKey)} /> : null}
          <div id="scm-changes" className="flex min-h-0 flex-1 flex-col">
            {workspace.diffLoading && !diff ? (
              <p id="scm-loading" className="px-4 py-6 text-sm text-zinc-500">
                Loading changes…
              </p>
            ) : (
              <ChangedFiles
                fill
                repoPath={path}
                files={files}
                selectedPath={selectedPath}
                busy={busy}
                handlers={{
                  discard: (targets) => void workspace.discardChanges(path, targets),
                  ignore: (kind, target) => void workspace.ignoreChange(path, kind, target),
                  ignoreFiles: (paths) => void workspace.ignoreChanges(path, paths),
                  reveal: (relativePath) => void workspace.revealChange(path, relativePath),
                  open: (relativePath, mode) => {
                    if (mode === "editor") {
                      useEditor.getState().openDiff(path, files.find((file) => file.path === relativePath) ?? { path: relativePath, status: "modified" }, { preview: false });
                      return;
                    }
                    void workspace.openChange(path, relativePath, mode);
                  },
                  stash: (paths, message) => void workspace.stashChanges(path, paths, message),
                  reportError: workspace.reportError,
                }}
                menuEditors={workspace.menuEditors}
                stashes={workspace.stashes}
                selectedStashId={stashId}
                stashFiles={stashFileList}
                stashFilesLoading={stashFilesLoading}
                selectedStashPath={selectedStashPath}
                onSelect={(relativePath) => {
                  const file = files.find((item) => item.path === relativePath);
                  if (file) useEditor.getState().openDiff(path, file, { preview: true });
                }}
                onShowFile={() => setStashId(null)}
                onSelectStash={(id) => {
                  setStashId(id);
                  const stash = workspace.stashes.find((item) => item.id === id);
                  useEditor.getState().openStash(path, id, stash?.message || id, null);
                }}
                onSelectStashFile={(file) => {
                  if (!stashId) return;
                  useEditor.getState().openStash(path, stashId, selectedStash?.message || stashId, file);
                }}
                onRestoreStash={(id) => void workspace.restoreStash(path, id)}
                onApplyStash={(id) => void workspace.applyStash(path, id)}
                onDropStash={(id) => void workspace.dropStash(path, id)}
                onRestoreAllStashes={() => void workspace.restoreAllStashes(path)}
                onDropAllStashes={() => void workspace.dropAllStashes(path)}
              />
            )}
          </div>
          <CommitBox
            instance={instance}
            message={workspace.commitMessage}
            description={workspace.commitDescription}
            prompts={workspace.commitPrompts}
            selectedPrompt={workspace.selectedPrompt}
            dirty={status?.dirty ?? false}
            busy={busy}
            generating={workspace.generatingActive}
            openaiReady={workspace.openaiReady}
            online={online}
            onChange={workspace.setCommitMessage}
            onDescription={workspace.setCommitDescription}
            onPrompt={workspace.setSelectedPrompt}
            onGenerate={workspace.generateForActive}
            onCommit={() => void workspace.commitActive()}
            headCommit={workspace.headCommit}
            onAmend={() => void workspace.amendActive()}
            onUncommit={() => void workspace.uncommitActive()}
          />
        </>
      )}
      <ActivityLog instance={instance} logs={workspace.logs} onClear={workspace.clearLogs} />
    </div>
  );
}
