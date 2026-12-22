import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { GraphCommit, RepoGraph } from "../../../../../types/git";
import { repoGraph } from "../../../lib/git-client";
import { GRAPH_COLUMN_WIDTH, GRAPH_GUTTER, graphColumnCount, layoutGraph } from "../../../lib/git-graph";
import { useResizableWidth } from "../../../lib/use-resizable-width";
import { PaneResizer } from "../../PaneResizer";
import { CommitContextMenu, type CommitActionKind, type CommitActionRequest } from "./CommitContextMenu";
import { GitGraphDetails } from "./GitGraphDetails";
import { GitGraphTree, type GraphFocus } from "./GitGraphTree";

const PAGE = 150;

type GitGraphPanelProps = {
  path: string;
  refreshToken: string;
  branch: string | null;
  changedCount: number;
  untrackedCount: number;
  busy: boolean;
  onFilesRestored: () => void | Promise<void>;
  onBranchMoved: () => void | Promise<void>;
  onUncommit: () => void;
};

type CommitMenu = {
  commit: GraphCommit;
  x: number;
  y: number;
};

function errorText(reason: unknown) {
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === "string" && reason.trim()) return reason;
  return "Couldn't load the commit graph.";
}

function matches(commit: GraphCommit, needle: string) {
  if (commit.subject.toLowerCase().includes(needle)) return true;
  if (commit.author.toLowerCase().includes(needle)) return true;
  if (commit.hash.toLowerCase().includes(needle)) return true;
  return commit.refs.some((ref) => ref.name.toLowerCase().includes(needle));
}

export function GitGraphPanel({ path, refreshToken, branch, changedCount, untrackedCount, busy, onFilesRestored, onBranchMoved, onUncommit }: GitGraphPanelProps) {
  const treePane = useResizableWidth({
    storageKey: "ce-ade.git-graph-width",
    defaultWidth: 520,
    minWidth: 320,
    maxWidth: 1400,
    maxFraction: 0.7,
    paneId: "git-graph-tree-pane",
  });
  const [limit, setLimit] = useState(PAGE);
  const [graph, setGraph] = useState<RepoGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [menu, setMenu] = useState<CommitMenu | null>(null);
  const [request, setRequest] = useState<CommitActionRequest | null>(null);
  const [dropping, setDropping] = useState<string[] | null>(null);
  const [loadedPath, setLoadedPath] = useState(path);
  const [focus, setFocus] = useState<GraphFocus | null>(null);
  const focusNonce = useRef(0);

  if (loadedPath !== path) {
    setLoadedPath(path);
    setLimit(PAGE);
    setGraph(null);
    setError(null);
    setQuery("");
    setSelectedHash(null);
    setMenu(null);
    setRequest(null);
    setDropping(null);
    setFocus(null);
  }

  const requestAction = (hash: string, kind: CommitActionKind) => {
    setSelectedHash(hash);
    setRequest((current) => ({ hash, kind, nonce: (current?.nonce ?? 0) + 1 }));
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    repoGraph(path, limit)
      .then((result) => {
        if (cancelled) return;
        setGraph(result);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(errorText(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, limit, refreshToken]);

  const layout = useMemo(() => layoutGraph(graph?.commits ?? []), [graph]);
  const rows = layout.rows;
  const droppingSet = useMemo(() => new Set(dropping ?? []), [dropping]);
  const needle = query.trim().toLowerCase();
  const matchIndexes = useMemo(() => {
    if (!needle) return [];
    const indexes: number[] = [];
    rows.forEach((row, index) => {
      if (matches(row.commit, needle)) indexes.push(index);
    });
    return indexes;
  }, [rows, needle]);
  const matchHashes = useMemo(() => (needle ? new Set(matchIndexes.map((index) => rows[index].commit.hash)) : null), [matchIndexes, rows, needle]);
  const columns = graphColumnCount(rows, layout.edges);
  const laneWidth = GRAPH_GUTTER * 2 + columns * GRAPH_COLUMN_WIDTH;

  const jumpToMatch = (cursor: number) => {
    if (matchIndexes.length === 0) return;
    const next = (cursor + matchIndexes.length) % matchIndexes.length;
    const index = matchIndexes[next];
    focusNonce.current += 1;
    setSelectedHash(rows[index].commit.hash);
    setFocus({ index, nonce: focusNonce.current });
  };

  const selected =
    rows.find((row) => row.commit.hash === selectedHash)?.commit ??
    rows.find((row) => row.commit.hash === graph?.head)?.commit ??
    rows[0]?.commit ??
    null;

  const onQueryKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (matchIndexes.length === 0) return;
    event.preventDefault();
    const anchor = rows.findIndex((row) => row.commit.hash === selected?.hash);
    const down = event.key === "ArrowDown";
    let target = -1;
    if (down) {
      target = matchIndexes.findIndex((index) => index > anchor);
      if (target === -1) target = 0;
    } else {
      for (let index = matchIndexes.length - 1; index >= 0; index -= 1) {
        if (matchIndexes[index] < anchor) {
          target = index;
          break;
        }
      }
      if (target === -1) target = matchIndexes.length - 1;
    }
    jumpToMatch(target);
  };

  const total = graph?.commits.length ?? 0;
  const countLabel = !graph ? "" : needle ? `${matchIndexes.length} of ${total}` : graph.truncated ? `${total}+ commits` : `${total} ${total === 1 ? "commit" : "commits"}`;

  return (
    <section id="git-graph" data-find-owner="" className="flex min-h-0 min-w-0 flex-1">
      <aside id="git-graph-tree-pane" style={{ width: treePane.width }} className="relative flex min-h-0 shrink-0 flex-col border-r border-zinc-800">
        <GitGraphTree
          path={path}
          graph={graph}
          rows={rows}
          edges={layout.edges}
          laneWidth={laneWidth}
          loading={loading}
          error={error}
          countLabel={countLabel}
          query={query}
          onQuery={setQuery}
          onQueryKeyDown={onQueryKeyDown}
          matchHashes={matchHashes}
          focus={focus}
          selectedHash={selected?.hash ?? null}
          dropping={droppingSet}
          goBackDisabled={busy}
          onSelect={setSelectedHash}
          onGoBack={(commit) => requestAction(commit.hash, "go-back")}
          onContextMenu={(commit, x, y) => {
            setSelectedHash(commit.hash);
            setMenu({ commit, x, y });
          }}
          onLoadMore={() => setLimit((current) => current + PAGE)}
        />
        <PaneResizer id="git-graph-resizer" label="Resize commit graph" resizable={treePane} />
      </aside>
      <GitGraphDetails
        path={path}
        commit={selected}
        head={graph?.head ?? null}
        branch={branch}
        changedCount={changedCount}
        untrackedCount={untrackedCount}
        busy={busy}
        request={request}
        onFilesRestored={onFilesRestored}
        onBranchMoved={onBranchMoved}
        onUncommit={onUncommit}
        onPreview={setDropping}
      />
      {menu ? (
        <CommitContextMenu
          commit={menu.commit}
          isHead={graph?.head === menu.commit.hash}
          branch={branch}
          busy={busy}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onAction={(kind) => requestAction(menu.commit.hash, kind)}
        />
      ) : null}
    </section>
  );
}
