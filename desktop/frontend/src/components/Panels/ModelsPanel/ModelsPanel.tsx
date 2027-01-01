import {
  ArrowDown,
  ArrowUp,
  Boxes,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  ListTree,
  Mic,
  RefreshCw,
  Search,
  Type,
  Video,
  X,
} from "lucide-react";
import { Activity, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelsDevModel } from "../../../../../types/git";
import { Combobox } from "../../Combobox";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import {
  BUILTIN_AGENTS,
  builtinAgentLabel,
  providerModels,
  runtimeAgents,
  selectableAgents,
} from "../../../lib/agent-models";
import { cn } from "../../../lib/cn";
import { modelsDevCatalog } from "../../../lib/git-client";
import {
  catalogInputs,
  catalogLabs,
  DEFAULT_MODELS_QUERY,
  formatCount,
  formatFlag,
  formatPrice,
  groupModelsByLab,
  isModelEnabled,
  labLogoUrl,
  matchCatalogAgentModels,
  MODELS_DEV_CATALOG_URL,
  MODELS_DEV_SITE,
  modelPageUrl,
  parseModelsDevCatalog,
  visibleModels,
  type EnabledFilter,
  type FlagFilter,
  type ModelsCatalogQuery,
  type ModelsSortKey,
  type WeightsFilter,
} from "../../../lib/models-catalog";
import { openAppLink } from "../../../lib/open-link";
import { useAgentCatalog } from "../../../lib/stores/agent-catalog";
import { useAgents } from "../../../lib/stores/agents";
import { useSettings } from "../../../lib/stores/settings";
import { useOnline } from "../../../lib/use-online";
import { readState, writeState } from "../../../lib/workspace-state";

const STATE_KEY = "modelsPanel";

type Saved = {
  query: ModelsCatalogQuery;
  selected: string | null;
};

function viewKey(instance?: string) {
  return instance ? `${STATE_KEY}:${instance}` : STATE_KEY + ":view";
}

const COLUMNS: { key: ModelsSortKey; label: string; numeric?: boolean }[] = [
  { key: "enabled", label: "Enabled" },
  { key: "name", label: "Model" },
  { key: "lab", label: "Lab" },
  { key: "providers", label: "Providers", numeric: true },
  { key: "context", label: "Context", numeric: true },
  { key: "outputLimit", label: "Output", numeric: true },
  { key: "input", label: "Input" },
  { key: "reasoning", label: "Reasoning" },
  { key: "toolCall", label: "Tool Call" },
  { key: "structured", label: "Structured" },
  { key: "temperature", label: "Temperature" },
  { key: "openWeights", label: "Weights" },
  { key: "price", label: "Price", numeric: true },
  { key: "releaseDate", label: "Release" },
  { key: "lastUpdated", label: "Updated" },
];

const MODALITY_ICON = {
  text: Type,
  image: ImageIcon,
  audio: Mic,
  video: Video,
  pdf: FileText,
} as const;

function sid(instance: string | undefined, id: string) {
  return instance ? `${instance}-${id}` : id;
}

function readSaved(instance?: string): Saved {
  const view = readState<Partial<Saved>>(viewKey(instance), {});
  return {
    query: { ...DEFAULT_MODELS_QUERY, ...(view.query ?? {}) },
    selected: typeof view.selected === "string" ? view.selected : null,
  };
}

async function loadCatalog(refresh: boolean) {
  try {
    return parseModelsDevCatalog(await modelsDevCatalog(refresh));
  } catch (invokeError) {
    const response = await fetch(MODELS_DEV_CATALOG_URL);
    if (!response.ok) throw invokeError instanceof Error ? invokeError : new Error("Could not load the models.dev catalog.");
    return parseModelsDevCatalog(await response.json());
  }
}

function Flag({ id, value }: { id: string; value: boolean | null }) {
  const label = formatFlag(value);
  return (
    <span id={id} className={cn("tabular-nums", value === true ? "text-zinc-200" : "text-zinc-500")}>
      {label}
    </span>
  );
}

const failedLabLogos = new Set<string>();

function LabMark({ id, labId, lab }: { id: string; labId: string; lab: string }) {
  const [failed, setFailed] = useState<string | null>(() => failedLabLogos.has(labId) ? labId : null);
  const broken = failed === labId || failedLabLogos.has(labId);
  return (
    <span id={id} className="flex min-w-0 items-center gap-1.5">
      {broken ? (
        <span id={id + "-fallback"} className="flex size-4 shrink-0 items-center justify-center rounded bg-zinc-800 text-[9px] font-semibold text-zinc-300">
          {lab.slice(0, 1)}
        </span>
      ) : (
        <img
          id={id + "-logo"}
          src={labLogoUrl(labId)}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-4 shrink-0 rounded-sm bg-zinc-800 object-contain p-px"
          onError={() => {
            failedLabLogos.add(labId);
            setFailed(labId);
          }}
        />
      )}
      <span id={id + "-name"} className="truncate">{lab}</span>
    </span>
  );
}

