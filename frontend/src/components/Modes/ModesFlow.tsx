import {
  ArrowDown,
  ArrowUp,
  Copy,
  GitFork,
  List,
  Lock,
  Minus,
  Plus,
  Scan,
  Shield,
  Trash2,
  Workflow,
} from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ModeDefinition, ModeGraph, ModeNode } from "../../../../types/git";
import { cn } from "../../lib/cn";
import {
  fitModeGraphZoom,
  layoutModeGraph,
  nodeHeight,
  nodeWidth,
  stepModeGraphZoom,
} from "../../lib/mode-graph";
import { ThinkingLevelIcon } from "../ThinkingLevelIcon";
import {
  NODE_KIND_META,
  NodeKindIcon,
  ProviderGlyph,
  edgeConditionMeta,
} from "./mode-ui";

type ModesFlowProps = {
  id: string;
  mode: ModeDefinition;
  graph: ModeGraph;
  selected: string | null;
  editable: boolean;
  providerLabel: (agent: string) => string;
  modelName: (agent: string | null, modelId: string | null) => string | null;
  onSelect: (id: string) => void;
  onOpenAddNode: (afterId?: string | null, placement?: "sequential" | "parallel") => void;
  onDuplicateNode: (id: string, placement: "sequential" | "parallel") => void;
  onRemoveNode: (id: string) => void;
  onMoveNode: (id: string, direction: -1 | 1) => void;
  onCloneEditable?: () => void;
};

const iconBtn = "inline-flex h-6 min-w-6 items-center justify-center rounded px-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-40";

