import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  GitFork,
  PanelLeft,
  PanelRight,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Workflow,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ModeDefinition,
  ModeEdgeWhen,
  ModeNode,
  ModeNodeKind,
} from "../../../../types/git";
import {
  blankTurnMode,
  cloneAsCustom,
  cloneMode,
  engineOf,
  isBuiltinModified,
  modeProviders,
  previewNodePrompt,
  previewPipelineSummary,
  previewPrompt,
  reviewLoopMode,
  sequenceMode,
  slugModeId,
  securityProblem,
  validateMode,
  multiProviderMode,
} from "../../lib/agent-modes";
import {
  BUILTIN_AGENTS,
  builtinAgentLabel,
  composerModels,
  providerModels,
  runtimeAgents,
  selectableAgents,
} from "../../lib/agent-models";
import { COLOR_MODE_KEY, THEME_KEY, applyAppearance, readAppearance } from "../../lib/appearance";
import { cn } from "../../lib/cn";
import {
  addEdge,
  addNodeWithId,
  duplicateNode,
  moveNodeOrder,
  removeEdge,
  removeNode,
  updateEdge,
} from "../../lib/mode-graph";
import { currentCatalog, deleteMode, resetMode, saveMode } from "../../lib/mode-store";
import type { ModesAction, ModesHostMessage } from "../../lib/modes-window";
import { useAgentCatalog, watchModelUpdates } from "../../lib/stores/agent-catalog";
import { useAgents } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { messageOf } from "../../lib/tree";
import { useOnline } from "../../lib/use-online";
import { readState, writeState } from "../../lib/workspace-state";
import { BASE_FONT_KEY, ZOOM_KEY, applyZoom, readBaseFont, readZoom } from "../../lib/zoom";
import { AppLogo } from "../AppLogo";
import { Combobox } from "../Combobox";
import { DevModeChip } from "../DevModeChip";
import { ActionConfirmDialog } from "../Dialogs/ActionConfirmDialog";
import { ModelCombobox } from "../Settings/ModelCombobox";
import { Splitter } from "../Splitter";
import { WindowControls } from "../WindowControls";
import { ModeGallery } from "./ModeGallery";
import { ModeInspector, type InspectorTab } from "./ModeInspector";
import { ModesFlow } from "./ModesFlow";
import {
  EDITABLE_NODE_KINDS,
  ModeGlyph,
  NODE_KIND_META,
  ProviderGlyph,
  engineLabel,
  executableStepCount,
} from "./mode-ui";

type CreateTemplate = "turn" | "sequence" | "council" | "review-loop" | "clone";
type CompactTab = "modes" | "flow" | "inspect";
type PreviewTab = "plan" | "prompt";
type AddPlacement = "sequential" | "parallel" | "before-finish";

type SavedLayout = {
  galleryWidth: number;
  inspectorWidth: number;
  previewHeight: number;
  galleryOpen: boolean;
  inspectorOpen: boolean;
  previewOpen: boolean;
};

const DEFAULT_LAYOUT: SavedLayout = {
  galleryWidth: 244,
  inspectorWidth: 356,
  previewHeight: 136,
  galleryOpen: true,
  inspectorOpen: true,
  previewOpen: true,
};

const GALLERY_MIN = 180;
const GALLERY_MAX = 420;
const INSPECTOR_MIN = 272;
const INSPECTOR_MAX = 560;
const PREVIEW_MIN = 88;
const PREVIEW_MAX = 340;
const CENTER_MIN = 260;

const CREATE_TEMPLATES: { id: CreateTemplate; label: string; hint: string }[] = [
  { id: "turn", label: "Single turn", hint: "One focused turn with custom instructions" },
  { id: "sequence", label: "Sequence", hint: "Research -> Act -> Finish" },
  { id: "council", label: "Multi-agent", hint: "Parallel steps with different providers -> Join -> Finish" },
  { id: "review-loop", label: "Build & review", hint: "Implement -> Second-agent review -> Fix loop" },
  { id: "clone", label: "Clone current", hint: "Copy this mode into an editable custom pipeline" },
];

const toolbarButton = "inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-40";
const field = "w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-sky-500";

const LAYOUT_KEY = "modesWindow:layout";
const LEGACY_LAYOUT_KEY = "modesPanel:layout";