function Modalities({ id, input }: { id: string; input: string[] }) {
  if (!input.length) return <span id={id} className="text-zinc-500">-</span>;
  return (
    <span id={id} className="flex items-center gap-1 text-zinc-400">
      {input.map((item) => {
        const Icon = MODALITY_ICON[item as keyof typeof MODALITY_ICON];
        return Icon ? (
          <span id={id + "-" + item} key={item} title={item} aria-label={item} className="inline-flex">
            <Icon size={13} />
          </span>
        ) : (
          <span id={id + "-" + item} key={item} className="text-[10px] uppercase">{item}</span>
        );
      })}
    </span>
  );
}

function ProviderIcons({ id, agents, label }: { id: string; agents: { agent: string; hidden: boolean }[]; label: (agent: string) => string }) {
  if (!agents.length) return null;
  return (
    <span id={id} className="flex max-w-[7.5rem] shrink-0 flex-wrap items-center justify-end gap-0.5">
      {agents.map(({ agent, hidden }) => (
        <span
          id={id + "-" + agent}
          key={agent}
          title={label(agent) + (hidden ? " · hidden" : "")}
          aria-label={label(agent)}
          className={cn("flex size-5 items-center justify-center rounded-sm border border-zinc-800 bg-zinc-900", hidden && "opacity-35")}
        >
          {hasAgentBrand(agent) ? (
            <AgentBrandIcon id={id + "-" + agent + "-icon"} agent={agent} className="size-3.5" />
          ) : (
            <span id={id + "-" + agent + "-letter"} className="text-[9px] font-semibold text-zinc-300">{(label(agent).trim()[0] ?? agent[0] ?? "?").toUpperCase()}</span>
          )}
        </span>
      ))}
    </span>
  );
}

function FilterChip({ id, active, children, onClick }: { id: string; active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button
      id={id}
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
        active ? "border-sky-500/50 bg-sky-500/15 text-sky-200" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
      )}
    >
      {children}
    </button>
  );
}

type OfferedRow = { agent: string; id: string; name: string; hidden: boolean };
type ProviderBadge = { agent: string; hidden: boolean };
const EMPTY_OFFERED: OfferedRow[] = [];
const EMPTY_PROVIDERS: ProviderBadge[] = [];

type ModelRowProps = {
  id: (name: string) => string;
  model: ModelsDevModel;
  enabled: boolean;
  providers: ProviderBadge[];
  active: boolean;
  agentLabel: (agent: string) => string;
  onSelect: (modelId: string) => void;
  onSetEnabled: (model: ModelsDevModel, enabled: boolean) => void;
};

const CompactModelRow = memo(function CompactModelRow({ id, model, enabled, providers, active, agentLabel, onSelect, onSetEnabled }: ModelRowProps) {
  const offered = providers.length > 0;
  const rowId = model.id.replace(/[^a-zA-Z0-9_-]/g, "-");
  return (
    <li
      id={id("models-compact-row-" + rowId)}
      className={cn("flex items-start gap-2 px-3 py-2 hover:bg-zinc-900/80", active && "bg-sky-500/10", !enabled && "opacity-55")}
    >
      <label id={id("models-compact-enabled-label-" + rowId)} className="mt-0.5 inline-flex" onClick={(event) => event.stopPropagation()}>
        <input
          id={id("models-compact-enabled-" + rowId)}
          type="checkbox"
          checked={enabled}
          disabled={!offered}
          title={offered ? undefined : "Not offered by an enabled agent"}
          onChange={(event) => onSetEnabled(model, event.target.checked)}
          aria-label={`${enabled ? "Disable" : "Enable"} ${model.name}`}
        />
      </label>
      <button id={id("models-compact-open-" + rowId)} type="button" onClick={() => onSelect(model.id)} className="min-w-0 flex-1 text-left">
        <span id={id("models-compact-title-" + rowId)} className="flex items-center gap-2">
          <span id={id("models-compact-name-" + rowId)} className="min-w-0 flex-1 truncate font-medium text-zinc-100">{model.name}</span>
          <ProviderIcons id={id("models-compact-providers-" + rowId)} agents={providers} label={agentLabel} />
        </span>
        <span id={id("models-compact-id-" + rowId)} className="block truncate font-mono text-[10px] text-zinc-500">{model.id}</span>
        <span id={id("models-compact-meta-" + rowId)} className="mt-1 flex min-w-0 items-center gap-2 text-[11px] text-zinc-400">
          <LabMark id={id("models-compact-lab-" + rowId)} labId={model.labId} lab={model.lab} />
          <span id={id("models-compact-price-" + rowId)} className="ml-auto shrink-0 tabular-nums">{formatPrice(model.inputPrice, model.outputPrice)}</span>
        </span>
      </button>
    </li>
  );
});