export const ModesFlow = memo(function ModesFlow({
  id,
  mode,
  graph,
  selected,
  editable,
  providerLabel,
  modelName,
  onSelect,
  onOpenAddNode,
  onDuplicateNode,
  onRemoveNode,
  onMoveNode,
  onCloneEditable,
}: ModesFlowProps) {
  const layout = useMemo(() => layoutModeGraph(graph), [graph]);
  const [listMode, setListMode] = useState(false);
  const [zoom, setZoom] = useState<number | null>(100);
  const [fit, setFit] = useState(100);
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const scale = zoom ?? fit;
  const hasEngine = graph.nodes.some((node) => node.kind === "engine");

  useLayoutEffect(() => {
    const pane = viewportRef.current;
    if (!pane || listMode) return;
    const measure = () => {
      if (pane.clientWidth > 0 && pane.clientHeight > 0) {
        const bottomInset = parseFloat(getComputedStyle(pane).paddingBottom);
        setFit(fitModeGraphZoom(layout, pane.clientWidth - 24, pane.clientHeight - bottomInset));
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    measure();
    return () => observer.disconnect();
  }, [layout.width, layout.height, listMode]);

  useLayoutEffect(() => {
    const pane = viewportRef.current;
    if (!pane || listMode) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY || !canvasRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      const next = stepModeGraphZoom(scale, event.deltaY < 0 ? 1 : -1);
      if (next === scale) return;
      const box = canvasRef.current.getBoundingClientRect();
      anchorRef.current = {
        x: (event.clientX - box.left) / Math.max(box.width, 1),
        y: (event.clientY - box.top) / Math.max(box.height, 1),
        clientX: event.clientX,
        clientY: event.clientY,
      };
      setZoom(next);
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    return () => pane.removeEventListener("wheel", onWheel);
  }, [scale, listMode]);

  useLayoutEffect(() => {
    const pane = viewportRef.current;
    const canvas = canvasRef.current;
    const anchor = anchorRef.current;
    if (!pane || !canvas || !anchor) return;
    anchorRef.current = null;
    const box = canvas.getBoundingClientRect();
    pane.scrollLeft += box.left + anchor.x * box.width - anchor.clientX;
    pane.scrollTop += box.top + anchor.y * box.height - anchor.clientY;
  }, [scale]);

  const effectiveProvider = (node: ModeNode): { agent: string | null; inherited: boolean } => {
    if (node.kind === "finish" && mode.id !== "security-test") return { agent: null, inherited: true };
    if (node.provider?.trim()) return { agent: node.provider.trim(), inherited: false };
    if (mode.provider?.trim()) return { agent: mode.provider.trim(), inherited: true };
    return { agent: null, inherited: true };
  };

  const canRemove = (node: ModeNode) => editable && node.kind !== "finish" && node.kind !== "engine" && graph.nodes.length > 2;
  const canMutateNode = (node: ModeNode) => editable && node.kind !== "finish" && node.kind !== "engine";

  const renderProviderLine = (node: ModeNode, keyPrefix: string) => {
    const meta = NODE_KIND_META[node.kind];
    if (!meta.runsAgent) {
      return (
        <span id={`${keyPrefix}-meta`} className="block truncate text-[10px] text-zinc-500">
          {node.kind === "jev" ? "TypeSafe · complexity and risk" : node.kind === "parallel" ? "Runs outgoing steps together" : node.kind === "join" ? "Waits for all incoming branches" : meta.hint}
        </span>
      );
    }
    if (node.kind === "finish" && mode.id !== "security-test") {
      const resolvedModel = modelName(null, node.model);
      return (
        <span id={`${keyPrefix}-provider-row`} className="flex min-w-0 items-center gap-1.5 text-[10px] text-zinc-400">
          <span id={`${keyPrefix}-provider-text`} className="truncate">Active chat provider</span>
          {resolvedModel ? (
            <span id={`${keyPrefix}-model`} className="truncate rounded bg-zinc-900/90 px-1 py-0.5 font-mono text-[9px] text-zinc-300">
              {resolvedModel}
            </span>
          ) : null}
        </span>
      );
    }
    const { agent, inherited } = effectiveProvider(node);
    const resolvedModel = modelName(agent, node.model ?? (inherited && !node.provider ? mode.model : null));
    return (
      <span id={`${keyPrefix}-provider-row`} className="flex min-w-0 items-center gap-1.5 text-[10px]">
        {agent ? (
          <>
            <ProviderGlyph id={`${keyPrefix}-provider-glyph`} agent={agent} label={providerLabel(agent)} size="xs" />
            <span
              id={`${keyPrefix}-provider-name`}
              className={cn("truncate font-medium", inherited ? "text-zinc-400" : "text-zinc-200")}
            >
              {providerLabel(agent)}
            </span>
          </>
        ) : (
          <span id={`${keyPrefix}-provider-inherit`} className="truncate text-zinc-500">
            {mode.id === "security-test" ? "Choose provider" : "Chat provider"}
          </span>
        )}
        {resolvedModel ? (
          <span
            id={`${keyPrefix}-model`}
            title={resolvedModel}
            className="min-w-0 truncate rounded bg-zinc-950/80 px-1 py-0.5 font-mono text-[9px] text-zinc-400"
          >
            {resolvedModel}
          </span>
        ) : null}
      </span>
    );
  };

  return (
    <div id={id} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <div id={`${id}-bar`} className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-800/80 bg-zinc-950/90 px-3 py-1.5">
        <span id={`${id}-summary`} className="mr-auto text-[11px] text-zinc-500">
          {graph.nodes.length} nodes · {graph.edges.length} connections
        </span>
        {editable ? (
          <div id={`${id}-quick-add`} className="flex items-center gap-1">
            <button
              id={`${id}-add-node`}
              type="button"
              onClick={() => onOpenAddNode(selected, "sequential")}
              className="inline-flex h-6 items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 text-[11px] font-medium text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-sky-500"
              title="Add a new step with a chosen provider, model, and role"
            >
              <Plus id={`${id}-add-node-icon`} size={12} />
              <span id={`${id}-add-node-label`}>Add node</span>
            </button>
            <button
              id={`${id}-add-parallel`}
              type="button"
              onClick={() => onOpenAddNode(selected, "parallel")}
              className="inline-flex h-6 items-center gap-1 rounded border border-sky-800/80 bg-sky-950/60 px-2 text-[11px] font-medium text-sky-300 hover:border-sky-600 hover:bg-sky-950 focus-visible:outline-2 focus-visible:outline-sky-500"
              title="Add a parallel agent node that runs alongside the selected step"
            >
              <GitFork id={`${id}-add-parallel-icon`} size={12} />
              <span id={`${id}-add-parallel-label`}>Parallel agent</span>
            </button>
          </div>
        ) : null}
        <button
          id={`${id}-view-toggle`}
          type="button"
          onClick={() => setListMode((current) => !current)}
          className={cn(iconBtn, "gap-1 border border-zinc-800")}
          title={listMode ? "Switch to flowchart view" : "Switch to list view"}
        >
          {listMode ? <Workflow id={`${id}-view-icon`} size={12} /> : <List id={`${id}-view-icon`} size={12} />}
          <span id={`${id}-view-label`}>{listMode ? "Graph" : "List"}</span>
        </button>
      </div>

      {!listMode ? (
        <div id={`${id}-zoom`} role="group" aria-label="Graph zoom" className="absolute right-4 bottom-4 z-10 flex items-center gap-0.5 rounded-md border border-zinc-700 bg-zinc-900 p-0.5 shadow-md">
          <button
            id={`${id}-zoom-out`}
            type="button"
            className={iconBtn}
            aria-label="Zoom out"
            title="Zoom out"
            disabled={scale <= 40}
            onClick={() => setZoom(stepModeGraphZoom(scale, -1))}
          >
            <Minus id={`${id}-zoom-out-icon`} size={12} />
          </button>
          <button
            id={`${id}-zoom-reset`}
            type="button"
            className={cn(iconBtn, "w-10 tabular-nums")}
            title="Reset zoom to 100%"
            onClick={() => setZoom(100)}
          >
            {scale}%
          </button>
          <button
            id={`${id}-zoom-in`}
            type="button"
            className={iconBtn}
            aria-label="Zoom in"
            title="Zoom in"
            disabled={scale >= 200}
            onClick={() => setZoom(stepModeGraphZoom(scale, 1))}
          >
            <Plus id={`${id}-zoom-in-icon`} size={12} />
          </button>
          <button
            id={`${id}-zoom-fit`}
            type="button"
            aria-pressed={zoom === null}
            title="Fit flowchart to view"
            onClick={() => setZoom(null)}
            className={cn(iconBtn, "gap-1", zoom === null && "bg-sky-500/15 text-sky-300")}
          >
            <Scan id={`${id}-zoom-fit-icon`} size={11} />
            <span id={`${id}-zoom-fit-label`}>Fit</span>
          </button>
        </div>
      ) : null}

      {hasEngine ? (
        <div id={`${id}-engine-banner`} className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-900/60 bg-amber-950/35 px-3 py-1.5 text-[11px] text-amber-200">
          <span id={`${id}-engine-banner-text`} className="min-w-0 flex-1">
            This built-in mode uses ce-ade&apos;s dedicated engine. Clone it as a custom pipeline to freely add, remove, or assign providers to steps.
          </span>
          {onCloneEditable ? (
            <button
              id={`${id}-engine-clone`}
              type="button"
              onClick={onCloneEditable}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/50 bg-amber-950 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-900/70"
            >
              <Copy id={`${id}-engine-clone-icon`} size={11} />
              <span id={`${id}-engine-clone-label`}>Clone as editable pipeline</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {listMode ? (
        <div id={`${id}-list`} className="min-h-0 flex-1 overflow-y-auto p-3">
          <ol id={`${id}-list-items`} className="mx-auto max-w-2xl space-y-2">
            {graph.nodes.map((node, index) => {
              const meta = NODE_KIND_META[node.kind];
              const isSelected = selected === node.id;
              const outgoing = graph.edges.filter((edge) => edge.from === node.id);
              const keyPrefix = `${id}-list-${node.id}`;
              return (
                <li
                  id={keyPrefix}
                  key={node.id}
                  className={cn(
                    "group rounded-lg border p-2.5 motion-safe:transition-colors",
                    meta.cardClass,
                    isSelected && "ring-2 ring-sky-400",
                  )}
                >
                  <div id={`${keyPrefix}-row`} className="flex items-start gap-2">
                    <button
                      id={`${keyPrefix}-select`}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => onSelect(node.id)}
                      className="min-w-0 flex-1 text-left focus-visible:outline-none"
                    >
                      <div id={`${keyPrefix}-top`} className="flex items-center gap-1.5">
                        <span id={`${keyPrefix}-index`} className="text-[10px] tabular-nums text-zinc-500">{index + 1}.</span>
                        <NodeKindIcon id={`${keyPrefix}-icon`} kind={node.kind} size={13} />
                        <span id={`${keyPrefix}-title`} className="truncate font-medium text-zinc-100">{node.title}</span>
                        <span id={`${keyPrefix}-kind`} className={cn("rounded px-1.5 py-0.5 text-[9px] font-medium", meta.badgeClass)}>
                          {meta.shortLabel}
                        </span>
                      </div>
                      <div id={`${keyPrefix}-provider`} className="mt-1">
                        {renderProviderLine(node, keyPrefix)}
                      </div>
                      {node.instruction.trim() ? (
                        <p id={`${keyPrefix}-instruction`} className="mt-1 line-clamp-1 text-[11px] text-zinc-400">
                          {node.instruction}
                        </p>
                      ) : null}
                      {outgoing.length > 0 ? (
                        <div id={`${keyPrefix}-edges`} className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-zinc-500">
                          <span id={`${keyPrefix}-edges-label`}>Next:</span>
                          {outgoing.map((edge) => {
                            const target = graph.nodes.find((item) => item.id === edge.to);
                            const cond = edgeConditionMeta(edge.when);
                            return (
                              <span
                                id={`${keyPrefix}-edge-${edge.to}`}
                                key={`${edge.from}-${edge.to}`}
                                className={cn("rounded border px-1.5 py-0.5 text-[9px]", cond.badgeClass)}
                              >
                                {target?.title ?? edge.to}{cond.short ? ` (${cond.short})` : ""}
                              </span>
                            );
                          })}
                        </div>
                      ) : null}
                    </button>
                    {canMutateNode(node) ? (
                      <div id={`${keyPrefix}-actions`} className="flex shrink-0 items-center gap-0.5">
                        <button id={`${keyPrefix}-up`} type="button" className={iconBtn} title="Move earlier" aria-label="Move earlier" onClick={() => onMoveNode(node.id, -1)}>
                          <ArrowUp id={`${keyPrefix}-up-icon`} size={12} />
                        </button>
                        <button id={`${keyPrefix}-down`} type="button" className={iconBtn} title="Move later" aria-label="Move later" onClick={() => onMoveNode(node.id, 1)}>
                          <ArrowDown id={`${keyPrefix}-down-icon`} size={12} />
                        </button>
                        <button id={`${keyPrefix}-dup`} type="button" className={iconBtn} title="Duplicate as parallel branch" aria-label="Duplicate as parallel branch" onClick={() => onDuplicateNode(node.id, "parallel")}>
                          <Copy id={`${keyPrefix}-dup-icon`} size={12} />
                        </button>
                        {canRemove(node) ? (
                          <button id={`${keyPrefix}-del`} type="button" className={cn(iconBtn, "hover:text-red-300")} title="Remove step" aria-label="Remove step" onClick={() => onRemoveNode(node.id)}>
                            <Trash2 id={`${keyPrefix}-del-icon`} size={12} />
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ) : (
        <div
          id={`${id}-viewport`}
          ref={viewportRef}
          style={{
            backgroundImage: "radial-gradient(circle, var(--app-zinc-800) 1px, transparent 1px)",
            backgroundSize: "18px 18px",
          }}
          className="relative flex min-h-0 flex-1 scroll-pb-12 overflow-auto overscroll-contain pb-12"
        >
          <div
            id={`${id}-canvas`}
            ref={canvasRef}
            style={{
              width: `${layout.width}px`,
              height: `${layout.height}px`,
              zoom: scale / 100,
            } as CSSProperties}
            className="relative m-auto shrink-0"
          >
            <svg
              id={`${id}-svg`}
              width={layout.width}
              height={layout.height}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 overflow-visible"
            >
              <defs id={`${id}-defs`}>
                <marker id={`${id}-arrow`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path id={`${id}-arrow-path`} d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" className="text-zinc-500" />
                </marker>
                <marker id={`${id}-arrow-active`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path id={`${id}-arrow-active-path`} d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" className="text-sky-400" />
                </marker>
              </defs>
              {layout.edges.map((edge) => {
                const touchesSelected = selected != null && (edge.from === selected || edge.to === selected);
                const cond = edgeConditionMeta(edge.when);
                return (
                  <g id={`${id}-edge-${edge.from}-${edge.to}`} key={`${edge.from}-${edge.to}-${edge.when}`}>
                    <path
                      id={`${id}-edge-${edge.from}-${edge.to}-path`}
                      d={edge.path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={touchesSelected ? 2 : 1.5}
                      strokeDasharray={edge.when !== "always" ? "5 3" : undefined}
                      markerEnd={touchesSelected ? `url(#${id}-arrow-active)` : `url(#${id}-arrow)`}
                      className={cn(touchesSelected ? "text-sky-400" : cond.strokeClass)}
                    />
                  </g>
                );
              })}
            </svg>

            {layout.edges.map((edge) => {
              const cond = edgeConditionMeta(edge.when);
              if (!cond.short) return null;
              return (
                <span
                  id={`${id}-edge-pill-${edge.from}-${edge.to}`}
                  key={`pill-${edge.from}-${edge.to}-${edge.when}`}
                  style={{ left: `${edge.labelX}px`, top: `${edge.labelY}px` }}
                  className={cn(
                    "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 py-0.5 text-[9px] font-medium whitespace-nowrap shadow-sm",
                    cond.badgeClass,
                  )}
                >
                  {cond.short}
                </span>
              );
            })}

            {layout.nodes.map((node) => {
              const meta = NODE_KIND_META[node.kind];
              const isSelected = selected === node.id;
              const readOnly = node.kind === "review" || node.kind === "verify" || node.permission === "read-project-strict";
              const keyPrefix = `${id}-node-${node.id}`;
              return (
                <div
                  id={keyPrefix}
                  key={node.id}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${nodeWidth}px`,
                    height: `${nodeHeight}px`,
                  }}
                  className="group absolute"
                >
                  <button
                    id={`${keyPrefix}-card`}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${node.title} (${meta.label})`}
                    onClick={() => onSelect(node.id)}
                    className={cn(
                      "flex size-full flex-col justify-between rounded-lg border px-2.5 py-2 text-left shadow-sm motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-400",
                      meta.cardClass,
                      isSelected && "border-sky-400 ring-2 ring-sky-400/40",
                    )}
                  >
                    <div id={`${keyPrefix}-header`} className="flex w-full items-center gap-1.5">
                      <NodeKindIcon id={`${keyPrefix}-icon`} kind={node.kind} size={13} />
                      <span id={`${keyPrefix}-title`} className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-100">
                        {node.title}
                      </span>
                      {node.thinking ? (
                        <ThinkingLevelIcon id={`${keyPrefix}-thinking`} level={node.thinking} size={12} />
                      ) : null}
                      {readOnly && meta.runsAgent && (node.kind !== "finish" || mode.id === "security-test") ? (
                        <Shield id={`${keyPrefix}-ro`} size={11} className="shrink-0 text-emerald-400" aria-label="Read-only step" />
                      ) : null}
                      {node.isolate && meta.runsAgent && node.kind !== "finish" ? (
                        <Lock id={`${keyPrefix}-iso`} size={10} className="shrink-0 text-zinc-500" aria-label="Private session" />
                      ) : null}
                    </div>

                    <div id={`${keyPrefix}-provider`} className="w-full min-w-0">
                      {renderProviderLine(node, keyPrefix)}
                    </div>

                    <div id={`${keyPrefix}-footer`} className="flex w-full items-center gap-1.5">
                      <span id={`${keyPrefix}-kind`} className={cn("shrink-0 rounded px-1 py-0.5 text-[9px] font-medium leading-none", meta.badgeClass)}>
                        {meta.shortLabel}
                      </span>
                      <span id={`${keyPrefix}-snippet`} className="min-w-0 flex-1 truncate text-[10px] text-zinc-500">
                        {node.instruction.trim() || meta.hint}
                      </span>
                    </div>
                  </button>

                  {canMutateNode(node) ? (
                    <div
                      id={`${keyPrefix}-hover-actions`}
                      className={cn(
                        "absolute -top-3 right-1.5 flex items-center gap-0.5 rounded-md border border-zinc-700 bg-zinc-950 p-0.5 shadow-md motion-safe:transition-opacity",
                        isSelected ? "opacity-100" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
                      )}
                    >
                      <button
                        id={`${keyPrefix}-add-after`}
                        type="button"
                        title="Add step after this node"
                        aria-label={`Add step after ${node.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenAddNode(node.id, "sequential");
                        }}
                        className="flex size-5 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50"
                      >
                        <Plus id={`${keyPrefix}-add-after-icon`} size={11} />
                      </button>
                      <button
                        id={`${keyPrefix}-add-parallel`}
                        type="button"
                        title="Add parallel agent alongside this node"
                        aria-label={`Add parallel agent alongside ${node.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenAddNode(node.id, "parallel");
                        }}
                        className="flex size-5 items-center justify-center rounded text-sky-300 hover:bg-zinc-800 hover:text-sky-200"
                      >
                        <GitFork id={`${keyPrefix}-add-parallel-icon`} size={11} />
                      </button>
                      <button
                        id={`${keyPrefix}-duplicate`}
                        type="button"
                        title="Duplicate as parallel branch"
                        aria-label={`Duplicate ${node.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDuplicateNode(node.id, "parallel");
                        }}
                        className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <Copy id={`${keyPrefix}-duplicate-icon`} size={11} />
                      </button>
                      {canRemove(node) ? (
                        <button
                          id={`${keyPrefix}-remove`}
                          type="button"
                          title="Remove step"
                          aria-label={`Remove ${node.title}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRemoveNode(node.id);
                          }}
                          className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-red-950 hover:text-red-300"
                        >
                          <Trash2 id={`${keyPrefix}-remove-icon`} size={11} />
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
