import { History, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type UIEvent } from "react";
import type { GraphCommit, GraphRef, RepoGraph } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { observeResize } from "../../../lib/observe-resize";
import {
  GRAPH_ROW_HEIGHT,
  columnX,
  commitSpine,
  edgeIntersects,
  edgeOnSpine,
  edgePath,
  type GraphEdge,
  type GraphRow,
} from "../../../lib/git-graph";
import { absoluteTime, relativeTime } from "../../../lib/time";
import { Button } from "../../Button";

const LANE_COLORS = ["#38bdf8", "#c084fc", "#34d399", "#fbbf24", "#fb7185", "#22d3ee", "#a3e635", "#f472b6"];
const OVERSCAN = 12;

export type GraphFocus = {
  index: number;
  nonce: number;
};

type GitGraphTreeProps = {
  path: string | null;
  graph: RepoGraph | null;
  rows: GraphRow[];
  edges: GraphEdge[];
  laneWidth: number;
  loading: boolean;
  error: string | null;
  countLabel: string;
  query: string;
  onQuery: (query: string) => void;
  onQueryKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Hashes that match the search. Null when the field is empty. */
  matchHashes: ReadonlySet<string> | null;
  focus: GraphFocus | null;
  selectedHash: string | null;
  /** Commits that drop off the branch in the open go-back preview. */
  dropping: ReadonlySet<string>;
  goBackDisabled: boolean;
  onSelect: (hash: string) => void;
  onGoBack: (commit: GraphCommit) => void;
  onContextMenu: (commit: GraphCommit, x: number, y: number) => void;
  onLoadMore: () => void;
};

function laneColor(index: number) {
  return LANE_COLORS[index % LANE_COLORS.length];
}

function refClass(kind: GraphRef["kind"]) {
  if (kind === "head") return "bg-violet-950 text-violet-200";
  if (kind === "branch") return "bg-sky-950 text-sky-300";
  if (kind === "tag") return "bg-amber-950 text-amber-200";
  return "bg-zinc-800 text-zinc-400";
}

function refToken(ref: GraphRef) {
  return `${ref.kind}-${ref.name}`.replace(/[^a-zA-Z0-9_-]+/g, "-");
}