const WideModelRow = memo(function WideModelRow({ id, model, enabled, providers, active, agentLabel, onSelect, onSetEnabled }: ModelRowProps) {
  const offered = providers.length > 0;
  return (
    <tr
      id={id("models-row-" + model.id.replace(/[^a-zA-Z0-9_-]/g, "-"))}
      onClick={() => onSelect(model.id)}
      className={cn("cursor-pointer border-b border-zinc-900 hover:bg-zinc-900/80", active && "bg-sky-500/10", !enabled && "opacity-55")}
    >
      <td id={id("models-cell-enabled-" + model.id)} className="sticky left-0 z-10 border-b border-zinc-900 bg-zinc-950 px-2 py-2">
        <label id={id("models-enabled-label-" + model.id)} className="inline-flex items-center" onClick={(event) => event.stopPropagation()}>
          <input
            id={id("models-enabled-toggle-" + model.id)}
            type="checkbox"
            checked={enabled}
            disabled={!offered}
            title={offered ? undefined : "Not offered by an enabled agent"}
            onChange={(event) => onSetEnabled(model, event.target.checked)}
            aria-label={`${enabled ? "Disable" : "Enable"} ${model.name}`}
          />
        </label>
      </td>
      <td id={id("models-cell-name-" + model.id)} className="sticky left-16 z-10 border-b border-zinc-900 bg-zinc-950 px-2 py-2">
        <div id={id("models-title-" + model.id)} className="flex items-center gap-2">
          <div id={id("models-name-" + model.id)} className="min-w-0 flex-1 font-medium text-zinc-100">{model.name}</div>
          <ProviderIcons id={id("models-providers-" + model.id)} agents={providers} label={agentLabel} />
        </div>
        <div id={id("models-id-" + model.id)} className="font-mono text-[10px] text-zinc-500">{model.id}</div>
      </td>
      <td id={id("models-cell-lab-" + model.id)} className="border-b border-zinc-900 px-2 py-2">
        <LabMark id={id("models-labmark-" + model.id)} labId={model.labId} lab={model.lab} />
      </td>
      <td id={id("models-cell-providers-" + model.id)} className="border-b border-zinc-900 px-2 py-2 text-right tabular-nums text-zinc-300">{model.providers}</td>
      <td id={id("models-cell-context-" + model.id)} className="border-b border-zinc-900 px-2 py-2 text-right tabular-nums text-zinc-300">{formatCount(model.context)}</td>
      <td id={id("models-cell-output-" + model.id)} className="border-b border-zinc-900 px-2 py-2 text-right tabular-nums text-zinc-300">{formatCount(model.outputLimit)}</td>
      <td id={id("models-cell-input-" + model.id)} className="border-b border-zinc-900 px-2 py-2"><Modalities id={id("models-modalities-" + model.id)} input={model.input} /></td>
      <td id={id("models-cell-reasoning-" + model.id)} className="border-b border-zinc-900 px-2 py-2"><Flag id={id("models-reasoning-" + model.id)} value={model.reasoning} /></td>
      <td id={id("models-cell-tools-" + model.id)} className="border-b border-zinc-900 px-2 py-2"><Flag id={id("models-tools-" + model.id)} value={model.toolCall} /></td>
      <td id={id("models-cell-structured-" + model.id)} className="border-b border-zinc-900 px-2 py-2"><Flag id={id("models-structured-" + model.id)} value={model.structured} /></td>
      <td id={id("models-cell-temp-" + model.id)} className="border-b border-zinc-900 px-2 py-2"><Flag id={id("models-temp-" + model.id)} value={model.temperature} /></td>
      <td id={id("models-cell-weights-" + model.id)} className="border-b border-zinc-900 px-2 py-2">
        {model.openWeights && model.weightsUrl ? (
          <button id={id("models-weights-link-" + model.id)} type="button" className="text-sky-400 hover:underline" onClick={(event) => { event.stopPropagation(); void openAppLink(model.weightsUrl!); }}>Open</button>
        ) : <span id={id("models-weights-closed-" + model.id)} className="text-zinc-500">{model.openWeights ? "Open" : "Closed"}</span>}
      </td>
      <td id={id("models-cell-price-" + model.id)} className="border-b border-zinc-900 px-2 py-2 text-right tabular-nums text-zinc-300">{formatPrice(model.inputPrice, model.outputPrice)}</td>
      <td id={id("models-cell-release-" + model.id)} className="border-b border-zinc-900 px-2 py-2 tabular-nums text-zinc-400">{model.releaseDate ?? "-"}</td>
      <td id={id("models-cell-updated-" + model.id)} className="border-b border-zinc-900 px-2 py-2 tabular-nums text-zinc-400">{model.lastUpdated ?? "-"}</td>
    </tr>
  );
});