function readLayout(): SavedLayout {
  const stored = readState<Partial<SavedLayout> | null>(LAYOUT_KEY, null)
    ?? readState<Partial<SavedLayout>>(LEGACY_LAYOUT_KEY, {});
  return {
    galleryWidth: clamp(stored.galleryWidth ?? DEFAULT_LAYOUT.galleryWidth, GALLERY_MIN, GALLERY_MAX),
    inspectorWidth: clamp(stored.inspectorWidth ?? DEFAULT_LAYOUT.inspectorWidth, INSPECTOR_MIN, INSPECTOR_MAX),
    previewHeight: clamp(stored.previewHeight ?? DEFAULT_LAYOUT.previewHeight, PREVIEW_MIN, PREVIEW_MAX),
    galleryOpen: stored.galleryOpen ?? DEFAULT_LAYOUT.galleryOpen,
    inspectorOpen: stored.inspectorOpen ?? DEFAULT_LAYOUT.inspectorOpen,
    previewOpen: stored.previewOpen ?? DEFAULT_LAYOUT.previewOpen,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.round(Math.min(max, Math.max(min, Number.isFinite(value) ? value : min)));
}

function suggestNodeTitle(kind: ModeNodeKind, provider: string, providerLabel: (agent: string) => string): string {
  const short = NODE_KIND_META[kind].shortLabel;
  if (!provider || !NODE_KIND_META[kind].runsAgent) return NODE_KIND_META[kind].label;
  return `${providerLabel(provider)} ${short.toLowerCase()}`;
}

export function ModesWindow() {
  const channelRef = useRef<BroadcastChannel | null>(null);
  const lastNavigation = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const escapeGuardRef = useRef<() => boolean>(() => false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  const [requestedMode, setRequestedMode] = useState<{ modeId: string; navigation: number } | null>(null);

  const send = useCallback((action: ModesAction) => {
    channelRef.current?.postMessage(action);
  }, []);

  useEffect(() => {
    document.title = "Modes — ce-ade";
    const host = getCurrentWindow();
    const channel = new BroadcastChannel(host.label);
    channelRef.current = channel;
    const stopWatching = watchModelUpdates(send);

    channel.onmessage = ({ data }: MessageEvent<ModesHostMessage>) => {
      if (data.kind === "refresh") {
        void useSettings.getState().load().catch(() => undefined);
        return;
      }
      if (lastNavigation.current === data.context.navigation) return;
      lastNavigation.current = data.context.navigation;
      if (data.context.modeId) {
        setRequestedMode({ modeId: data.context.modeId, navigation: data.context.navigation });
      }
    };

    send({ kind: "ready" });
    void useSettings.getState().load()
      .then(() => {
        setLoaded(true);
        void useAgents.getState().refreshRuntime();
      })
      .catch((caught) => setLoadFailure(messageOf(caught)));

    void host.show().then(() => host.setFocus()).catch((caught) => console.warn("Could not focus Modes", caught));

    return () => {
      stopWatching();
      channelRef.current = null;
      channel.close();
    };
  }, [send]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_KEY || event.key === COLOR_MODE_KEY) {
        const next = readAppearance();
        applyAppearance(next.theme, next.colorMode);
      } else if (event.key === ZOOM_KEY || event.key === BASE_FONT_KEY) {
        applyZoom(readZoom(), readBaseFont());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    const host = getCurrentWindow();
    let closing = false;
    const stop = host.onCloseRequested(async (event) => {
      event.preventDefault();
      if (closing) return;
      closing = true;
      try {
        if (dirtyRef.current && !(await ask("You have unsaved changes to this mode. Discard them and close Modes?", {
          title: "Unsaved changes",
          kind: "warning",
          okLabel: "Discard",
          cancelLabel: "Keep editing",
        }))) {
          return;
        }
        await host.destroy();
      } finally {
        closing = false;
      }
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (escapeGuardRef.current()) return;
      void host.close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  const handleSaved = useCallback(() => {
    send({ kind: "saved" });
  }, [send]);

  return (
    <main id="modes-window" className="flex h-full min-w-0 flex-col bg-zinc-950 text-zinc-100">
      <header
        id="modes-title-bar"
        data-tauri-drag-region
        className="grid h-10 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-zinc-800 bg-chrome select-none"
      >
        <div id="modes-title-leading" data-tauri-drag-region className="flex h-full items-center pl-2">
          <AppLogo id="modes-title-logo" className="pointer-events-none size-5 shrink-0" />
          <DevModeChip id="modes-title-dev-mode" />
        </div>
        <div id="modes-title-center" data-tauri-drag-region className="pointer-events-none flex items-center gap-1.5 text-xs font-medium text-zinc-200">
          <Workflow id="modes-title-icon" size={14} className="text-sky-400" aria-hidden="true" />
          <span id="modes-title-label">Modes</span>
        </div>
        <div id="modes-title-trailing" data-tauri-drag-region className="flex h-full justify-end [&_button]:max-w-[46px]">
          <WindowControls />
        </div>
      </header>
      {loadFailure ? (
        <div id="modes-load-error" role="alert" className="p-4 text-sm text-zinc-200">
          {loadFailure}
          <button id="modes-retry" type="button" className="ml-3 underline" onClick={() => location.reload()}>
            Retry
          </button>
        </div>
      ) : loaded ? (
        <ModesEditor
          requestedMode={requestedMode}
          onDirtyChange={(dirty) => { dirtyRef.current = dirty; }}
          onEscapeGuard={(guard) => { escapeGuardRef.current = guard; }}
          onSaved={handleSaved}
        />
      ) : (
        <div id="modes-loading" role="status" className="p-4 text-sm text-zinc-400">
          Loading modes…
        </div>
      )}
    </main>
  );
}

type ModesEditorProps = {
  requestedMode: { modeId: string; navigation: number } | null;
  onDirtyChange: (dirty: boolean) => void;
  onEscapeGuard: (guard: () => boolean) => void;
  onSaved: () => void;
};

const ModesEditor = memo(function ModesEditor({ requestedMode, onDirtyChange, onEscapeGuard, onSaved }: ModesEditorProps) {
  const sid = useCallback((id: string) => id, []);
  const rootRef = useRef<HTMLDivElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);
  const addNodeTitleRef = useRef<HTMLInputElement>(null);

  const ready = useSettings((state) => state.settings !== null);
  const saved = useSettings((state) => state.agents.workModes);
  const agents = useSettings((state) => state.agents);
  const runtimeBuiltins = useAgents((state) => state.runtime?.builtinAgents);
  const modelCatalog = useAgentCatalog((state) => state.catalog);
  const advertised = useAgentCatalog((state) => state.advertised);
  const modelsLoading = useAgentCatalog((state) => state.modelsLoading);
  const ensureLoaded = useAgentCatalog((state) => state.ensureLoaded);
  const online = useOnline();

  const providers = useMemo(() => {
    const known = runtimeBuiltins?.length ? runtimeBuiltins : BUILTIN_AGENTS;
    const custom = agents.customAgents.map((item) => item.name.trim().toLowerCase()).filter(Boolean);
    return selectableAgents(runtimeAgents([...known, ...custom]), agents.enabledAgents, agents.agentOrder, agents.modelIgnore);
  }, [runtimeBuiltins, agents.customAgents, agents.enabledAgents, agents.agentOrder, agents.modelIgnore]);

  const customLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of agents.customAgents) {
      const key = item.name.trim().toLowerCase();
      if (key && item.label?.trim()) map.set(key, item.label.trim());
    }
    return map;
  }, [agents.customAgents]);

  const providerLabel = useCallback(
    (agent: string) => customLabels.get(agent.trim().toLowerCase()) || builtinAgentLabel(agent),
    [customLabels],
  );

  const defaultAgent = useMemo(
    () => (agents.defaultAgent && providers.includes(agents.defaultAgent) ? agents.defaultAgent : providers[0] ?? "claude"),
    [agents.defaultAgent, providers],
  );

  const modelsForProvider = useCallback(
    (agent: string) => {
      const key = agent.trim();
      const data = providerModels(key, agents.models[key] ?? "", modelCatalog[key] ?? [], advertised, modelCatalog, agents.modelIgnore);
      return { models: composerModels(data, agents.hiddenModels[key]).catalog, ignored: data.ignored };
    },
    [agents.models, agents.hiddenModels, agents.modelIgnore, modelCatalog, advertised],
  );

  const modelName = useCallback(
    (agent: string | null, modelId: string | null) => {
      if (!modelId?.trim()) return null;
      const key = agent?.trim() || defaultAgent;
      const match = modelsForProvider(key).models.find((item) => item.id === modelId);
      return match?.name ?? modelId;
    },
    [defaultAgent, modelsForProvider],
  );

  const catalog = useMemo(() => currentCatalog(), [saved]);
  const [selectedId, setSelectedId] = useState(() => {
    if (requestedMode?.modeId && catalog.some((mode) => mode.id === requestedMode.modeId)) {
      return requestedMode.modeId;
    }
    return catalog[1]?.id ?? catalog[0]?.id ?? "agent";
  });
  const selected = useMemo(
    () => catalog.find((mode) => mode.id === selectedId) ?? catalog[0],
    [catalog, selectedId],
  );
  const selectedSnapshot = useMemo(() => JSON.stringify(selected), [selected]);

  const [draft, setDraft] = useState<ModeDefinition>(() => cloneMode(selected));
  const [nodeId, setNodeId] = useState<string | null>(() => selected.graph.nodes[0]?.id ?? null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("step");
  const [compactTab, setCompactTab] = useState<CompactTab>("flow");
  const [previewTab, setPreviewTab] = useState<PreviewTab>("plan");

  const [layout, setLayout] = useState<SavedLayout>(() => readLayout());
  const [containerWidth, setContainerWidth] = useState(() =>
    typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1200,
  );

  const [creating, setCreating] = useState<CreateTemplate | null>(null);
  const [createName, setCreateName] = useState("");

  const [addingNode, setAddingNode] = useState<{
    afterId: string | null;
    placement: AddPlacement;
    kind: ModeNodeKind;
    provider: string;
    model: string;
    title: string;
    customTitle: boolean;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<"delete" | "reset" | null>(null);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  useEffect(() => {
    if (ready && providers.length) ensureLoaded(providers, online);
  }, [ready, providers, online, ensureLoaded]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setContainerWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const next = selectedRef.current;
    if (!next) return;
    setDraft(cloneMode(next));
    setNodeId(next.graph.nodes[0]?.id ?? null);
    setError(null);
    setAddingNode(null);
  }, [selectedSnapshot, selectedId]);

  useEffect(() => {
    if (!statusMessage) return;
    const timer = window.setTimeout(() => setStatusMessage(null), 2200);
    return () => window.clearTimeout(timer);
  }, [statusMessage]);

  useEffect(() => {
    if (creating) createInputRef.current?.focus();
  }, [creating]);

  useEffect(() => {
    if (addingNode) addNodeTitleRef.current?.focus();
  }, [addingNode !== null]);

  const dirty = useMemo(() => JSON.stringify(draft) !== selectedSnapshot, [draft, selectedSnapshot]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onEscapeGuard(() => {
      if (creating) {
        setCreating(null);
        return true;
      }
      if (addingNode) {
        setAddingNode(null);
        return true;
      }
      return false;
    });
  }, [addingNode, creating, onEscapeGuard]);

  const node = useMemo(
    () => draft.graph.nodes.find((item) => item.id === nodeId) ?? draft.graph.nodes[0] ?? null,
    [draft.graph.nodes, nodeId],
  );
  const hasEngine = useMemo(() => draft.graph.nodes.some((item) => item.kind === "engine"), [draft.graph.nodes]);
  const editableGraph = !hasEngine && draft.id !== "security-test";
  const builtinModified = useMemo(() => isBuiltinModified(selected), [selected]);

  const persistLayout = useCallback((next: SavedLayout) => {
    writeState(LAYOUT_KEY, next);
  }, []);

  const updateLayout = useCallback((patchValue: Partial<SavedLayout>, commit = true) => {
    setLayout((current) => {
      const next = { ...current, ...patchValue };
      if (commit) persistLayout(next);
      return next;
    });
  }, [persistLayout]);

  const patch = useCallback((update: Partial<ModeDefinition>) => {
    setDraft((current) => ({ ...current, ...update }));
    setError(null);
  }, []);

  const patchNode = useCallback((update: Partial<ModeNode>) => {
    setDraft((current) => {
      const targetId = current.graph.nodes.find((item) => item.id === nodeId)?.id ?? current.graph.nodes[0]?.id;
      if (!targetId) return current;
      return {
        ...current,
        graph: {
          ...current.graph,
          nodes: current.graph.nodes.map((item) => (item.id === targetId ? { ...item, ...update } : item)),
        },
      };
    });
    setError(null);
  }, [nodeId]);

  const persist = useCallback(async () => {
    const problem = securityProblem(draft, providers) ?? validateMode(draft, catalog.filter((mode) => mode.id !== draft.id).map((mode) => mode.id));
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    try {
      await saveMode(draft);
      setSelectedId(draft.id);
      setError(null);
      setStatusMessage("Saved");
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }, [catalog, draft, onSaved, providers]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (dirty && !saving) void persist();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dirty, saving, persist]);

  const requestSelectMode = useCallback((nextId: string) => {
    if (nextId === selectedId) {
      setCompactTab("flow");
      return;
    }
    if (dirty) {
      setPendingSwitchId(nextId);
      return;
    }
    setSelectedId(nextId);
    setCompactTab("flow");
  }, [dirty, selectedId]);

  const appliedNavigationRef = useRef<number | null>(null);
  useEffect(() => {
    if (!requestedMode || appliedNavigationRef.current === requestedMode.navigation) return;
    appliedNavigationRef.current = requestedMode.navigation;
    if (catalog.some((mode) => mode.id === requestedMode.modeId)) {
      requestSelectMode(requestedMode.modeId);
    }
  }, [catalog, requestSelectMode, requestedMode]);

  const openCreateBar = useCallback((template: CreateTemplate = "council", initialName = "") => {
    setAddingNode(null);
    setCreating(template);
    setCreateName(initialName);
    setError(null);
  }, []);

  const create = async () => {
    const id = slugModeId(createName);
    if (!id) {
      setError("Enter a name for the new mode.");
      return;
    }
    const label = createName.trim();
    const firstProvider = providers[0] ?? null;
    const secondProvider = providers[1] ?? providers[0] ?? null;
    let mode: ModeDefinition;
    if (creating === "sequence") {
      mode = sequenceMode(id, label);
    } else if (creating === "council") {
      mode = multiProviderMode(id, label, providers.slice(0, 2));
    } else if (creating === "review-loop") {
      mode = reviewLoopMode(id, label, firstProvider, secondProvider);
    } else if (creating === "clone") {
      mode = cloneAsCustom(draft, id, label);
    } else {
      mode = blankTurnMode(id, label);
    }
    try {
      await saveMode(mode);
      setSelectedId(mode.id);
      setCreating(null);
      setCreateName("");
      setError(null);
      setStatusMessage(`Created "${mode.label}"`);
      setCompactTab("flow");
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const openAddNode = useCallback((afterId: string | null = node?.id ?? null, placement: "sequential" | "parallel" = "sequential") => {
    if (!editableGraph) return;
    setCreating(null);
    const anchor = draft.graph.nodes.find((item) => item.id === afterId) ?? node;
    const anchorProvider = anchor?.provider?.trim() || draft.provider?.trim() || "";
    const suggestedProvider = placement === "parallel"
      ? (providers.find((agent) => agent !== anchorProvider) ?? anchorProvider)
      : "";
    const kind: ModeNodeKind = placement === "parallel" ? "turn" : "turn";
    setAddingNode({
      afterId: anchor && anchor.kind !== "finish" ? anchor.id : null,
      placement: anchor && anchor.kind !== "finish" ? placement : "before-finish",
      kind,
      provider: suggestedProvider,
      model: "",
      title: suggestNodeTitle(kind, suggestedProvider, providerLabel),
      customTitle: false,
    });
    setError(null);
  }, [draft.graph.nodes, draft.provider, editableGraph, node, providerLabel, providers]);

  const confirmAddNode = () => {
    if (!addingNode) return;
    const runsAgent = NODE_KIND_META[addingNode.kind].runsAgent;
    const result = addNodeWithId(draft.graph, addingNode.kind, addingNode.title, {
      provider: runsAgent ? (addingNode.provider || null) : null,
      model: runsAgent ? (addingNode.model || null) : null,
      afterId: addingNode.placement === "before-finish" ? null : addingNode.afterId,
      placement: addingNode.placement === "parallel" ? "parallel" : "sequential",
    });
    setDraft((current) => ({ ...current, graph: result.graph }));
    setNodeId(result.id);
    setInspectorTab("step");
    setAddingNode(null);
    setError(null);
  };

  const handleDuplicateNode = useCallback((id: string, placement: "sequential" | "parallel") => {
    setDraft((current) => {
      const next = duplicateNode(current.graph, id, placement);
      setNodeId(next.id);
      return { ...current, graph: next.graph };
    });
    setInspectorTab("step");
    setError(null);
  }, []);

  const handleRemoveNode = useCallback((id: string) => {
    setDraft((current) => {
      const nextGraph = removeNode(current.graph, id);
      if (nodeId === id) {
        setNodeId(nextGraph.nodes[0]?.id ?? null);
      }
      return { ...current, graph: nextGraph };
    });
    setError(null);
  }, [nodeId]);

  const handleMoveNode = useCallback((id: string, direction: -1 | 1) => {
    setDraft((current) => ({ ...current, graph: moveNodeOrder(current.graph, id, direction) }));
    setError(null);
  }, []);

  const handleAddEdge = useCallback((from: string, to: string, when: ModeEdgeWhen) => {
    setDraft((current) => ({ ...current, graph: addEdge(current.graph, from, to, when) }));
    setError(null);
  }, []);

  const handleUpdateEdge = useCallback((from: string, to: string, when: ModeEdgeWhen) => {
    setDraft((current) => ({ ...current, graph: updateEdge(current.graph, from, to, when) }));
    setError(null);
  }, []);

  const handleRemoveEdge = useCallback((from: string, to: string) => {
    setDraft((current) => ({ ...current, graph: removeEdge(current.graph, from, to) }));
    setError(null);
  }, []);

  const handleSelectNode = useCallback((id: string) => {
    setNodeId(id);
    setInspectorTab("step");
  }, []);

  const runConfirmedAction = async () => {
    const action = confirmAction;
    setConfirmAction(null);
    if (!action) return;
    try {
      if (action === "reset") {
        await resetMode(draft.id);
        setStatusMessage("Reset to defaults");
      } else {
        await deleteMode(draft.id);
        setSelectedId("agent");
        setStatusMessage("Mode deleted");
      }
      setError(null);
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const addNodeProviderForModels = addingNode?.provider || draft.provider || defaultAgent;
  const addNodeModels = useMemo(
    () => (addingNode ? modelsForProvider(addNodeProviderForModels) : { models: [] }),
    [addingNode, addNodeProviderForModels, modelsForProvider],
  );

  const compact = containerWidth < 760;

  const maxGallery = Math.max(
    GALLERY_MIN,
    Math.min(GALLERY_MAX, containerWidth - CENTER_MIN - (layout.inspectorOpen ? layout.inspectorWidth : 0)),
  );
  const maxInspector = Math.max(
    INSPECTOR_MIN,
    Math.min(INSPECTOR_MAX, containerWidth - CENTER_MIN - (layout.galleryOpen ? layout.galleryWidth : 0)),
  );
  const effectiveGalleryWidth = clamp(layout.galleryWidth, GALLERY_MIN, maxGallery);
  const effectiveInspectorWidth = clamp(layout.inspectorWidth, INSPECTOR_MIN, maxInspector);

  const providerIconFor = (value: string) =>
    value ? <ProviderGlyph id={sid(`add-provider-opt-${value}`)} agent={value} label={providerLabel(value)} size="xs" /> : null;

  const activeProviders = modeProviders(draft);
  const previewText = previewTab === "plan"
    ? previewPipelineSummary(draft, providerLabel)
    : node
      ? previewNodePrompt(node, draft.context)
      : previewPrompt(draft);

  const renderCreateBar = () => {
    if (!creating) return null;
    const slug = slugModeId(createName);
    return (
      <div id={sid("modes-create-bar")} className="shrink-0 space-y-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
        <div id={sid("modes-create-head")} className="flex items-center justify-between gap-2">
          <span id={sid("modes-create-heading")} className="text-[11px] font-semibold text-zinc-200">
            New work mode
          </span>
          <button
            id={sid("modes-create-cancel")}
            type="button"
            aria-label="Cancel creating mode"
            onClick={() => setCreating(null)}
            className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X id={sid("modes-create-cancel-icon")} size={12} />
          </button>
        </div>

        <div id={sid("modes-create-templates")} className="flex flex-wrap gap-1.5">
          {CREATE_TEMPLATES.map((tpl) => {
            const active = creating === tpl.id;
            return (
              <button
                id={sid(`modes-create-${tpl.id}`)}
                key={tpl.id}
                type="button"
                aria-pressed={active}
                title={tpl.hint}
                onClick={() => setCreating(tpl.id)}
                className={cn(
                  "rounded-md border px-2 py-1 text-left text-[11px] motion-safe:transition-colors",
                  active
                    ? "border-sky-500/70 bg-sky-950/60 text-sky-200"
                    : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                )}
              >
                <span id={sid(`modes-create-${tpl.id}-label`)} className="font-medium">{tpl.label}</span>
              </button>
            );
          })}
        </div>

        <div id={sid("modes-create-row")} className="flex flex-wrap items-center gap-2">
          <input
            id={sid("modes-create-name")}
            ref={createInputRef}
            className={cn(field, "max-w-64")}
            value={createName}
            placeholder="Mode name (e.g. Claude + Codex review)"
            onChange={(event) => setCreateName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void create();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setCreating(null);
              }
            }}
          />
          {slug ? (
            <span id={sid("modes-create-slug")} className="font-mono text-[10px] text-zinc-500">
              id: {slug}
            </span>
          ) : null}
          <span id={sid("modes-create-template-hint")} className="min-w-0 flex-1 truncate text-[11px] text-zinc-500">
            {CREATE_TEMPLATES.find((item) => item.id === creating)?.hint}
          </span>
          <button
            id={sid("modes-create-confirm")}
            type="button"
            disabled={!slug}
            onClick={() => void create()}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-sky-600 px-3 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
          >
            <Plus id={sid("modes-create-confirm-icon")} size={12} />
            <span id={sid("modes-create-confirm-label")}>Create mode</span>
          </button>
        </div>
      </div>
    );
  };

  const renderAddNodeBar = () => {
    if (!addingNode) return null;
    const runsAgent = NODE_KIND_META[addingNode.kind].runsAgent;
    const anchorTitle = addingNode.afterId
      ? draft.graph.nodes.find((item) => item.id === addingNode.afterId)?.title ?? "selected"
      : null;

    return (
      <div
        id={sid("modes-add-node-bar")}
        className="shrink-0 space-y-2 border-b border-zinc-800 bg-zinc-900/70 px-3 py-2.5"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setAddingNode(null);
          }
        }}
      >
        <div id={sid("modes-add-node-head")} className="flex items-center justify-between gap-2">
          <div id={sid("modes-add-node-title-wrap")} className="flex items-center gap-1.5">
            {addingNode.placement === "parallel" ? (
              <GitFork id={sid("modes-add-node-head-icon")} size={13} className="text-sky-300" />
            ) : (
              <Plus id={sid("modes-add-node-head-icon")} size={13} className="text-sky-300" />
            )}
            <span id={sid("modes-add-node-heading")} className="text-[11px] font-semibold text-zinc-100">
              {addingNode.placement === "parallel" ? "Add parallel agent node" : "Add flowchart node"}
            </span>
          </div>
          <button
            id={sid("modes-add-node-close")}
            type="button"
            aria-label="Cancel adding node"
            onClick={() => setAddingNode(null)}
            className="flex size-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X id={sid("modes-add-node-close-icon")} size={12} />
          </button>
        </div>

        <div id={sid("modes-add-node-grid")} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div id={sid("modes-add-node-kind-field")} className="space-y-1">
            <span id={sid("modes-add-node-kind-label")} className="block text-[10px] font-medium text-zinc-400">Step role</span>
            <Combobox
              id={sid("modes-add-node-kind")}
              aria-label="New step role"
              value={addingNode.kind}
              className="w-full"
              onValueChange={(value) => {
                const nextKind = value as ModeNodeKind;
                setAddingNode((current) => current && ({
                  ...current,
                  kind: nextKind,
                  title: current.customTitle ? current.title : suggestNodeTitle(nextKind, current.provider, providerLabel),
                }));
              }}
            >
              {EDITABLE_NODE_KINDS.filter(kind => kind !== "jev" || !draft.graph.nodes.some(item => item.kind === "jev")).map((kind) => (
                <option id={sid(`modes-add-node-kind-${kind}`)} key={kind} value={kind}>
                  {NODE_KIND_META[kind].label}
                </option>
              ))}
            </Combobox>
          </div>

          {runsAgent ? (
            <div id={sid("modes-add-node-provider-field")} className="space-y-1">
              <span id={sid("modes-add-node-provider-label")} className="block text-[10px] font-medium text-zinc-400">Provider / agent</span>
              <Combobox
                id={sid("modes-add-node-provider")}
                aria-label="New node provider or agent"
                value={addingNode.provider}
                iconFor={providerIconFor}
                className="w-full"
                onValueChange={(value) => {
                  setAddingNode((current) => current && ({
                    ...current,
                    provider: value,
                    model: current.provider === value ? current.model : "",
                    title: current.customTitle ? current.title : suggestNodeTitle(current.kind, value, providerLabel),
                  }));
                }}
              >
                <option id={sid("modes-add-node-provider-inherit")} value="">
                  {draft.provider ? `Inherit (${providerLabel(draft.provider)})` : "Inherit chat provider"}
                </option>
                {providers.map((provider) => (
                  <option id={sid(`modes-add-node-provider-${provider}`)} key={provider} value={provider}>
                    {providerLabel(provider)}
                  </option>
                ))}
              </Combobox>
            </div>
          ) : null}

          {runsAgent ? (
            <div id={sid("modes-add-node-model-field")} className="space-y-1">
              <span id={sid("modes-add-node-model-label")} className="block text-[10px] font-medium text-zinc-400">
                {addingNode.provider
                  ? `Model (${providerLabel(addingNode.provider)})`
                  : draft.provider
                    ? `Model (${providerLabel(draft.provider)})`
                    : "Model (chat provider)"}
              </span>
              <ModelCombobox
                id={sid("modes-add-node-model")}
                value={addingNode.model}
                {...addNodeModels}
                loading={modelsLoading}
                disabled={false}
                dense
                allowCustom
                emptyLabel="Provider default"
                onChange={(nextModel) => setAddingNode((current) => current && ({ ...current, model: nextModel }))}
              />
            </div>
          ) : null}

          <label id={sid("modes-add-node-title-field")} className="block space-y-1">
            <span id={sid("modes-add-node-title-label")} className="block text-[10px] font-medium text-zinc-400">Title</span>
            <input
              id={sid("modes-add-node-title")}
              ref={addNodeTitleRef}
              className={field}
              value={addingNode.title}
              placeholder="Step title"
              onChange={(event) => setAddingNode((current) => current && ({
                ...current,
                title: event.target.value,
                customTitle: event.target.value.trim().length > 0,
              }))}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  confirmAddNode();
                }
              }}
            />
          </label>
        </div>

        <div id={sid("modes-add-node-footer")} className="flex flex-wrap items-center gap-2 pt-0.5">
          {addingNode.kind === "jev" ? (
            <p id={sid("modes-add-jev-hint")} className="max-w-md text-[11px] text-zinc-400">{NODE_KIND_META.jev.hint}</p>
          ) : (
          <div id={sid("modes-add-node-placement")} className="flex flex-wrap items-center gap-1">
            <span id={sid("modes-add-node-placement-label")} className="text-[10px] text-zinc-500">Insert:</span>
            {anchorTitle ? (
              <>
                <button
                  id={sid("modes-add-node-place-seq")}
                  type="button"
                  aria-pressed={addingNode.placement === "sequential"}
                  onClick={() => setAddingNode((current) => current && ({ ...current, placement: "sequential" }))}
                  className={cn(
                    "rounded border px-2 py-0.5 text-[11px]",
                    addingNode.placement === "sequential"
                      ? "border-sky-500/70 bg-sky-950/60 text-sky-200"
                      : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                  )}
                >
                  After &ldquo;{anchorTitle}&rdquo;
                </button>
                <button
                  id={sid("modes-add-node-place-par")}
                  type="button"
                  aria-pressed={addingNode.placement === "parallel"}
                  onClick={() => setAddingNode((current) => current && ({ ...current, placement: "parallel" }))}
                  className={cn(
                    "rounded border px-2 py-0.5 text-[11px]",
                    addingNode.placement === "parallel"
                      ? "border-sky-500/70 bg-sky-950/60 text-sky-200"
                      : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                  )}
                >
                  In parallel with &ldquo;{anchorTitle}&rdquo;
                </button>
              </>
            ) : null}
            <button
              id={sid("modes-add-node-place-end")}
              type="button"
              aria-pressed={addingNode.placement === "before-finish"}
              onClick={() => setAddingNode((current) => current && ({ ...current, placement: "before-finish" }))}
              className={cn(
                "rounded border px-2 py-0.5 text-[11px]",
                addingNode.placement === "before-finish"
                  ? "border-sky-500/70 bg-sky-950/60 text-sky-200"
                  : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
              )}
            >
              Before Finish
            </button>
          </div>
          )}
          <div id={sid("modes-add-node-actions")} className="ml-auto flex items-center gap-1.5">
            <button
              id={sid("modes-add-node-cancel")}
              type="button"
              onClick={() => setAddingNode(null)}
              className={toolbarButton}
            >
              Cancel
            </button>
            <button
              id={sid("modes-add-node-confirm")}
              type="button"
              onClick={confirmAddNode}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-sky-600 px-3 text-xs font-medium text-white hover:bg-sky-500"
            >
              <Plus id={sid("modes-add-node-confirm-icon")} size={12} />
              <span id={sid("modes-add-node-confirm-label")}>Add step</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderMainPane = () => (
    <section id={sid("modes-main")} className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <header id={sid("modes-toolbar")} className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-800 px-3 py-1.5">
        {!compact && !layout.galleryOpen ? (
          <button
            id={sid("modes-gallery-open")}
            type="button"
            title="Show modes sidebar"
            aria-label="Show modes sidebar"
            onClick={() => updateLayout({ galleryOpen: true })}
            className={toolbarButton}
          >
            <PanelLeft id={sid("modes-gallery-open-icon")} size={13} />
          </button>
        ) : null}

        <div id={sid("modes-toolbar-title")} className="mr-auto flex min-w-0 items-center gap-2">
          <ModeGlyph id={sid("modes-toolbar-icon")} mode={draft} size={15} />
          <div id={sid("modes-toolbar-copy")} className="min-w-0">
            <div id={sid("modes-toolbar-name-row")} className="flex items-center gap-1.5">
              <span id={sid("modes-toolbar-name")} className="truncate text-sm font-medium text-zinc-100">
                {draft.label || "Untitled mode"}
              </span>
              {dirty ? (
                <span id={sid("modes-toolbar-dirty")} className="shrink-0 rounded-full bg-amber-950 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                  Unsaved
                </span>
              ) : statusMessage ? (
                <span id={sid("modes-toolbar-status")} className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-950 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                  <Check id={sid("modes-toolbar-status-icon")} size={10} />
                  {statusMessage}
                </span>
              ) : null}
            </div>
            <div id={sid("modes-toolbar-engine")} className="flex items-center gap-1.5 text-[11px] text-zinc-500">
              <span id={sid("modes-toolbar-engine-text")}>
                {engineLabel(engineOf(draft))} · {executableStepCount(draft)} steps
              </span>
              {activeProviders.length > 0 ? (
                <span id={sid("modes-toolbar-providers")} className="inline-flex items-center gap-1 text-zinc-400">
                  <span id={sid("modes-toolbar-providers-sep")}>·</span>
                  {activeProviders.map((agent) => (
                    <span
                      id={sid(`modes-toolbar-provider-${agent}`)}
                      key={agent}
                      title={providerLabel(agent)}
                      className="inline-flex items-center gap-1 rounded bg-zinc-900 px-1 py-0.5 text-[10px] text-zinc-300"
                    >
                      <ProviderGlyph id={sid(`modes-toolbar-provider-${agent}-glyph`)} agent={agent} label={providerLabel(agent)} size="xs" />
                      <span id={sid(`modes-toolbar-provider-${agent}-label`)} className="hidden xl:inline">{providerLabel(agent)}</span>
                    </span>
                  ))}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div id={sid("modes-toolbar-actions")} className="flex flex-wrap items-center gap-1">
          <button
            id={sid("modes-clone")}
            type="button"
            className={toolbarButton}
            title="Clone this mode into a new custom mode"
            onClick={() => openCreateBar("clone", `${draft.label} copy`)}
          >
            <Copy id={sid("modes-clone-icon")} size={12} />
            <span id={sid("modes-clone-label")}>Clone</span>
          </button>

          <button
            id={sid("modes-hide")}
            type="button"
            className={toolbarButton}
            title={draft.hidden ? "Show this mode in the chat mode menu" : "Hide this mode from the chat mode menu"}
            onClick={() => patch({ hidden: !draft.hidden })}
          >
            {draft.hidden ? <Eye id={sid("modes-hide-icon")} size={12} /> : <EyeOff id={sid("modes-hide-icon")} size={12} />}
            <span id={sid("modes-hide-label")}>{draft.hidden ? "Show" : "Hide"}</span>
          </button>

          {draft.builtin ? (
            <button
              id={sid("modes-reset")}
              type="button"
              disabled={!builtinModified && !dirty}
              className={toolbarButton}
              title={builtinModified ? "Reset this built-in mode to defaults" : "No saved overrides to reset"}
              onClick={() => setConfirmAction("reset")}
            >
              <RotateCcw id={sid("modes-reset-icon")} size={12} />
              <span id={sid("modes-reset-label")}>Reset</span>
            </button>
          ) : (
            <button
              id={sid("modes-delete")}
              type="button"
              className={cn(toolbarButton, "hover:text-red-300")}
              title="Delete this custom mode"
              onClick={() => setConfirmAction("delete")}
            >
              <Trash2 id={sid("modes-delete-icon")} size={12} />
              <span id={sid("modes-delete-label")}>Delete</span>
            </button>
          )}

          {dirty ? (
            <button
              id={sid("modes-discard")}
              type="button"
              className={toolbarButton}
              title="Discard unsaved changes"
              onClick={() => {
                setDraft(cloneMode(selected));
                setNodeId(selected.graph.nodes[0]?.id ?? null);
                setError(null);
              }}
            >
              <Undo2 id={sid("modes-discard-icon")} size={12} />
              <span id={sid("modes-discard-label")}>Discard</span>
            </button>
          ) : null}

          <button
            id={sid("modes-save")}
            type="button"
            disabled={saving || !dirty}
            title="Save changes (Ctrl+S)"
            onClick={() => void persist()}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-medium motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-40",
              dirty
                ? "bg-sky-600 text-white hover:bg-sky-500"
                : "border border-zinc-800 bg-zinc-900 text-zinc-400",
            )}
          >
            <Save id={sid("modes-save-icon")} size={12} />
            <span id={sid("modes-save-label")}>{saving ? "Saving…" : "Save"}</span>
          </button>

          {!compact && !layout.inspectorOpen ? (
            <button
              id={sid("modes-inspector-open")}
              type="button"
              title="Show inspector sidebar"
              aria-label="Show inspector sidebar"
              onClick={() => updateLayout({ inspectorOpen: true })}
              className={toolbarButton}
            >
              <PanelRight id={sid("modes-inspector-open-icon")} size={13} />
            </button>
          ) : null}
        </div>
      </header>

      {error ? (
        <div id={sid("modes-error")} role="alert" className="flex shrink-0 items-center justify-between gap-2 border-b border-red-900/60 bg-red-950/50 px-3 py-1.5 text-xs text-red-300">
          <span id={sid("modes-error-text")}>{error}</span>
          <button
            id={sid("modes-error-dismiss")}
            type="button"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
            className="rounded p-0.5 text-red-300 hover:bg-red-900/40"
          >
            <X id={sid("modes-error-dismiss-icon")} size={12} />
          </button>
        </div>
      ) : null}

      {renderCreateBar()}
      {renderAddNodeBar()}

      <div id={sid("modes-flow-wrap")} className="flex min-h-0 flex-1 flex-col">
        <ModesFlow
          id={sid("modes-flow")}
          mode={draft}
          graph={draft.graph}
          selected={node?.id ?? null}
          editable={editableGraph}
          providerLabel={providerLabel}
          modelName={modelName}
          onSelect={(id) => {
            handleSelectNode(id);
            if (!compact && !layout.inspectorOpen) updateLayout({ inspectorOpen: true });
          }}
          onOpenAddNode={openAddNode}
          onDuplicateNode={handleDuplicateNode}
          onRemoveNode={handleRemoveNode}
          onMoveNode={handleMoveNode}
          onCloneEditable={() => openCreateBar("clone", `${draft.label} custom`)}
        />
      </div>

      {!compact && layout.previewOpen ? (
        <Splitter
          id={sid("modes-preview-splitter")}
          orientation="horizontal"
          size={layout.previewHeight}
          min={PREVIEW_MIN}
          max={PREVIEW_MAX}
          invert
          label="Resize preview pane"
          onResize={(previewHeight) => updateLayout({ previewHeight }, false)}
          onCommit={(previewHeight) => updateLayout({ previewHeight }, true)}
          onReset={() => updateLayout({ previewHeight: DEFAULT_LAYOUT.previewHeight }, true)}
        />
      ) : null}

      <div
        id={sid("modes-preview")}
        style={!compact && layout.previewOpen ? { height: `${layout.previewHeight}px` } : undefined}
        className={cn("flex shrink-0 flex-col border-t border-zinc-800 bg-chrome", !layout.previewOpen && "border-t")}
      >
        <div id={sid("modes-preview-head")} className="flex h-8 shrink-0 items-center gap-1.5 px-3">
          <button
            id={sid("modes-preview-toggle")}
            type="button"
            aria-expanded={layout.previewOpen}
            onClick={() => updateLayout({ previewOpen: !layout.previewOpen })}
            className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400 hover:text-zinc-200"
          >
            {layout.previewOpen ? <ChevronDown id={sid("modes-preview-toggle-icon")} size={12} /> : <ChevronUp id={sid("modes-preview-toggle-icon")} size={12} />}
            <span id={sid("modes-preview-label")}>Preview</span>
          </button>
          {layout.previewOpen ? (
            <div id={sid("modes-preview-tabs")} className="ml-2 flex items-center gap-1">
              <button
                id={sid("modes-preview-tab-plan")}
                type="button"
                aria-pressed={previewTab === "plan"}
                onClick={() => setPreviewTab("plan")}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[10px] font-medium",
                  previewTab === "plan" ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300",
                )}
              >
                Execution plan
              </button>
              <button
                id={sid("modes-preview-tab-prompt")}
                type="button"
                aria-pressed={previewTab === "prompt"}
                onClick={() => setPreviewTab("prompt")}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[10px] font-medium",
                  previewTab === "prompt" ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300",
                )}
              >
                {node ? `${node.title} prompt` : "Turn prompt"}
              </button>
            </div>
          ) : null}
        </div>
        {layout.previewOpen ? (
          <pre id={sid("modes-preview-text")} className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap border-t border-zinc-800/70 bg-zinc-950/60 px-3 py-2 font-mono text-[11px] leading-5 text-zinc-300">
            {previewText}
          </pre>
        ) : null}
      </div>
    </section>
  );

  const gallery = (
    <ModeGallery
      sid={sid}
      catalog={catalog}
      selectedId={selectedId}
      dirtySelected={dirty}
      providerLabel={providerLabel}
      onSelect={requestSelectMode}
      onStartCreate={() => {
        openCreateBar("council");
        if (compact) setCompactTab("flow");
      }}
      onCollapse={!compact ? () => updateLayout({ galleryOpen: false }) : undefined}
      width={!compact ? effectiveGalleryWidth : undefined}
      className={compact ? "min-h-0 flex-1" : undefined}
    />
  );

  const inspector = (
    <ModeInspector
      sid={sid}
      draft={draft}
      node={node}
      tab={inspectorTab}
      onTabChange={setInspectorTab}
      providers={providers}
      defaultAgent={defaultAgent}
      providerLabel={providerLabel}
      modelsForProvider={modelsForProvider}
      editable={editableGraph}
      onPatchMode={patch}
      onPatchNode={patchNode}
      onSelectNode={handleSelectNode}
      onDuplicateNode={handleDuplicateNode}
      onRemoveNode={handleRemoveNode}
      onMoveNode={handleMoveNode}
      onAddEdge={handleAddEdge}
      onUpdateEdge={handleUpdateEdge}
      onRemoveEdge={handleRemoveEdge}
      onCloneEditable={() => openCreateBar("clone", `${draft.label} custom`)}
      onCollapse={!compact ? () => updateLayout({ inspectorOpen: false }) : undefined}
      width={!compact ? effectiveInspectorWidth : undefined}
      className={compact ? "min-h-0 flex-1" : undefined}
    />
  );

  return (
    <div
      id={sid("modes-editor")}
      ref={rootRef}
      className={cn("flex min-h-0 min-w-0 flex-1 bg-zinc-950 text-xs text-zinc-300", compact ? "flex-col" : "flex-row")}
    >
      {compact ? (
        <>
          <nav id={sid("modes-compact-nav")} aria-label="Modes builder sections" className="flex shrink-0 items-center gap-1 border-b border-zinc-800 bg-chrome px-2 py-1.5">
            {([
              ["modes", "Modes", PanelLeft],
              ["flow", "Flowchart", Workflow],
              ["inspect", "Inspector", SlidersHorizontal],
            ] as const).map(([key, label, Icon]) => (
              <button
                id={sid(`modes-compact-tab-${key}`)}
                key={key}
                type="button"
                aria-pressed={compactTab === key}
                onClick={() => setCompactTab(key)}
                className={cn(
                  "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium",
                  compactTab === key ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
                )}
              >
                <Icon id={sid(`modes-compact-tab-${key}-icon`)} size={12} />
                <span id={sid(`modes-compact-tab-${key}-label`)}>{label}</span>
              </button>
            ))}
          </nav>
          {compactTab === "modes" ? gallery : compactTab === "inspect" ? inspector : renderMainPane()}
        </>
      ) : (
        <>
          {layout.galleryOpen ? (
            <>
              {gallery}
              <Splitter
                id={sid("modes-gallery-splitter")}
                orientation="vertical"
                size={effectiveGalleryWidth}
                min={GALLERY_MIN}
                max={maxGallery}
                label="Resize modes sidebar"
                onResize={(galleryWidth) => updateLayout({ galleryWidth }, false)}
                onCommit={(galleryWidth) => updateLayout({ galleryWidth }, true)}
                onReset={() => updateLayout({ galleryWidth: DEFAULT_LAYOUT.galleryWidth }, true)}
              />
            </>
          ) : null}

          {renderMainPane()}

          {layout.inspectorOpen ? (
            <>
              <Splitter
                id={sid("modes-inspector-splitter")}
                orientation="vertical"
                size={effectiveInspectorWidth}
                min={INSPECTOR_MIN}
                max={maxInspector}
                invert
                label="Resize inspector sidebar"
                onResize={(inspectorWidth) => updateLayout({ inspectorWidth }, false)}
                onCommit={(inspectorWidth) => updateLayout({ inspectorWidth }, true)}
                onReset={() => updateLayout({ inspectorWidth: DEFAULT_LAYOUT.inspectorWidth }, true)}
              />
              {inspector}
            </>
          ) : null}
        </>
      )}

      <ActionConfirmDialog
        id={sid("modes-unsaved-dialog")}
        title="Unsaved changes"
        copy={`Discard unsaved changes to "${draft.label}" and switch modes?`}
        confirmLabel="Discard & switch"
        confirmTone="destructive"
        open={pendingSwitchId !== null}
        onClose={() => setPendingSwitchId(null)}
        onConfirm={() => {
          const next = pendingSwitchId;
          setPendingSwitchId(null);
          if (next) {
            setSelectedId(next);
            setCompactTab("flow");
          }
        }}
      />

      <ActionConfirmDialog
        id={sid("modes-confirm-dialog")}
        title={confirmAction === "reset" ? "Reset built-in mode" : "Delete custom mode"}
        copy={
          confirmAction === "reset"
            ? `Restore "${draft.label}" to its default steps and settings?`
            : `Delete "${draft.label}" permanently?`
        }
        confirmLabel={confirmAction === "reset" ? "Reset" : "Delete"}
        confirmTone="destructive"
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => void runConfirmedAction()}
      />
    </div>
  );
});