export function GitGraphTree({
  path,
  graph,
  rows,
  edges,
  laneWidth,
  loading,
  error,
  countLabel,
  query,
  onQuery,
  onQueryKeyDown,
  matchHashes,
  focus,
  selectedHash,
  dropping,
  goBackDisabled,
  onSelect,
  onGoBack,
  onContextMenu,
  onLoadMore,
}: GitGraphTreeProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [hoveredHash, setHoveredHash] = useState<string | null>(null);
  const hoverFrame = useRef(0);
  const spineCache = useRef(new Map<string, Set<string>>());
  const trackHeight = rows.length * GRAPH_ROW_HEIGHT;
  const start = Math.max(0, Math.floor(scrollTop / GRAPH_ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / GRAPH_ROW_HEIGHT) + OVERSCAN);
  useEffect(() => {
    spineCache.current.clear();
  }, [rows]);
  const spine = useMemo(() => {
    if (!hoveredHash) return null;
    const cached = spineCache.current.get(hoveredHash);
    if (cached) return cached;
    const next = commitSpine(rows, hoveredHash);
    spineCache.current.set(hoveredHash, next);
    return next;
  }, [rows, hoveredHash]);
  const visibleEdges = useMemo(() => edges.filter((edge) => edgeIntersects(edge, start, end, rows.length)), [edges, start, end, rows.length]);
  const showList = Boolean(path && graph && graph.commits.length > 0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setScrollTop(0);
    const measure = () => setViewportHeight(el.clientHeight);
    measure();
    const stopResize = observeResize(el, measure);
    return stopResize;
  }, [path]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !focus) return;
    const top = focus.index * GRAPH_ROW_HEIGHT;
    const bottom = top + GRAPH_ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    setScrollTop(el.scrollTop);
  }, [focus]);

  useEffect(() => {
    if (!hoveredHash) return;
    const index = rows.findIndex((row) => row.commit.hash === hoveredHash);
    if (index < start || index >= end) setHoveredHash(null);
  }, [hoveredHash, rows, start, end]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollTop !== scrollTop) setScrollTop(el.scrollTop);
  }, [trackHeight, scrollTop]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop);
  };

  return (
    <div id="git-graph-tree" className="flex min-h-0 flex-1 flex-col">
      <header id="git-graph-header" className="border-b border-zinc-800 px-2 py-2">
        <div id="git-graph-title-row" className="flex items-center justify-between gap-2">
          <h2 id="git-graph-title" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
            History
          </h2>
          <div id="git-graph-title-actions" className="flex items-center gap-2">
            {countLabel ? (
              <span id="git-graph-count" className="text-xs text-zinc-500">
                {countLabel}
              </span>
            ) : null}
            {graph?.truncated ? (
              <Button id="git-graph-load-more" variant="ghost" size="xs" disabled={loading} onClick={onLoadMore}>
                {loading ? "Loading…" : "Load more"}
              </Button>
            ) : null}
          </div>
        </div>
        <form id="git-graph-search" className="mt-1.5 flex items-center gap-1.5" onSubmit={(event) => event.preventDefault()}>
          <Search id="git-graph-search-icon" className="size-3.5 shrink-0 text-zinc-500" />
          <input
            id="git-graph-search-input"
            data-find-input=""
            type="text"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={onQueryKeyDown}
            placeholder="Search commits"
            aria-label="Search commits"
            disabled={!path}
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
          />
          {query ? (
            <Button id="git-graph-search-clear" variant="ghost" size="xs" className="h-6 px-1" title="Clear search" aria-label="Clear search" onClick={() => onQuery("")}>
              <X id="git-graph-search-clear-icon" className="size-3.5" />
            </Button>
          ) : null}
        </form>
      </header>
      {error ? (
        <p id="git-graph-error" className="border-b border-red-900 bg-red-950/50 px-3 py-2 text-xs text-red-300">
          {error}
        </p>
      ) : null}
      {query && matchHashes && matchHashes.size === 0 ? (
        <p id="git-graph-none" className="border-b border-zinc-800 px-3 py-1.5 text-xs text-zinc-500">
          No commits match.
        </p>
      ) : null}
      <div
        id="git-graph-scroll"
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={onScroll}
        onMouseLeave={() => {
          window.cancelAnimationFrame(hoverFrame.current);
          setHoveredHash(null);
        }}
      >
        {!path ? (
          <p id="git-graph-unselected" className="px-3 py-6 text-sm text-zinc-500">
            Select a repository to see its history.
          </p>
        ) : loading && !graph ? (
          <p id="git-graph-loading" className="px-3 py-6 text-sm text-zinc-500">
            Loading history…
          </p>
        ) : graph && graph.commits.length === 0 ? (
          <p id="git-graph-empty" className="px-3 py-6 text-sm text-zinc-500">
            No commits yet.
          </p>
        ) : showList ? (
          <div id="git-graph-track" className="relative" style={{ height: trackHeight, minWidth: `max(100%, ${laneWidth + 280}px)` }}>
            {Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
              const index = start + offset;
              const row = rows[index];
              const commit = row.commit;
              const hash = commit.hash;
              const isHead = graph?.head === hash;
              const pressed = selectedHash === hash;
              const dropped = dropping.has(hash);
              const matched = matchHashes?.has(hash) ?? false;
              const dimmed = Boolean(matchHashes && !matched);
              return (
                <div
                  id={`git-graph-row-wrap-${hash}`}
                  key={hash}
                  className={cn(
                    "group absolute right-0 left-0 hover:bg-zinc-900/70",
                    pressed && "bg-zinc-800/80 hover:bg-zinc-800/80",
                    dropped && "bg-rose-950/30 hover:bg-rose-950/40",
                    matched && !pressed && !dropped && "bg-sky-950/40",
                  )}
                  style={{ top: index * GRAPH_ROW_HEIGHT, height: GRAPH_ROW_HEIGHT }}
                  onMouseEnter={() => {
                    window.cancelAnimationFrame(hoverFrame.current);
                    hoverFrame.current = window.requestAnimationFrame(() => setHoveredHash(hash));
                  }}
                >
                  <button
                    id={`git-graph-row-${hash}`}
                    type="button"
                    aria-pressed={pressed}
                    title={dropped ? `${commit.subject}\nRemoved from the branch if you go back` : undefined}
                    onClick={() => onSelect(hash)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onContextMenu(commit, event.clientX, event.clientY);
                    }}
                    className="absolute inset-0"
                  />
                  <div
                    id={`git-graph-body-${hash}`}
                    className={cn(
                      "pointer-events-none absolute inset-y-0 flex items-center gap-2 pr-2 group-hover:pr-28 group-focus-within:pr-28",
                      pressed && "pr-28",
                      dropped && "opacity-60",
                      dimmed && "opacity-40",
                    )}
                    style={{ left: laneWidth, right: 0 }}
                  >
                    <span id={`git-graph-summary-${hash}`} className="flex min-w-0 flex-1 items-center gap-1">
                      {commit.refs.length > 0 ? (
                        <span id={`git-graph-refs-${hash}`} className="flex shrink-0 items-center gap-1">
                          {commit.refs.map((ref) => (
                            <span
                              id={`git-graph-ref-${hash}-${refToken(ref)}`}
                              key={refToken(ref)}
                              className={cn("rounded px-1 py-px text-[0.625rem] leading-4 font-medium", refClass(ref.kind))}
                            >
                              {ref.kind === "head" && ref.name !== "HEAD" ? "HEAD" : ref.name}
                            </span>
                          ))}
                          {commit.refs
                            .filter((ref) => ref.kind === "head" && ref.name !== "HEAD")
                            .map((ref) => (
                              <span
                                id={`git-graph-ref-${hash}-branch-${refToken(ref)}`}
                                key={`branch-${ref.name}`}
                                className="rounded bg-sky-950 px-1 py-px text-[0.625rem] leading-4 font-medium text-sky-300"
                              >
                                {ref.name}
                              </span>
                            ))}
                        </span>
                      ) : null}
                      <span
                        id={`git-graph-subject-${hash}`}
                        className={cn("min-w-0 flex-1 truncate text-sm leading-4 text-zinc-100", dropped && "text-rose-200 line-through decoration-rose-500/70")}
                      >
                        {commit.subject || "(no message)"}
                      </span>
                    </span>
                    <span id={`git-graph-meta-${hash}`} className="flex shrink-0 items-center gap-2 text-xs leading-4 text-zinc-500">
                      <span id={`git-graph-author-${hash}`} className="max-w-28 truncate">
                        {commit.author || "Unknown"}
                      </span>
                      <span id={`git-graph-time-${hash}`} className="shrink-0" title={absoluteTime(commit.date)}>
                        {relativeTime(commit.date)}
                      </span>
                      <span id={`git-graph-hash-${hash}`} className="shrink-0 font-mono">
                        {hash.slice(0, 7)}
                      </span>
                    </span>
                  </div>
                  {isHead ? null : (
                    <Button
                      id={`git-graph-go-back-${hash}`}
                      variant="secondary"
                      size="xs"
                      disabled={goBackDisabled}
                      title="Set the branch back to this commit and remove everything newer. You see what changes first."
                      className={cn(
                        "absolute top-1/2 right-2 z-20 -translate-y-1/2 opacity-0 shadow-md group-hover:opacity-100 focus-visible:opacity-100",
                        pressed && "opacity-100",
                      )}
                      onClick={() => onGoBack(commit)}
                    >
                      <History id={`git-graph-go-back-icon-${hash}`} className="size-3.5" />
                      <span id={`git-graph-go-back-label-${hash}`}>Go back here</span>
                    </Button>
                  )}
                </div>
              );
            })}
            <svg
              id="git-graph-lanes"
              width={laneWidth}
              height={Math.max(0, end - start) * GRAPH_ROW_HEIGHT}
              className="pointer-events-none absolute left-0 z-10"
              style={{ top: start * GRAPH_ROW_HEIGHT }}
              overflow="hidden"
              aria-hidden="true"
            >
              <g id="git-graph-lane-shift" transform={`translate(0 ${-start * GRAPH_ROW_HEIGHT})`}>
                {visibleEdges.map((edge) => {
                  const bright = !spine || edgeOnSpine(edge, spine);
                  return (
                    <path
                      id={`git-graph-edge-${edge.fromHash}-${edge.toHash}-${edge.fromColumn}-${edge.toColumn}`}
                      key={`${edge.fromHash}-${edge.toHash}-${edge.fromColumn}-${edge.toColumn}`}
                      d={edgePath(edge, rows.length)}
                      fill="none"
                      stroke={laneColor(edge.color)}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeOpacity={bright ? 1 : 0.18}
                    />
                  );
                })}
                {Array.from({ length: Math.max(0, end - start) }, (_, offset) => {
                  const index = start + offset;
                  const row = rows[index];
                  const hash = row.commit.hash;
                  const isHead = graph?.head === hash;
                  const bright = !spine || spine.has(hash);
                  return (
                    <circle
                      id={`git-graph-node-${hash}`}
                      key={hash}
                      cx={columnX(row.column)}
                      cy={index * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT / 2}
                      r={isHead ? 5 : 3.5}
                      fill={laneColor(row.color)}
                      fillOpacity={bright ? 1 : 0.18}
                      stroke={isHead ? "#fafafa" : "#09090b"}
                      strokeWidth={isHead ? 2 : 1}
                      strokeOpacity={bright ? 1 : 0.18}
                    />
                  );
                })}
              </g>
            </svg>
          </div>
        ) : null}
      </div>
    </div>
  );
}