function Retained({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useLayoutEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? <Activity mode={active ? "visible" : "hidden"}>{children}</Activity> : null;
}

export const ModelsPanel = memo(function ModelsPanel({ instance, visible = true }: { instance?: string; visible?: boolean }) {
  return (
    <Retained active={visible}>
      <ModelsPanelBody instance={instance} visible={visible} />
    </Retained>
  );
});

function ModelsPanelBody({ instance, visible }: { instance?: string; visible: boolean }) {
  const id = useCallback((name: string) => sid(instance, name), [instance]);
  const saved = useMemo(() => readSaved(instance), [instance]);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const initialLoadRef = useRef(false);
  const lastSavedRef = useRef<string | null>(null);
  const [wide, setWide] = useState(true);
  const [query, setQuery] = useState<ModelsCatalogQuery>(saved.query);
  const [selected, setSelected] = useState<string | null>(saved.selected);
  const [expandedLabs, setExpandedLabs] = useState<ReadonlySet<string>>(() => new Set());
  const [models, setModels] = useState<ModelsDevModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const ready = useSettings((state) => state.settings !== null);
  const agents = useSettings((state) => state.agents);
  const saveAgents = useSettings((state) => state.saveAgents);
  const catalog = useAgentCatalog((state) => state.catalog);
  const advertised = useAgentCatalog((state) => state.advertised);
  const ensureLoaded = useAgentCatalog((state) => state.ensureLoaded);
  const builtin = useAgents((state) => state.runtime?.builtinAgents);
  const online = useOnline();
  const listed = useMemo(() => {
    const known = builtin?.length ? builtin : BUILTIN_AGENTS;
    const custom = agents.customAgents.map((agent) => agent.name.trim().toLowerCase()).filter(Boolean);
    return selectableAgents(runtimeAgents([...known, ...custom]), agents.enabledAgents, agents.agentOrder, agents.modelIgnore);
  }, [builtin, agents.customAgents, agents.enabledAgents, agents.agentOrder, agents.modelIgnore]);

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const catalog = await loadCatalog(force);
      setModels(catalog.models);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the models.dev catalog.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialLoadRef.current) return;
    initialLoadRef.current = true;
    void refresh(false);
  }, [refresh]);

  useEffect(() => {
    if (visible && ready) ensureLoaded(listed, online);
  }, [visible, ready, listed, online, ensureLoaded]);

  useEffect(() => {
    const node = panelRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 760));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const next = JSON.stringify({ instance, query, selected });
    if (lastSavedRef.current === next) return;
    lastSavedRef.current = next;
    writeState(viewKey(instance), { query, selected });
  }, [instance, query, selected]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible]);

  const labs = useMemo(() => catalogLabs(models), [models]);
  const inputs = useMemo(() => catalogInputs(models), [models]);
  const offeredAgentModels = useMemo(() => {
    const rows: OfferedRow[] = [];
    for (const agent of listed) {
      const hidden = new Set(agents.hiddenModels[agent] ?? []);
      const data = providerModels(agent, agents.models[agent] ?? "", catalog[agent] ?? [], advertised, catalog, agents.modelIgnore);
      for (const model of data.rows) rows.push({ agent, id: model.id, name: model.name, hidden: hidden.has(model.id) });
    }
    return rows;
  }, [listed, agents.hiddenModels, agents.modelIgnore, agents.models, catalog, advertised]);
  const agentLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const item of agents.customAgents) {
      const key = item.name.trim().toLowerCase();
      if (key && item.label) labels.set(key, item.label);
    }
    return labels;
  }, [agents.customAgents]);
  const agentLabel = useCallback((agent: string) => agentLabels.get(agent) || builtinAgentLabel(agent), [agentLabels]);
  const { offeredByModelId, providersByModelId, enabledIds } = useMemo(() => {
    const offeredMap = matchCatalogAgentModels(models, offeredAgentModels);
    const providersMap = new Map<string, ProviderBadge[]>();
    const enabled = new Set<string>();
    for (const [modelId, matches] of offeredMap) {
      const hiddenByAgent = new Map<string, boolean>();
      let anyVisible = false;
      for (const row of matches) {
        if (!row.hidden) anyVisible = true;
        const currentHidden = hiddenByAgent.get(row.agent);
        hiddenByAgent.set(row.agent, currentHidden == null ? row.hidden : currentHidden && row.hidden);
      }
      if (anyVisible) enabled.add(modelId);
      providersMap.set(
        modelId,
        listed.filter((agent) => hiddenByAgent.has(agent)).map((agent) => ({ agent, hidden: hiddenByAgent.get(agent) === true })),
      );
    }
    return { offeredByModelId: offeredMap, providersByModelId: providersMap, enabledIds: enabled };
  }, [models, offeredAgentModels, listed]);
  const rows = useMemo(() => visibleModels(models, query, enabledIds), [models, query, enabledIds]);
  const groups = useMemo(() => query.groupByLab ? groupModelsByLab(rows) : null, [query.groupByLab, rows]);
  const enabledCount = enabledIds.size;
  const current = useMemo(
    () => (selected ? rows.find((model) => model.id === selected) ?? models.find((model) => model.id === selected) ?? null : null),
    [selected, rows, models],
  );
  const searching = query.search.trim().length > 0;
  const labOpen = (labId: string) => searching || expandedLabs.has(labId);

  const patchQuery = (patch: Partial<ModelsCatalogQuery>) => setQuery((currentQuery) => ({ ...currentQuery, ...patch }));

  const toggleGroupByLab = () => {
    setQuery((currentQuery) => ({ ...currentQuery, groupByLab: !currentQuery.groupByLab }));
    setExpandedLabs(new Set());
  };

  const toggleLab = (labId: string) => {
    setExpandedLabs((currentLabs) => {
      const next = new Set(currentLabs);
      if (next.has(labId)) next.delete(labId);
      else next.add(labId);
      return next;
    });
  };

  const offeredFor = useCallback((model: ModelsDevModel) => offeredByModelId.get(model.id) ?? EMPTY_OFFERED, [offeredByModelId]);
  const providersFor = useCallback((model: ModelsDevModel) => providersByModelId.get(model.id) ?? EMPTY_PROVIDERS, [providersByModelId]);
  const onSelect = useCallback((modelId: string) => setSelected(modelId), []);

  const toggleSort = (key: ModelsSortKey) => {
    setQuery((currentQuery) => currentQuery.sort === key
      ? { ...currentQuery, direction: currentQuery.direction === "asc" ? "desc" : "asc" }
      : { ...currentQuery, sort: key, direction: key === "name" || key === "lab" ? "asc" : "desc" });
  };

  const setEnabledStateRef = useRef({ agents, listed, offeredByModelId, saveAgents });
  setEnabledStateRef.current = { agents, listed, offeredByModelId, saveAgents };
  const setEnabled = useCallback((model: ModelsDevModel, enabled: boolean) => {
    const { agents: currentAgents, listed: currentListed, offeredByModelId: currentOffered, saveAgents: save } = setEnabledStateRef.current;
    const matches = currentOffered.get(model.id) ?? EMPTY_OFFERED;
    if (!matches.length) return;
    const hiddenModels = { ...currentAgents.hiddenModels };
    for (const agent of currentListed) {
      const ids = matches.filter((row) => row.agent === agent).map((row) => row.id);
      if (!ids.length) continue;
      const hidden = new Set(hiddenModels[agent] ?? []);
      for (const id of ids) {
        if (enabled) hidden.delete(id);
        else hidden.add(id);
      }
      if (hidden.size) hiddenModels[agent] = [...hidden];
      else delete hiddenModels[agent];
    }
    void save({ ...currentAgents, hiddenModels });
  }, []);

  const setShownEnabled = (enabled: boolean) => {
    const hiddenModels = { ...agents.hiddenModels };
    let changed = false;
    for (const model of rows) {
      const matches = offeredFor(model);
      for (const agent of listed) {
        const ids = matches.filter((row) => row.agent === agent).map((row) => row.id);
        if (!ids.length) continue;
        const hidden = new Set(hiddenModels[agent] ?? []);
        for (const id of ids) {
          if (enabled) {
            if (hidden.delete(id)) changed = true;
          } else if (!hidden.has(id)) {
            hidden.add(id);
            changed = true;
          }
        }
        if (hidden.size) hiddenModels[agent] = [...hidden];
        else delete hiddenModels[agent];
      }
    }
    if (changed) void saveAgents({ ...agents, hiddenModels });
  };

  const copyId = async (modelId: string) => {
    await navigator.clipboard.writeText(modelId);
    setCopied(modelId);
    window.setTimeout(() => setCopied((currentCopied) => currentCopied === modelId ? null : currentCopied), 1200);
  };

  return (
    <section ref={panelRef} id={id("models-panel")} data-text-find="" className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950 text-xs text-zinc-200">
      <header id={id("models-header")} className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
        <Boxes id={id("models-icon")} size={14} className="text-zinc-400" />
        <div id={id("models-heading")} className="min-w-0 flex-1">
          <h2 id={id("models-title")} className="font-medium">Models</h2>
          <p id={id("models-subtitle")} className="truncate text-[11px] text-zinc-500">models.dev catalog with search, filters, and enabled models</p>
        </div>
        <span id={id("models-count")} className="rounded-full bg-zinc-900 px-2 py-0.5 text-[11px] tabular-nums text-zinc-400">
          {rows.length.toLocaleString("en-US")} shown
        </span>
        <span id={id("models-enabled-count")} className="rounded-full bg-sky-950 px-2 py-0.5 text-[11px] tabular-nums text-sky-300">
          {enabledCount.toLocaleString("en-US")} enabled
        </span>
        <button id={id("models-refresh")} type="button" title="Refresh catalog" aria-label="Refresh catalog" disabled={loading}
          onClick={() => void refresh(true)} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50">
          <RefreshCw size={14} className={cn(loading && "motion-safe:animate-spin")} />
        </button>
        <button id={id("models-open-site")} type="button" title="Open models.dev" aria-label="Open models.dev"
          onClick={() => void openAppLink(MODELS_DEV_SITE)} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          <ExternalLink size={14} />
        </button>
      </header>

      <div id={id("models-toolbar")} className="space-y-2 border-b border-zinc-800 px-3 py-2">
        <label id={id("models-search-label")} className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-2 py-1.5 focus-within:border-sky-500">
          <Search id={id("models-search-icon")} size={13} className="shrink-0 text-zinc-500" />
          <input
            id={id("models-search")}
            ref={searchRef}
            value={query.search}
            onChange={(event) => patchQuery({ search: event.target.value })}
            placeholder="Search models, labs, providers, ids"
            className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-600"
          />
          {query.search ? (
            <button id={id("models-search-clear")} type="button" aria-label="Clear search" onClick={() => patchQuery({ search: "" })} className="text-zinc-500 hover:text-zinc-200">
              <X size={12} />
            </button>
          ) : <span id={id("models-search-hint")} className="hidden text-[10px] text-zinc-600 sm:inline">/</span>}
        </label>

        <div id={id("models-filters")} className="flex flex-wrap items-center gap-1.5">
          {(["all", "enabled", "disabled"] as EnabledFilter[]).map((value) => (
            <FilterChip key={value} id={id("models-enabled-" + value)} active={query.enabled === value} onClick={() => patchQuery({ enabled: value })}>
              {value === "all" ? "All" : value === "enabled" ? "Enabled" : "Disabled"}
            </FilterChip>
          ))}
          <Combobox id={id("models-lab")} value={query.lab} searchable onValueChange={(lab) => patchQuery({ lab })} className="min-w-32">
            <option id={id("models-lab-all")} value="">All labs</option>
            {labs.map((lab) => <option id={id("models-lab-" + lab.id)} key={lab.id} value={lab.id}>{lab.label}</option>)}
          </Combobox>
          <Combobox id={id("models-input")} value={query.input} onValueChange={(input) => patchQuery({ input })} className="min-w-28">
            <option id={id("models-input-all")} value="">Any input</option>
            {inputs.map((input) => <option id={id("models-input-" + input)} key={input} value={input}>{input}</option>)}
          </Combobox>
          {([
            ["reasoning", "Reasoning"],
            ["toolCall", "Tools"],
            ["structured", "Structured"],
            ["temperature", "Temp"],
          ] as const).map(([key, label]) => (
            <Combobox key={key} id={id("models-" + key)} value={query[key]} onValueChange={(value) => patchQuery({ [key]: value as FlagFilter })} className="min-w-24">
              <option id={id("models-" + key + "-all")} value="all">{label}</option>
              <option id={id("models-" + key + "-yes")} value="yes">{label} yes</option>
              <option id={id("models-" + key + "-no")} value="no">{label} no</option>
            </Combobox>
          ))}
          <Combobox id={id("models-weights")} value={query.weights} onValueChange={(weights) => patchQuery({ weights: weights as WeightsFilter })} className="min-w-28">
            <option id={id("models-weights-all")} value="all">Any weights</option>
            <option id={id("models-weights-open")} value="open">Open</option>
            <option id={id("models-weights-closed")} value="closed">Closed</option>
          </Combobox>
          <FilterChip id={id("models-group-lab")} active={query.groupByLab} onClick={toggleGroupByLab}>
            <span id={id("models-group-lab-label")} className="inline-flex items-center gap-1"><ListTree size={11} /> Group by Lab</span>
          </FilterChip>
          <button id={id("models-enable-shown")} type="button" onClick={() => setShownEnabled(true)} className="rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">Enable shown</button>
          <button id={id("models-disable-shown")} type="button" onClick={() => setShownEnabled(false)} className="rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">Disable shown</button>
          <button id={id("models-reset")} type="button" onClick={() => { setQuery(DEFAULT_MODELS_QUERY); setExpandedLabs(new Set()); }} className="rounded px-2 py-1 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">Reset</button>
        </div>
      </div>

      <div id={id("models-body")} className="flex min-h-0 min-w-0 flex-1">
        <div id={id("models-table-wrap")} className="min-h-0 min-w-0 flex-1 overflow-auto">
          {error ? (
            <div id={id("models-error")} className="space-y-2 p-4 text-zinc-400">
              <p id={id("models-error-text")}>{error}</p>
              <button id={id("models-error-retry")} type="button" onClick={() => void refresh(true)} className="rounded bg-zinc-800 px-2 py-1 text-zinc-100 hover:bg-zinc-700">Retry</button>
            </div>
          ) : loading && !models.length ? (
            <p id={id("models-loading")} className="p-4 text-zinc-500">Loading models.dev catalog…</p>
          ) : !rows.length ? (
            <p id={id("models-empty")} className="p-4 text-zinc-500">No models match these filters.</p>
          ) : !wide ? (
            <div id={id("models-compact")} className="divide-y divide-zinc-900">
              {(groups ?? [{ id: "all", label: "", models: rows }]).map((group) => {
                const open = !groups || labOpen(group.id);
                return (
                  <section id={id("models-compact-group-" + group.id)} key={group.id}>
                    {groups ? (
                      <button id={id("models-compact-group-toggle-" + group.id)} type="button" aria-expanded={open} onClick={() => toggleLab(group.id)}
                        className="flex w-full items-center gap-2 bg-zinc-950 px-3 py-2 text-left hover:bg-zinc-900">
                        <ChevronRight id={id("models-compact-group-arrow-" + group.id)} size={13} className={cn("shrink-0 text-zinc-500", open && "rotate-90")} />
                        <LabMark id={id("models-compact-group-lab-" + group.id)} labId={group.id} lab={group.label} />
                        <span id={id("models-compact-group-count-" + group.id)} className="ml-auto rounded-full bg-zinc-900 px-1.5 text-[10px] tabular-nums text-zinc-400">{group.models.length}</span>
                      </button>
                    ) : null}
                    {open ? (
                      <ul id={id("models-compact-group-list-" + group.id)} className="divide-y divide-zinc-900">
                        {group.models.map((model) => (
                          <CompactModelRow
                            key={model.id}
                            id={id}
                            model={model}
                            enabled={isModelEnabled(model.id, enabledIds)}
                            providers={providersFor(model)}
                            active={current?.id === model.id}
                            agentLabel={agentLabel}
                            onSelect={onSelect}
                            onSetEnabled={setEnabled}
                          />
                        ))}
                      </ul>
                    ) : null}
                  </section>
                );
              })}
            </div>
          ) : (
            <table id={id("models-table")} className="min-w-[1180px] w-full border-separate border-spacing-0 text-left">
              <thead id={id("models-thead")} className="sticky top-0 z-10 bg-zinc-950/95 backdrop-blur">
                <tr id={id("models-head-row")}>
                  {COLUMNS.map((column) => {
                    const active = query.sort === column.key;
                    return (
                      <th key={column.key} id={id("models-col-" + column.key)} className={cn("border-b border-zinc-800 bg-zinc-950 px-2 py-2 text-[10px] font-semibold uppercase tracking-wide text-zinc-500", column.numeric && "text-right", column.key === "enabled" && "sticky left-0 z-20", column.key === "name" && "sticky left-16 z-20")}>
                        <button id={id("models-sort-" + column.key)} type="button" onClick={() => toggleSort(column.key)}
                          className={cn("inline-flex items-center gap-1 hover:text-zinc-200", column.numeric && "w-full justify-end", active && "text-zinc-200")}>
                          {column.label}
                          {active ? (query.direction === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />) : null}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody id={id("models-tbody")}>
                {(groups ?? [{ id: "all", label: "", models: rows }]).flatMap((group) => {
                  const open = !groups || labOpen(group.id);
                  const header = groups ? [(
                    <tr id={id("models-group-" + group.id)} key={"group-" + group.id} className="bg-zinc-950">
                      <td id={id("models-group-cell-" + group.id)} colSpan={COLUMNS.length} className="border-b border-zinc-800 px-2 py-1.5">
                        <button id={id("models-group-toggle-" + group.id)} type="button" aria-expanded={open} onClick={() => toggleLab(group.id)} className="flex w-full items-center gap-2 text-left hover:text-zinc-100">
                          <ChevronRight id={id("models-group-arrow-" + group.id)} size={13} className={cn("shrink-0 text-zinc-500", open && "rotate-90")} />
                          <LabMark id={id("models-group-lab-" + group.id)} labId={group.id} lab={group.label} />
                          <span id={id("models-group-count-" + group.id)} className="rounded-full bg-zinc-900 px-1.5 text-[10px] tabular-nums text-zinc-400">{group.models.length}</span>
                        </button>
                      </td>
                    </tr>
                  )] : [];
                  if (!open) return header;
                  return [...header, ...group.models.map((model) => (
                    <WideModelRow
                      key={model.id}
                      id={id}
                      model={model}
                      enabled={isModelEnabled(model.id, enabledIds)}
                      providers={providersFor(model)}
                      active={current?.id === model.id}
                      agentLabel={agentLabel}
                      onSelect={onSelect}
                      onSetEnabled={setEnabled}
                    />
                  ))];
                })}
              </tbody>
            </table>
          )}
        </div>

        {current ? (
          <aside id={id("models-detail")} className={cn("flex flex-col border-zinc-800 bg-zinc-950", wide ? "w-[min(22rem,42%)] min-w-64 shrink-0 border-l" : "absolute inset-0 z-20")}>
            <div id={id("models-detail-header")} className="flex items-start gap-2 border-b border-zinc-800 px-3 py-2">
              <div id={id("models-detail-heading")} className="min-w-0 flex-1">
                <div id={id("models-detail-title-row")} className="flex items-center gap-2">
                  <h3 id={id("models-detail-title")} className="min-w-0 flex-1 truncate font-medium">{current.name}</h3>
                  <ProviderIcons id={id("models-detail-providers")} agents={providersFor(current)} label={agentLabel} />
                </div>
                <p id={id("models-detail-id")} className="truncate font-mono text-[10px] text-zinc-500">{current.id}</p>
              </div>
              <button id={id("models-detail-close")} type="button" aria-label="Close model details" onClick={() => setSelected(null)} className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
                <X size={13} />
              </button>
            </div>
            <div id={id("models-detail-body")} className="min-h-0 flex-1 space-y-3 overflow-auto px-3 py-3">
              <label id={id("models-detail-enabled")} className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 px-2 py-1.5">
                <span id={id("models-detail-enabled-label")}>Enabled</span>
                <input id={id("models-detail-enabled-toggle")} type="checkbox" checked={isModelEnabled(current.id, enabledIds)} disabled={!offeredFor(current).length} onChange={(event) => setEnabled(current, event.target.checked)} />
              </label>
              {current.description ? <p id={id("models-detail-description")} className="leading-5 text-zinc-400">{current.description}</p> : null}
              <dl id={id("models-detail-facts")} className="grid grid-cols-2 gap-2 text-[11px]">
                {[
                  ["Lab", current.lab],
                  ["Family", current.family ?? "-"],
                  ["Context", formatCount(current.context)],
                  ["Output", formatCount(current.outputLimit)],
                  ["Price", formatPrice(current.inputPrice, current.outputPrice)],
                  ["Released", current.releaseDate ?? "-"],
                  ["Updated", current.lastUpdated ?? "-"],
                  ["Weights", current.openWeights ? "Open" : "Closed"],
                ].map(([label, value]) => (
                  <div id={id("models-detail-fact-" + label.toLowerCase())} key={label} className="rounded-md bg-zinc-900/80 px-2 py-1.5">
                    <dt id={id("models-detail-fact-" + label.toLowerCase() + "-label")} className="text-zinc-500">{label}</dt>
                    <dd id={id("models-detail-fact-" + label.toLowerCase() + "-value")} className="truncate text-zinc-200">{value}</dd>
                  </div>
                ))}
              </dl>
              <div id={id("models-detail-actions")} className="flex flex-wrap gap-1.5">
                <button id={id("models-detail-copy")} type="button" onClick={() => void copyId(current.id)} className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] hover:bg-zinc-700">
                  {copied === current.id ? <Check size={12} /> : <Copy size={12} />}
                  {copied === current.id ? "Copied" : "Copy id"}
                </button>
                <button id={id("models-detail-open")} type="button" onClick={() => void openAppLink(modelPageUrl(current.id))} className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-[11px] hover:bg-zinc-700">
                  <ExternalLink size={12} /> models.dev
                </button>
              </div>
              <div id={id("models-detail-providers")}>
                <h4 id={id("models-detail-providers-title")} className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">Providers ({current.offers.length})</h4>
                <ul id={id("models-detail-provider-list")} className="space-y-1">
                  {current.offers.map((offer) => (
                    <li id={id("models-detail-provider-" + offer.provider + "-" + offer.modelId.replace(/[^a-zA-Z0-9_-]/g, "-"))} key={offer.provider + offer.modelId} className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-zinc-900">
                      <ChevronRight size={11} className="shrink-0 text-zinc-600" />
                      <span id={id("models-detail-provider-name-" + offer.provider)} className="min-w-0 flex-1 truncate">{offer.providerName}</span>
                      <span id={id("models-detail-provider-price-" + offer.provider)} className="shrink-0 tabular-nums text-zinc-500">{formatPrice(offer.inputPrice, offer.outputPrice)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
