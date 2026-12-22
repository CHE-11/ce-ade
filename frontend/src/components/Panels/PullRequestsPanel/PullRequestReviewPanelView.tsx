import { GitPullRequest } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { PullRequestFilter, PullRequestList as PullRequestListData, PullRequestListState, PullRequestSummary } from "../../../../../types/git";
import { listPullRequests } from "../../../lib/git-client";
import type { RunPullRequestAction } from "../../../lib/pull-requests";
import { messageOf } from "../../../lib/tree";
import { useResizableWidth } from "../../../lib/use-resizable-width";
import { useOnline } from "../../../lib/use-online";
import { PaneResizer } from "../../PaneResizer";
import { PullRequestDetail } from "./PullRequestDetail";
import { PullRequestList } from "./PullRequestList";

type PullRequestReviewPanelViewProps = {
  path: string;
  refreshToken: string;
  busy: boolean;
  /** Open this pull request. A new `focusNonce` opens it again. */
  focusNumber: number | null;
  focusNonce: number;
  canCreate: boolean;
  createTitle: string;
  onCreate: () => void;
  run: RunPullRequestAction;
  onChanged: () => void;
};

function matches(pull: PullRequestSummary, needle: string) {
  if (`#${pull.number}`.includes(needle) || String(pull.number) === needle) return true;
  return [pull.title, pull.author, pull.head, pull.base, ...pull.labels.map((label) => label.name)].some((value) => value.toLowerCase().includes(needle));
}

export function PullRequestReviewPanelView({ path, refreshToken, busy, focusNumber, focusNonce, canCreate, createTitle, onCreate, run, onChanged }: PullRequestReviewPanelViewProps) {
  const listPane = useResizableWidth({
    storageKey: "ce-ade.pr-list-width",
    defaultWidth: 400,
    minWidth: 280,
    maxWidth: 900,
    maxFraction: 0.6,
    paneId: "pr-list-aside",
  });
  const [listState, setListState] = useState<PullRequestListState>("open");
  const [filter, setFilter] = useState<PullRequestFilter>("all");
  const [query, setQuery] = useState("");
  const [list, setList] = useState<PullRequestListData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(focusNumber);
  const [listToken, setListToken] = useState(0);
  const [detailToken, setDetailToken] = useState(0);
  const [loadedPath, setLoadedPath] = useState(path);
  const [seenFocus, setSeenFocus] = useState(focusNonce);
  const online = useOnline();

  if (loadedPath !== path) {
    setLoadedPath(path);
    setList(null);
    setError(null);
    setQuery("");
    setSelected(focusNumber);
  }
  if (seenFocus !== focusNonce) {
    setSeenFocus(focusNonce);
    if (focusNumber !== null) {
      setSelected(focusNumber);
      setDetailToken((token) => token + 1);
    }
  }

  useEffect(() => {
    if (!online) {
      setLoading(false);
      setError("Pull requests require an internet connection.");
      return;
    }
    let cancelled = false;
    setLoading(true);
    listPullRequests(path, listState, filter)
      .then((next) => {
        if (cancelled) return;
        setList(next);
        setError(null);
        setSelected((current) => current ?? next.pulls[0]?.number ?? null);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(messageOf(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, listState, filter, refreshToken, listToken, focusNonce, online]);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const pulls = list?.pulls ?? [];
    return needle ? pulls.filter((pull) => matches(pull, needle)) : pulls;
  }, [list, needle]);

  const changed = () => {
    setListToken((token) => token + 1);
    onChanged();
  };

  return (
    <section id="pull-requests" className="flex min-h-0 min-w-0 flex-1">
      <aside id="pr-list-aside" style={{ width: listPane.width }} className="relative flex min-h-0 shrink-0 flex-col border-r border-zinc-800">
        <PullRequestList
          list={list}
          visible={visible}
          loading={loading}
          error={error}
          listState={listState}
          filter={filter}
          query={query}
          selected={selected}
          canCreate={canCreate && !busy}
          createTitle={createTitle}
          onListState={(next) => {
            setListState(next);
            setSelected(null);
          }}
          onFilter={(next) => {
            setFilter(next);
            setSelected(null);
          }}
          onQuery={setQuery}
          onSelect={setSelected}
          onRefresh={() => {
            setListToken((token) => token + 1);
            setDetailToken((token) => token + 1);
          }}
          onCreate={onCreate}
        />
        <PaneResizer id="pr-list-resizer" label="Resize pull request list" resizable={listPane} />
      </aside>
      {selected !== null && !list?.notice ? (
        <PullRequestDetail path={path} number={selected} reloadToken={detailToken} busy={busy} run={run} onChanged={changed} />
      ) : (
        <div id="pr-detail-empty" className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 text-sm text-zinc-500">
          <GitPullRequest id="pr-detail-empty-icon" className="size-8 text-zinc-700" />
          <p id="pr-detail-empty-text">{list?.notice ? "Pull requests are not available for this repository." : loading ? "Loading…" : "Select a pull request to see it here."}</p>
        </div>
      )}
    </section>
  );
}
