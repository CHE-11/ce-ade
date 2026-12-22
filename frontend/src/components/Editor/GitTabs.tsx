import { useEffect, useState } from "react";
import type { StashFile, StashFileView } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { statusMark } from "../../lib/file-status";
import { stashFileSides, stashFiles as listStashFiles } from "../../lib/git-client";
import { pullRequestAvailability } from "../../lib/pull-requests";
import { useEditor, type GraphTab, type PrsTab, type StashTab } from "../../lib/stores/editor";
import { domId, messageOf, pathEquals } from "../../lib/tree";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { StashFileComparePanel } from "../Panels/StashFileComparePanel/StashFileComparePanel";
import { GitGraphPanel } from "../Panels/GitGraphPanel/GitGraphPanel";
import { PullRequestReviewPanelView } from "../Panels/PullRequestsPanel/PullRequestReviewPanelView";

function statusFor(workspace: Workspace, repo: string) {
  return workspace.statuses[repo] ?? Object.values(workspace.statuses).find((status) => pathEquals(status.path, repo)) ?? null;
}

export function GraphTabView({ tab, workspace }: { tab: GraphTab; workspace: Workspace }) {
  const status = statusFor(workspace, tab.repo);
  const files = workspace.activePath && pathEquals(workspace.activePath, tab.repo) ? (workspace.diff?.files ?? []) : [];
  const untracked = files.filter((file) => file.status === "untracked").length;
  const refreshToken = status ? `${status.branch}:${status.ahead}:${status.behind}:${status.dirty ? 1 : 0}` : "";
  const refresh = async () => {
    if (!workspace.activePath || !pathEquals(workspace.activePath, tab.repo)) {
      workspace.selectRepo(tab.repo, "replace");
    }
    await workspace.refreshActive();
  };
  return (
    <div id="graph-tab" className="flex min-h-0 flex-1 flex-col">
      <GitGraphPanel
        path={tab.repo}
        refreshToken={refreshToken}
        branch={status?.detached ? null : (status?.branch ?? null)}
        changedCount={files.length - untracked}
        untrackedCount={untracked}
        busy={workspace.busyAction !== null}
        onFilesRestored={refresh}
        onBranchMoved={refresh}
        onUncommit={() => void workspace.uncommitActive()}
      />
    </div>
  );
}

export function PullRequestsTabView({ tab, workspace, ui }: { tab: PrsTab; workspace: Workspace; ui: GitUi }) {
  const status = statusFor(workspace, tab.repo);
  const availability = pullRequestAvailability(status);
  if (!status || status.github !== true || status.gist) {
    return (
      <div id="prs-tab-unavailable" className="flex flex-1 items-center justify-center text-sm text-zinc-500">
        Pull requests need a GitHub repository.
      </div>
    );
  }
  return (
    <div id="prs-tab" className="flex min-h-0 flex-1 flex-col">
      <PullRequestReviewPanelView
        path={tab.repo}
        refreshToken={`${status.branch}:${status.upstream ?? ""}:${status.ahead}`}
        busy={workspace.busyAction !== null}
        focusNumber={tab.focus}
        focusNonce={tab.nonce}
        canCreate={availability.canCreate}
        createTitle={availability.reason}
        onCreate={() => {
          workspace.selectRepo(tab.repo, "replace");
          ui.setCreatePrRepo(tab.repo);
        }}
        run={(work) => workspace.runPullRequestAction(tab.repo, work)}
        onChanged={() => workspace.refreshPrCounts([tab.repo])}
      />
    </div>
  );
}

export function StashTabView({ tab, workspace }: { tab: StashTab; workspace: Workspace }) {
  const [files, setFiles] = useState<StashFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(true);
  const [view, setView] = useState<StashFileView | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const stash = workspace.activePath && pathEquals(workspace.activePath, tab.repo) ? workspace.stashes.find((item) => item.id === tab.stashId) : undefined;
  const selected = tab.path ?? files[0]?.path ?? null;

  useEffect(() => {
    let cancelled = false;
    setFilesLoading(true);
    void listStashFiles(tab.repo, tab.stashId)
      .then((next) => {
        if (!cancelled) setFiles(next);
      })
      .catch((caught) => {
        if (!cancelled) {
          setFiles([]);
          workspace.reportError(messageOf(caught));
        }
      })
      .finally(() => {
        if (!cancelled) setFilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.repo, tab.stashId, stash?.committedAt]);

  useEffect(() => {
    if (!selected) {
      setView(null);
      return;
    }
    let cancelled = false;
    setViewLoading(true);
    void stashFileSides(tab.repo, tab.stashId, selected)
      .then((next) => {
        if (!cancelled) setView(next);
      })
      .catch((caught) => {
        if (!cancelled) {
          setView(null);
          workspace.reportError(messageOf(caught));
        }
      })
      .finally(() => {
        if (!cancelled) setViewLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.repo, tab.stashId, selected]);

  return (
    <div id="stash-tab" className="flex min-h-0 flex-1">
      <ul id="stash-tab-files" className="w-56 shrink-0 overflow-auto border-r border-zinc-800 py-1 text-xs">
        {filesLoading ? (
          <li id="stash-tab-files-loading" className="px-3 py-2 text-zinc-500">
            Loading files…
          </li>
        ) : files.length === 0 ? (
          <li id="stash-tab-files-empty" className="px-3 py-2 text-zinc-500">
            No files in this stash.
          </li>
        ) : (
          files.map((file) => {
            const mark = statusMark(file.status);
            return (
              <li id={domId("stash-tab-file", file.path)} key={file.path}>
                <button
                  id={domId("stash-tab-file-button", file.path)}
                  type="button"
                  onClick={() => useEditor.getState().openStash(tab.repo, tab.stashId, tab.label, file.path)}
                  className={cn("flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-zinc-800/80", file.path === selected && "row-selected")}
                >
                  <span id={domId("stash-tab-file-mark", file.path)} className={cn("w-3 text-[10px] font-semibold", mark.className)}>
                    {mark.letter}
                  </span>
                  <span id={domId("stash-tab-file-path", file.path)} className="truncate text-zinc-200" title={file.path}>
                    {file.path}
                  </span>
                </button>
              </li>
            );
          })
        )}
      </ul>
      <StashFileComparePanel
        path={selected}
        view={view}
        loading={filesLoading || viewLoading}
        busy={workspace.busyAction !== null}
        locked={stash?.pull ?? false}
        onKeep={(source) => {
          if (selected) void workspace.keepStashFile(tab.repo, tab.stashId, selected, source);
        }}
      />
    </div>
  );
}

