import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CircleCheck,
  CircleX,
  Copy,
  GripVertical,
  LayoutGrid,
  ListFilter,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { AgentModelQuote } from "../../../../types/git";
import {
  advertisedModelsFor,
  BUILTIN_AGENTS,
  builtinAgentLabel,
  isThinkingLevel,
  priceTone,
  quotesForAdvertised,
  selectableAgents,
  orderAgents,
  THINKING_LEVELS,
} from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { useAgents } from "../../lib/stores/agents";
import { domId } from "../../lib/tree";
import { useOnline } from "../../lib/use-online";
import { dragHas } from "../../lib/workbench-drag";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { Button } from "../Button";
import { Dialog } from "../Dialogs/Dialog";
import {
  AGENT_ORDER_MIME,
  AUTH_LABELS,
  MAX_CUSTOM_AGENTS,
  NAME_PATTERN,
  renameAgentOrder,
  splitCommand,
  ThinkingSelect,
  type AgentSettingsDraft,
  type CustomAgentDraft,
} from "./AgentSettings";
import { ModelPrice } from "./ModelCombobox";

type AgentSettingsPanelProps = {
  busy: boolean;
  value: AgentSettingsDraft;
  error: string | null;
  onChange: (patch: Partial<AgentSettingsDraft>) => void;
  onSubmit: () => void;
  onOpenAgentSecurity?: () => void;
};

type StudioLayout = "studio" | "overview";
type ProviderFilter = "all" | "enabled" | "installed" | "updates" | "custom";
type ModelFilter = "all" | "visible" | "hidden" | "budget" | "standard" | "premium";
type ModelSort = "default" | "name" | "price-asc" | "price-desc" | "visible-first";

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500 disabled:opacity-50";

function ToggleSwitch({
  id,
  checked,
  disabled,
  label,
  title,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  label: string;
  title?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onChange(!checked);
      }}
      className={cn(
        "relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "border-sky-500/70 bg-sky-600" : "border-zinc-700 bg-zinc-800",
      )}
    >
      <span
        className={cn(
          "inline-block size-3 rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

function ProviderBadge({ agent, size = "sm" }: { agent: string; size?: "sm" | "md" }) {
  if (hasAgentBrand(agent)) {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900",
          size === "md" ? "size-8" : "size-6",
        )}
      >
        <AgentBrandIcon id={`provider-badge-${agent}`} agent={agent} className={size === "md" ? "size-4" : "size-3.5"} />
      </span>
    );
  }
  const letter = (agent.trim()[0] ?? "A").toUpperCase();
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900 font-mono text-[11px] font-semibold text-zinc-300",
        size === "md" ? "size-8 text-xs" : "size-6",
      )}
    >
      {letter}
    </span>
  );
}

export const AgentSettingsPanel = memo(function AgentSettingsPanel({
  busy,
  value,
  error,
  onChange,
  onSubmit,
  onOpenAgentSecurity,
}: AgentSettingsPanelProps) {
  const runtime = useAgents((state) => state.runtime);
  const runtimeLoading = useAgents((state) => state.runtimeLoading);
  const catalog = useAgentCatalog((state) => state.catalog);
  const advertised = useAgentCatalog((state) => state.advertised);
  const clis = useAgentCatalog((state) => state.clis);
  const modelsLoading = useAgentCatalog((state) => state.modelsLoading);
  const modelsError = useAgentCatalog((state) => state.modelsError);
  const auth = useAgentCatalog((state) => state.auth);
  const authErrors = useAgentCatalog((state) => state.authErrors);
  const authChecking = useAgentCatalog((state) => state.authChecking);
  const probing = useAgentCatalog((state) => state.probing);
  const probeErrors = useAgentCatalog((state) => state.probeErrors);
  const ensureLoaded = useAgentCatalog((state) => state.ensureLoaded);
  const refreshAll = useAgentCatalog((state) => state.refreshAll);
  const probeProvider = useAgentCatalog((state) => state.probeProvider);
  const checkAuth = useAgentCatalog((state) => state.checkAuth);
  const online = useOnline();

  const [layout, setLayout] = useState<StudioLayout>("studio");
  const [selectedProvider, setSelectedProvider] = useState(value.defaultAgent);
  const [providerQuery, setProviderQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>("all");
  const [modelQuery, setModelQuery] = useState("");
  const [modelFilter, setModelFilter] = useState<ModelFilter>("all");
  const [modelSort, setModelSort] = useState<ModelSort>("default");
  const [customModel, setCustomModel] = useState("");
  const [customModal, setCustomModal] = useState<CustomAgentDraft | null>(null);
  const [customModalError, setCustomModalError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [dragAgent, setDragAgent] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const customNameRef = useRef<HTMLInputElement>(null);

  const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS;
  const customNames = useMemo(
    () => value.customAgents.map((agent) => agent.name.trim().toLowerCase()).filter(Boolean),
    [value.customAgents],
  );
  const customSet = useMemo(() => new Set(customNames), [customNames]);
  const agents = useMemo(() => [...new Set([...builtins, ...customNames])], [builtins, customNames]);
  const ordered = useMemo(() => orderAgents(agents, value.agentOrder), [agents, value.agentOrder]);
  const listed = useMemo(
    () => selectableAgents(agents, value.enabledAgents, value.agentOrder),
    [agents, value.enabledAgents, value.agentOrder],
  );

  useEffect(() => {
    ensureLoaded(listed, online);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  useEffect(() => {
    if (value.defaultAgent && !auth[value.defaultAgent] && !authErrors[value.defaultAgent] && !authChecking.includes(value.defaultAgent)) {
      checkAuth(value.defaultAgent);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.defaultAgent]);

  const agentOn = (name: string) => value.enabledAgents === null || value.enabledAgents.includes(name);
  const labelFor = (name: string) =>
    value.customAgents.find((custom) => custom.name.trim().toLowerCase() === name)?.label.trim() || builtinAgentLabel(name);

  const provider = ordered.includes(selectedProvider) ? selectedProvider : (ordered[0] ?? "");
  const defaultOptions = listed.includes(value.defaultAgent) ? listed : [value.defaultAgent, ...listed].filter(Boolean);

  const stats = useMemo(() => {
    const enabledCount = ordered.filter((name) => agentOn(name)).length;
    const installedCount = ordered.filter((name) => Boolean(clis[name]?.installed)).length;
    const updateCount = ordered.filter((name) => Boolean(clis[name]?.latest)).length;
    return { enabledCount, totalCount: ordered.length, installedCount, updateCount };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered, clis, value.enabledAgents]);

  const filteredProviders = useMemo(() => {
    const needle = providerQuery.trim().toLowerCase();
    return ordered.filter((agent) => {
      if (providerFilter === "enabled" && !agentOn(agent)) return false;
      if (providerFilter === "installed" && !clis[agent]?.installed) return false;
      if (providerFilter === "updates" && !clis[agent]?.latest) return false;
      if (providerFilter === "custom" && !customSet.has(agent)) return false;
      if (!needle) return true;
      return agent.toLowerCase().includes(needle) || labelFor(agent).toLowerCase().includes(needle);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered, providerQuery, providerFilter, clis, customSet, value.enabledAgents, value.customAgents]);

  const modelsForProvider = (agent: string) => {
    const defaultModelId = value.models[agent] ?? "";
    const accessible = advertised == null ? null : advertisedModelsFor(advertised, agent);
    const quotes = quotesForAdvertised(catalog[agent] ?? [], accessible);
    const rows: AgentModelQuote[] =
      defaultModelId && !quotes.some((model) => model.id === defaultModelId)
        ? [...quotes, { id: defaultModelId, name: defaultModelId, inputPerMillion: Number.NaN, outputPerMillion: Number.NaN }]
        : quotes;
    return { rows, quotes, accessible, defaultModelId };
  };

  const activeData = useMemo(() => modelsForProvider(provider), [provider, advertised, catalog, value.models]);
  const providerHidden = useMemo(() => new Set(value.hiddenModels[provider] ?? []), [value.hiddenModels, provider]);
  const providerThinking = value.thinking?.[provider] ?? "";
  const providerThinkingLabel = THINKING_LEVELS.find((level) => level.id === providerThinking)?.label;
  const shownCount = useMemo(
    () => activeData.rows.filter((model) => !providerHidden.has(model.id)).length,
    [activeData.rows, providerHidden],
  );

  const visibleModelRows = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    const filtered = activeData.rows.filter((model) => {
      const shown = !providerHidden.has(model.id);
      if (modelFilter === "visible" && !shown) return false;
      if (modelFilter === "hidden" && shown) return false;
      if (modelFilter === "budget") {
        if (!Number.isFinite(model.outputPerMillion) || priceTone(model.outputPerMillion) !== "emerald") return false;
      } else if (modelFilter === "standard") {
        if (!Number.isFinite(model.outputPerMillion) || priceTone(model.outputPerMillion) !== "sky") return false;
      } else if (modelFilter === "premium") {
        const tone = Number.isFinite(model.outputPerMillion) ? priceTone(model.outputPerMillion) : null;
        if (tone !== "amber" && tone !== "rose") return false;
      }
      if (!needle) return true;
      return model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle);
    });

    if (modelSort === "default") return filtered;
    const copy = [...filtered];
    if (modelSort === "name") {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    } else if (modelSort === "price-asc") {
      copy.sort((a, b) => {
        const pa = Number.isFinite(a.outputPerMillion) ? a.outputPerMillion : Number.POSITIVE_INFINITY;
        const pb = Number.isFinite(b.outputPerMillion) ? b.outputPerMillion : Number.POSITIVE_INFINITY;
        return pa - pb || a.name.localeCompare(b.name);
      });
    } else if (modelSort === "price-desc") {
      copy.sort((a, b) => {
        const pa = Number.isFinite(a.outputPerMillion) ? a.outputPerMillion : -1;
        const pb = Number.isFinite(b.outputPerMillion) ? b.outputPerMillion : -1;
        return pb - pa || a.name.localeCompare(b.name);
      });
    } else if (modelSort === "visible-first") {
      copy.sort((a, b) => {
        const va = providerHidden.has(a.id) ? 1 : 0;
        const vb = providerHidden.has(b.id) ? 1 : 0;
        return va - vb || a.name.localeCompare(b.name);
      });
    }
    return copy;
  }, [activeData.rows, modelQuery, modelFilter, modelSort, providerHidden]);

  const setAgentEnabled = (agent: string, on: boolean) => {
    const current = value.enabledAgents ?? agents;
    const enabledAgents = on ? [...new Set([...current, agent])] : current.filter((name) => name !== agent);
    const patch: Partial<AgentSettingsDraft> = { enabledAgents };
    if (!on && value.defaultAgent === agent) {
      const fallback = enabledAgents.find((name) => agents.includes(name));
      if (fallback) patch.defaultAgent = fallback;
    }
    onChange(patch);
  };

  const setModelShown = (agent: string, id: string, shown: boolean) => {
    const current = value.hiddenModels[agent] ?? [];
    const next = shown ? current.filter((item) => item !== id) : [...new Set([...current, id])];
    const hiddenModels = { ...value.hiddenModels };
    if (next.length > 0) hiddenModels[agent] = next;
    else delete hiddenModels[agent];
    onChange({ hiddenModels });
  };

  const setModelsShownBulk = (agent: string, ids: string[], shown: boolean) => {
    const hiddenModels = { ...value.hiddenModels };
    const kept = (value.hiddenModels[agent] ?? []).filter((item) => !ids.includes(item));
    const next = shown ? kept : [...kept, ...ids];
    if (next.length > 0) hiddenModels[agent] = next;
    else delete hiddenModels[agent];
    onChange({ hiddenModels });
  };

  const setAgentThinking = (agent: string, level: string) => {
    const thinking = { ...(value.thinking ?? {}) };
    if (isThinkingLevel(level)) thinking[agent] = level;
    else delete thinking[agent];
    onChange({ thinking });
  };

  const setModelThinking = (agent: string, id: string, level: string) => {
    const forAgent = { ...(value.modelThinking[agent] ?? {}) };
    if (isThinkingLevel(level)) forAgent[id] = level;
    else delete forAgent[id];
    const modelThinking = { ...value.modelThinking };
    if (Object.keys(forAgent).length > 0) modelThinking[agent] = forAgent;
    else delete modelThinking[agent];
    onChange({ modelThinking });
  };

  const addCustomModel = () => {
    const id = customModel.trim();
    if (!id || !provider) return;
    const hidden = value.hiddenModels[provider] ?? [];
    const patch: Partial<AgentSettingsDraft> = {
      models: { ...value.models, [provider]: id },
    };
    if (hidden.includes(id)) {
      const nextHidden = { ...value.hiddenModels };
      const kept = hidden.filter((item) => item !== id);
      if (kept.length > 0) nextHidden[provider] = kept;
      else delete nextHidden[provider];
      patch.hiddenModels = nextHidden;
    }
    onChange(patch);
    setCustomModel("");
  };

  const moveAgent = (name: string, index: number) => {
    const from = ordered.indexOf(name);
    if (from < 0) return;
    const to = from < index ? index - 1 : index;
    if (to === from || to < 0) return;
    const next = [...ordered];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    const rest = value.agentOrder.map((item) => item.trim().toLowerCase()).filter((item) => item && !next.includes(item));
    onChange({ agentOrder: [...next, ...rest] });
  };

  const moveAgentByOffset = (name: string, delta: -1 | 1) => {
    const from = ordered.indexOf(name);
    if (from < 0) return;
    const target = from + delta;
    if (target < 0 || target >= ordered.length) return;
    const next = [...ordered];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    const rest = value.agentOrder.map((item) => item.trim().toLowerCase()).filter((item) => item && !next.includes(item));
    onChange({ agentOrder: [...next, ...rest] });
  };

  const updateCustom = (key: string, patch: Partial<CustomAgentDraft>) => {
    const current = value.customAgents.find((agent) => agent.key === key);
    const customAgents = value.customAgents.map((agent) => (agent.key === key ? { ...agent, ...patch } : agent));
    const previous = current?.name.trim().toLowerCase() ?? "";
    const nextName = patch.name === undefined ? previous : patch.name.trim().toLowerCase();
    const agentOrder = patch.name === undefined ? value.agentOrder : renameAgentOrder(value.agentOrder, previous, nextName);
    if (!current || patch.name === undefined || previous === nextName || value.enabledAgents === null) {
      onChange(agentOrder === value.agentOrder ? { customAgents } : { customAgents, agentOrder });
      return;
    }
    const wasEnabled = previous === "" || value.enabledAgents.includes(previous);
    let enabledAgents = value.enabledAgents.filter((name) => name !== previous);
    if (wasEnabled && nextName) enabledAgents = [...enabledAgents, nextName];
    const next: Partial<AgentSettingsDraft> = { customAgents, enabledAgents, agentOrder };
    if (previous && previous === value.defaultAgent && nextName) next.defaultAgent = nextName;
    onChange(next);
  };

  const customByName = new Map(value.customAgents.filter((agent) => agent.name.trim()).map((agent) => [agent.name.trim().toLowerCase(), agent]));

  const openCustomModal = (agent?: CustomAgentDraft) => {
    setCustomModalError(null);
    if (agent) {
      const name = agent.name.trim().toLowerCase();
      if (name) setSelectedProvider(name);
      setCustomModal({ ...agent });
      return;
    }
    if (value.customAgents.length >= MAX_CUSTOM_AGENTS) return;
    setCustomModal({ key: `custom-${crypto.randomUUID()}`, name: "", label: "", command: "" });
  };

  const removeCustom = (agent: CustomAgentDraft) => {
    const name = agent.name.trim().toLowerCase();
    const customAgents = value.customAgents.filter((item) => item.key !== agent.key);
    const agentOrder = value.agentOrder.filter((item) => item !== name);
    if (value.enabledAgents === null) {
      onChange({ customAgents, agentOrder });
    } else {
      const enabledAgents = value.enabledAgents.filter((item) => item !== name);
      const patch: Partial<AgentSettingsDraft> = { customAgents, enabledAgents, agentOrder };
      if (name && value.defaultAgent === name) {
        const fallback = enabledAgents.find((item) => item !== name);
        if (fallback) patch.defaultAgent = fallback;
      }
      onChange(patch);
    }
    if (name && selectedProvider === name) {
      const fallback = ordered.find((item) => item !== name);
      if (fallback) setSelectedProvider(fallback);
    }
    setCustomModal(null);
    setCustomModalError(null);
  };

  const saveCustomModal = () => {
    if (!customModal) return;
    const name = customModal.name.trim().toLowerCase();
    const label = customModal.label.trim();
    const command = customModal.command;
    if (!NAME_PATTERN.test(name)) {
      setCustomModalError(`Custom agent names use lowercase letters, numbers, dots, dashes, or underscores. "${customModal.name}" does not.`);
      return;
    }
    if (builtins.includes(name)) {
      setCustomModalError(`"${name}" is already a built-in agent. Pick another name.`);
      return;
    }
    if (value.customAgents.some((agent) => agent.key !== customModal.key && agent.name.trim().toLowerCase() === name)) {
      setCustomModalError(`Two custom agents are named "${name}".`);
      return;
    }
    if (splitCommand(command).length === 0) {
      setCustomModalError(`Enter the command that starts "${name}".`);
      return;
    }
    const existing = value.customAgents.some((agent) => agent.key === customModal.key);
    const nextAgent = { key: customModal.key, name, label, command };
    if (!existing) {
      const patch: Partial<AgentSettingsDraft> = { customAgents: [...value.customAgents, nextAgent] };
      if (!value.agentOrder.includes(name)) patch.agentOrder = [...value.agentOrder, name];
      if (value.enabledAgents && !value.enabledAgents.includes(name)) patch.enabledAgents = [...new Set([...value.enabledAgents, name])];
      onChange(patch);
    } else {
      updateCustom(customModal.key, { name, label, command });
    }
    setSelectedProvider(name);
    setCustomModal(null);
    setCustomModalError(null);
  };

  useEffect(() => {
    if (!customModal) return;
    const frame = requestAnimationFrame(() => customNameRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [customModal?.key]);

  const editingCustom = customModal ? value.customAgents.some((agent) => agent.key === customModal.key) : false;

  const copyCommand = (cmd: string) => {
    void navigator.clipboard?.writeText(cmd).then(() => {
      setCopiedCmd(cmd);
      window.setTimeout(() => setCopiedCmd((current) => (current === cmd ? null : current)), 1600);
    });
  };

  const providerAuth = auth[provider];
  const providerAuthError = authErrors[provider];
  const providerAuthChecking = authChecking.includes(provider);
  const providerCli = clis[provider];
  const providerProbing = probing.includes(provider);
  const providerModelObj = activeData.rows.find((row) => row.id === activeData.defaultModelId);

  const filteredIds = useMemo(() => visibleModelRows.map((m) => m.id), [visibleModelRows]);
  const filteredShownCount = useMemo(
    () => visibleModelRows.filter((m) => !providerHidden.has(m.id)).length,
    [visibleModelRows, providerHidden],
  );

  return (
    <>
    <div id="settings-panel-agent-providers" role="tabpanel" aria-labelledby="settings-tab-agent-providers" className="mt-4 flex flex-col gap-4">
      {/* Top Workspace Bar */}
      <div
        id="agent-providers-topbar"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5" role="group" aria-label="Layout">
            <button
              id="agent-providers-layout-studio"
              type="button"
              aria-pressed={layout === "studio"}
              onClick={() => setLayout("studio")}
              className={cn(
                "flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors",
                layout === "studio" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
              )}
            >
              <ListFilter size={12} />
              Studio
            </button>
            <button
              id="agent-providers-layout-overview"
              type="button"
              aria-pressed={layout === "overview"}
              onClick={() => setLayout("overview")}
              className={cn(
                "flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors",
                layout === "overview" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
              )}
            >
              <LayoutGrid size={12} />
              Overview
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenAgentSecurity ? (
            <Button id="agent-providers-open-security" size="xs" variant="ghost" type="button" onClick={onOpenAgentSecurity}>
              <Shield size={12} />
              Permissions &amp; Security
            </Button>
          ) : null}
          <Button
            id="agent-providers-refresh"
            size="xs"
            type="button"
            disabled={modelsLoading || probing.length > 0}
            title="Reload catalog prices, CLI versions, and probe active providers for models"
            onClick={() => refreshAll(listed, online)}
          >
            {modelsLoading || probing.length > 0 ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            Refresh
          </Button>
        </div>
      </div>

      <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {/* Summary KPI Strip */}
          <section
            id="agent-providers-overview"
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4"
          >
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
              <span className="text-[11px] font-medium text-zinc-500 uppercase">Default Agent</span>
              <div className="mt-1">
                <select
                  id="agent-providers-default-select"
                  aria-label="Default agent"
                  value={value.defaultAgent}
                  disabled={busy}
                  onChange={(event) => onChange({ defaultAgent: event.target.value })}
                  className={cn(inputClass, "h-7 px-2 text-xs")}
                >
                  {defaultOptions.map((agent) => (
                    <option key={agent} value={agent}>
                      {labelFor(agent)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
              <span className="text-[11px] font-medium text-zinc-500 uppercase">Active Providers</span>
              <p className="mt-1.5 flex items-baseline gap-1.5 text-sm font-semibold text-zinc-100 tabular-nums">
                {stats.enabledCount}
                <span className="text-xs font-normal text-zinc-500">of {stats.totalCount} enabled in picker</span>
              </p>
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
              <span className="text-[11px] font-medium text-zinc-500 uppercase">Installed CLIs</span>
              <p className="mt-1.5 flex items-center gap-2 text-sm font-semibold text-zinc-100 tabular-nums">
                {stats.installedCount}
                <span className="text-xs font-normal text-zinc-500">detected</span>
                {stats.updateCount > 0 ? (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    {stats.updateCount} update{stats.updateCount === 1 ? "" : "s"}
                  </span>
                ) : null}
              </p>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
              <div className="min-w-0">
                <span className="text-[11px] font-medium text-zinc-500 uppercase">acpx Runtime</span>
                {runtime?.ready ? (
                  <p className="mt-1 flex items-center gap-1.5 truncate text-xs font-medium text-emerald-400" title={runtime.acpxPath ?? undefined}>
                    <CircleCheck size={13} className="shrink-0" />
                    <span className="truncate">{runtime.acpxVersion ? `v${runtime.acpxVersion}` : "Ready"}</span>
                  </p>
                ) : (
                  <p className="mt-1 flex items-center gap-1.5 truncate text-xs font-medium text-amber-300" title={runtime?.message ?? undefined}>
                    <AlertCircle size={13} className="shrink-0" />
                    <span className="truncate">{runtime ? "Not ready" : "Checking…"}</span>
                  </p>
                )}
              </div>
              <Button
                id="agent-providers-runtime-refresh"
                size="xs"
                variant="ghost"
                type="button"
                disabled={runtimeLoading}
                title="Re-check acpx installation"
                onClick={() => void useAgents.getState().refreshRuntime()}
              >
                {runtimeLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              </Button>
            </div>
          </section>

          {!online ? (
            <p className="rounded-md border border-amber-900/80 bg-amber-950/50 px-3 py-2 text-xs text-amber-200" role="status">
              Offline mode — installed CLIs are shown locally. Online model catalog pricing and remote version checks require internet access.
            </p>
          ) : null}

          {modelsError ? (
            <p className="rounded-md border border-amber-900/80 bg-amber-950/40 px-3 py-2 text-xs text-amber-200" role="status">
              {modelsError}
            </p>
          ) : null}

          {Object.keys(probeErrors).length > 0 ? (
            <ul className="flex flex-col gap-1 rounded-md border border-amber-900/70 bg-amber-950/30 px-3 py-2 text-xs text-amber-200" role="status">
              {Object.entries(probeErrors).map(([agent, message]) => (
                <li key={agent} className="truncate" title={message}>
                  <span className="font-medium">{labelFor(agent)}:</span> {message}
                </li>
              ))}
            </ul>
          ) : null}

          {/* Provider Search & Filter Bar (shared across Overview & Studio) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-48 flex-1 sm:max-w-xs">
              <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
              <input
                id="agent-providers-search"
                type="text"
                value={providerQuery}
                spellCheck={false}
                placeholder="Filter providers…"
                onChange={(event) => setProviderQuery(event.target.value)}
                className={cn(inputClass, "h-7 pr-7 pl-7 text-xs")}
              />
              {providerQuery ? (
                <button
                  type="button"
                  aria-label="Clear provider filter"
                  onClick={() => setProviderQuery("")}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "enabled", label: "Enabled" },
                  { id: "installed", label: "Installed" },
                  { id: "updates", label: "Updates" },
                  { id: "custom", label: "Custom" },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  id={`agent-providers-filter-${pill.id}`}
                  type="button"
                  onClick={() => setProviderFilter(pill.id)}
                  className={cn(
                    "rounded-md px-2 py-1 text-xs transition-colors",
                    providerFilter === pill.id
                      ? "bg-sky-500/15 font-medium text-sky-300 ring-1 ring-sky-500/40"
                      : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200",
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          {layout === "overview" ? (
            /* Overview Card Grid */
            <section id="agent-providers-grid" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {filteredProviders.length === 0 ? (
                <p className="col-span-full py-6 text-center text-xs text-zinc-500">No providers match the current filter.</p>
              ) : null}
              {filteredProviders.map((agent) => {
                const enabled = agentOn(agent);
                const isDefault = value.defaultAgent === agent;
                const cli = clis[agent];
                const agentAuth = auth[agent];
                const checking = authChecking.includes(agent);
                const data = modelsForProvider(agent);
                const hidden = new Set(value.hiddenModels[agent] ?? []);
                const visibleCount = data.rows.filter((m) => !hidden.has(m.id)).length;
                const defaultModel = data.rows.find((m) => m.id === data.defaultModelId);
                const thinking = value.thinking?.[agent] ?? "";
                const thinkingLabel = THINKING_LEVELS.find((l) => l.id === thinking)?.label ?? "Agent default";
                const customAgent = customByName.get(agent);

                return (
                  <div
                    key={agent}
                    id={`agent-providers-card-${agent}`}
                    className={cn(
                      "flex flex-col justify-between gap-3 rounded-lg border bg-zinc-950/60 p-3 transition-colors",
                      isDefault ? "border-sky-500/50" : "border-zinc-800 hover:border-zinc-700",
                      !enabled && "opacity-65",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ProviderBadge agent={agent} size="md" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-zinc-100">{labelFor(agent)}</span>
                            {isDefault ? (
                              <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                                <Star size={10} className="fill-sky-400 text-sky-400" />
                                Default
                              </span>
                            ) : null}
                          </div>
                          <p className="truncate font-mono text-[11px] text-zinc-500">
                            {cli ? (
                              <>
                                {cli.installed}
                                {cli.latest ? <span className="text-amber-300"> → {cli.latest}</span> : null}
                              </>
                            ) : (
                              "CLI not detected"
                            )}
                          </p>
                        </div>
                      </div>
                      <div id={`agent-providers-card-${agent}-actions`} className="flex shrink-0 items-center gap-1.5">
                        {customAgent ? (
                          <button
                            id={`agent-providers-custom-${customAgent.key}`}
                            type="button"
                            title={`Edit ${labelFor(agent)}`}
                            aria-label={`Edit ${labelFor(agent)}`}
                            disabled={busy}
                            onClick={() => openCustomModal(customAgent)}
                            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
                          >
                            <Pencil id={`agent-providers-custom-${customAgent.key}-icon`} size={12} />
                          </button>
                        ) : null}
                        <ToggleSwitch
                          id={`agent-providers-card-${agent}-toggle`}
                          checked={enabled}
                          disabled={busy}
                          label={`Enable ${labelFor(agent)}`}
                          onChange={(on) => setAgentEnabled(agent, on)}
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5 rounded-md border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Default model</span>
                        <span className="truncate font-medium text-zinc-200" title={defaultModel?.name ?? (data.defaultModelId || "Auto")}>
                          {defaultModel ? defaultModel.name : data.defaultModelId || "Let agent decide"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Thinking</span>
                        <span className="text-zinc-300">{thinkingLabel}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Models shown</span>
                        <span className="text-zinc-300 tabular-nums">
                          {visibleCount} / {data.rows.length}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">Auth</span>
                        {checking ? (
                          <span className="flex items-center gap-1 text-zinc-400">
                            <Loader2 size={11} className="animate-spin" /> Checking…
                          </span>
                        ) : agentAuth ? (
                          <span
                            className={cn(
                              "font-medium",
                              agentAuth.state === "signedIn"
                                ? "text-emerald-400"
                                : agentAuth.state === "unknown"
                                  ? "text-amber-300"
                                  : "text-red-400",
                            )}
                          >
                            {AUTH_LABELS[agentAuth.state]}
                          </span>
                        ) : (
                          <button type="button" onClick={() => checkAuth(agent)} className="text-sky-400 hover:text-sky-300">
                            Check auth
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      {!isDefault ? (
                        <button
                          type="button"
                          disabled={busy || !enabled}
                          onClick={() => onChange({ defaultAgent: agent })}
                          className="text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
                        >
                          Set as default
                        </button>
                      ) : (
                        <span />
                      )}
                      <Button
                        id={`agent-providers-card-${agent}-configure`}
                        size="xs"
                        variant="secondary"
                        type="button"
                        onClick={() => {
                          setSelectedProvider(agent);
                          setLayout("studio");
                        }}
                      >
                        Configure models
                        <ChevronRight size={12} />
                      </Button>
                    </div>
                  </div>
                  );
                })}
              <div id="agent-providers-custom" className="col-span-full">
                <button
                  id="agent-providers-custom-add"
                  type="button"
                  disabled={busy || value.customAgents.length >= MAX_CUSTOM_AGENTS}
                  onClick={() => openCustomModal()}
                  className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 px-2 text-xs text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Plus id="agent-providers-custom-add-icon" size={12} className="shrink-0 text-sky-400" />
                  Add Custom ACP
                </button>
              </div>
            </section>
          ) : (
            /* Studio Split View */
            <section id="agent-providers-models" className="grid grid-cols-1 gap-3 lg:grid-cols-[17.5rem_minmax(0,1fr)]">
              {/* Left Rail: Reorderable Providers */}
              <div
                id="agent-providers-list"
                aria-label="Providers"
                className="flex flex-col gap-1 self-start rounded-lg border border-zinc-800 bg-zinc-950/60 p-1.5"
                onDragOver={(event) => {
                  if (!dragHas(event.dataTransfer.types, AGENT_ORDER_MIME)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}
                onDrop={(event) => {
                  if (!dragHas(event.dataTransfer.types, AGENT_ORDER_MIME)) return;
                  const name = event.dataTransfer.getData(AGENT_ORDER_MIME);
                  const index = dropIndex ?? ordered.length;
                  setDropIndex(null);
                  setDragAgent(null);
                  if (!name) return;
                  event.preventDefault();
                  moveAgent(name, index);
                }}
              >
                {filteredProviders.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-zinc-500">No providers match.</p>
                ) : null}
                {filteredProviders.map((agent) => {
                  const fullIndex = ordered.indexOf(agent);
                  const selected = agent === provider;
                  const enabled = agentOn(agent);
                  const isDefault = value.defaultAgent === agent;
                  const cli = clis[agent];
                  const data = modelsForProvider(agent);
                  const hidden = new Set(value.hiddenModels[agent] ?? []);
                  const visibleCount = data.rows.filter((m) => !hidden.has(m.id)).length;
                  const customAgent = customByName.get(agent);

                  return (
                    <div
                      key={agent}
                      id={`agent-providers-row-${agent}`}
                      onDragOver={(event) => {
                        if (!dragHas(event.dataTransfer.types, AGENT_ORDER_MIME)) return;
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = "move";
                        const rect = event.currentTarget.getBoundingClientRect();
                        setDropIndex(event.clientY > rect.top + rect.height / 2 ? fullIndex + 1 : fullIndex);
                      }}
                      className={cn(
                        "group flex items-center gap-1.5 rounded-md px-1.5 py-1.5 transition-colors",
                        selected ? "bg-sky-500/12 ring-1 ring-sky-500/40" : "hover:bg-zinc-900",
                        !enabled && "opacity-55",
                        dragAgent === agent && "opacity-40",
                        dropIndex === fullIndex && "shadow-[inset_0_2px_0_0_#38bdf8]",
                        dropIndex === fullIndex + 1 && fullIndex === ordered.length - 1 && "shadow-[inset_0_-2px_0_0_#38bdf8]",
                      )}
                    >
                      <button
                        type="button"
                        draggable={!busy}
                        title="Drag to reorder"
                        aria-label={`Drag to reorder ${labelFor(agent)}`}
                        disabled={busy}
                        onDragStart={(event) => {
                          event.dataTransfer.setData(AGENT_ORDER_MIME, agent);
                          event.dataTransfer.effectAllowed = "move";
                          const row = document.getElementById(`agent-providers-row-${agent}`);
                          if (row) event.dataTransfer.setDragImage(row, 16, 12);
                          setDragAgent(agent);
                        }}
                        onDragEnd={() => {
                          setDragAgent(null);
                          setDropIndex(null);
                        }}
                        className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300 active:cursor-grabbing disabled:opacity-40"
                      >
                        <GripVertical size={12} />
                      </button>

                      <button
                        id={`agent-providers-row-${agent}-select`}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedProvider(agent)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
                      >
                        <ProviderBadge agent={agent} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1">
                            <span className={cn("truncate text-xs font-medium", selected ? "text-zinc-100" : "text-zinc-300")}>
                              {labelFor(agent)}
                            </span>
                            {isDefault ? <Star size={10} className="shrink-0 fill-sky-400 text-sky-400" aria-label="Default agent" /> : null}
                          </span>
                          <span className="block truncate font-mono text-[10px] text-zinc-500">
                            {cli ? (
                              <>
                                {cli.installed}
                                {cli.latest ? <span className="text-amber-300"> → {cli.latest}</span> : null}
                              </>
                            ) : (
                              `${visibleCount}/${data.rows.length} models`
                            )}
                          </span>
                        </span>
                      </button>

                      {probing.includes(agent) ? (
                        <Loader2 size={12} className="shrink-0 animate-spin text-sky-400" aria-label={`Probing ${agent}`} />
                      ) : null}

                      <div className="hidden items-center gap-0.5 group-focus-within:flex group-hover:flex">
                        <button
                          type="button"
                          disabled={busy || fullIndex <= 0}
                          title="Move up"
                          aria-label={`Move ${labelFor(agent)} up`}
                          onClick={() => moveAgentByOffset(agent, -1)}
                          className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          disabled={busy || fullIndex >= ordered.length - 1}
                          title="Move down"
                          aria-label={`Move ${labelFor(agent)} down`}
                          onClick={() => moveAgentByOffset(agent, 1)}
                          className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                        >
                          <ArrowDown size={11} />
                        </button>
                      </div>

                      {customAgent ? (
                        <button
                          id={`agent-providers-custom-${customAgent.key}`}
                          type="button"
                          title={`Edit ${labelFor(agent)}`}
                          aria-label={`Edit ${labelFor(agent)}`}
                          disabled={busy}
                          onClick={() => openCustomModal(customAgent)}
                          className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
                        >
                          <Pencil id={`agent-providers-custom-${customAgent.key}-icon`} size={12} />
                        </button>
                      ) : null}

                      <ToggleSwitch
                        id={`agent-providers-row-${agent}-toggle`}
                        checked={enabled}
                        disabled={busy}
                        label={`Enable ${labelFor(agent)}`}
                        onChange={(on) => setAgentEnabled(agent, on)}
                      />
                    </div>
                  );
                })}
                <div id="agent-providers-custom" className="mt-1 border-t border-zinc-800 pt-1">
                  <button
                    id="agent-providers-custom-add"
                    type="button"
                    disabled={busy || value.customAgents.length >= MAX_CUSTOM_AGENTS}
                    onClick={() => openCustomModal()}
                    className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs text-zinc-300 hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus id="agent-providers-custom-add-icon" size={12} className="shrink-0 text-sky-400" />
                    Add Custom ACP
                  </button>
                </div>
              </div>

              {/* Right Detail Pane */}
              <div id="agent-providers-detail" className="flex min-w-0 flex-col gap-3">
                {provider ? (
                  <>
                    {/* Provider Detail Header Card */}
                    <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3.5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <ProviderBadge agent={provider} size="md" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="truncate text-base font-medium text-zinc-100">{labelFor(provider)}</h3>
                              {value.defaultAgent === provider ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                                  <Star size={11} className="fill-sky-400 text-sky-400" />
                                  Default agent
                                </span>
                              ) : null}
                              {providerCli ? (
                                <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
                                  {providerCli.installed}
                                  {providerCli.latest ? <span className="text-amber-300"> → {providerCli.latest}</span> : null}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 text-xs text-zinc-500">
                              {shownCount} of {activeData.rows.length} models visible in the composer picker
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {value.defaultAgent !== provider ? (
                            <Button
                              id={`agent-providers-set-default-${provider}`}
                              size="xs"
                              variant="outline"
                              type="button"
                              disabled={busy || !agentOn(provider)}
                              onClick={() => onChange({ defaultAgent: provider })}
                            >
                              <Star size={12} />
                              Set as Default
                            </Button>
                          ) : null}
                          <Button
                            id={`agent-providers-probe-${provider}`}
                            size="xs"
                            variant="secondary"
                            type="button"
                            disabled={busy || providerProbing}
                            onClick={() => probeProvider(provider, true)}
                          >
                            {providerProbing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                            Probe Models
                          </Button>
                          <Button
                            id={`agent-providers-check-auth-${provider}`}
                            size="xs"
                            variant="secondary"
                            type="button"
                            disabled={providerAuthChecking}
                            onClick={() => checkAuth(provider)}
                          >
                            {providerAuthChecking ? <Loader2 size={12} className="animate-spin" /> : <CircleCheck size={12} />}
                            Check Sign-In
                          </Button>
                        </div>
                      </div>

                      {/* Auth Status Banner */}
                      {providerAuthChecking || providerAuth || providerAuthError ? (
                        <div
                          id="agent-providers-auth-banner"
                          role="status"
                          aria-live="polite"
                          className={cn(
                            "mt-3 flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs",
                            providerAuthChecking
                              ? "border-zinc-800 bg-zinc-900/50 text-zinc-300"
                              : providerAuthError
                                ? "border-red-900/70 bg-red-950/30 text-red-300"
                                : providerAuth?.state === "signedIn"
                                  ? "border-emerald-900/60 bg-emerald-950/25 text-emerald-300"
                                  : providerAuth?.state === "unknown"
                                    ? "border-amber-900/60 bg-amber-950/25 text-amber-200"
                                    : "border-red-900/70 bg-red-950/30 text-red-300",
                          )}
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            {providerAuthChecking ? (
                              <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin" />
                            ) : providerAuthError || providerAuth?.state === "signedOut" || providerAuth?.state === "missing" ? (
                              <CircleX size={14} className="mt-0.5 shrink-0" />
                            ) : providerAuth?.state === "signedIn" ? (
                              <CircleCheck size={14} className="mt-0.5 shrink-0" />
                            ) : (
                              <AlertCircle size={14} className="mt-0.5 shrink-0" />
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="font-medium">
                                {providerAuthChecking
                                  ? `Checking ${labelFor(provider)} sign-in status…`
                                  : providerAuthError
                                    ? "Sign-in check failed"
                                    : providerAuth
                                      ? AUTH_LABELS[providerAuth.state]
                                      : ""}
                                {!providerAuthChecking && providerAuth?.installed ? (
                                  <span className="ml-1.5 font-mono font-normal opacity-75">{providerAuth.installed}</span>
                                ) : null}
                              </p>
                              {!providerAuthChecking && (providerAuthError || providerAuth?.detail) ? (
                                <p className="mt-0.5 break-words text-zinc-300/90">{providerAuthError ?? providerAuth?.detail}</p>
                              ) : null}
                            </div>
                          </div>

                          {!providerAuthChecking && !providerAuthError && providerAuth?.loginCommand && (providerAuth.state === "signedOut" || providerAuth.state === "unknown") ? (
                            <Button
                              id="agent-providers-copy-login"
                              size="xs"
                              variant="outline"
                              type="button"
                              onClick={() => copyCommand(providerAuth.loginCommand!)}
                            >
                              {copiedCmd === providerAuth.loginCommand ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                              <code className="font-mono">{providerAuth.loginCommand}</code>
                            </Button>
                          ) : null}
                        </div>
                      ) : null}

                      {/* Provider Defaults Bar */}
                      <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-zinc-800/80 pt-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] font-medium text-zinc-400">Default model</span>
                          <div className="flex h-7 items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs">
                            <span className="min-w-0 flex-1 truncate text-zinc-200">
                              {providerModelObj ? providerModelObj.name : activeData.defaultModelId || "Let the agent decide (Auto)"}
                            </span>
                            {activeData.defaultModelId ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onChange({ models: { ...value.models, [provider]: "" } })}
                                className="shrink-0 text-[11px] text-sky-400 hover:text-sky-300 disabled:opacity-40"
                              >
                                Reset
                              </button>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex flex-col gap-1">
                          <label htmlFor={`agent-providers-thinking-${provider}`} className="text-[11px] font-medium text-zinc-400">
                            Default thinking level
                          </label>
                          <ThinkingSelect
                            id={`agent-providers-thinking-${provider}`}
                            label={`${labelFor(provider)} default thinking`}
                            value={providerThinking}
                            disabled={busy}
                            defaultLabel="Agent default"
                            onChange={(level) => setAgentThinking(provider, level)}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Models Manager Card */}
                    <div className="flex flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
                      {/* Models Toolbar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2.5">
                        <div className="relative min-w-44 flex-1">
                          <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
                          <input
                            id="agent-providers-model-search"
                            type="text"
                            value={modelQuery}
                            spellCheck={false}
                            placeholder="Search models by name or ID…"
                            onChange={(event) => setModelQuery(event.target.value)}
                            className={cn(inputClass, "h-7 pr-7 pl-7 text-xs")}
                          />
                          {modelQuery ? (
                            <button
                              type="button"
                              aria-label="Clear model search"
                              onClick={() => setModelQuery("")}
                              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                            >
                              <X size={12} />
                            </button>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            id="agent-providers-model-sort"
                            aria-label="Sort models"
                            value={modelSort}
                            onChange={(event) => setModelSort(event.target.value as ModelSort)}
                            className={cn(inputClass, "h-7 w-auto px-2 text-xs")}
                          >
                            <option value="default">Default order</option>
                            <option value="name">Name (A–Z)</option>
                            <option value="price-asc">Price (Low → High)</option>
                            <option value="price-desc">Price (High → Low)</option>
                            <option value="visible-first">Visible first</option>
                          </select>

                          {visibleModelRows.length > 0 ? (
                            <Button
                              id="agent-providers-models-toggle-bulk"
                              size="xs"
                              variant="ghost"
                              type="button"
                              disabled={busy}
                              onClick={() => setModelsShownBulk(provider, filteredIds, filteredShownCount < visibleModelRows.length)}
                            >
                              {filteredShownCount < visibleModelRows.length
                                ? `Show ${visibleModelRows.length === activeData.rows.length ? "all" : visibleModelRows.length}`
                                : `Hide ${visibleModelRows.length === activeData.rows.length ? "all" : visibleModelRows.length}`}
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {/* Model Filter Pills */}
                      <div className="flex flex-wrap items-center gap-1 border-b border-zinc-800/70 bg-zinc-900/40 px-3 py-1.5">
                        {(
                          [
                            { id: "all", label: "All" },
                            { id: "visible", label: "Visible" },
                            { id: "hidden", label: "Hidden" },
                            { id: "budget", label: "Budget ($)" },
                            { id: "standard", label: "Standard ($$)" },
                            { id: "premium", label: "Premium ($$$)" },
                          ] as const
                        ).map((pill) => (
                          <button
                            key={pill.id}
                            id={`agent-providers-model-filter-${pill.id}`}
                            type="button"
                            onClick={() => setModelFilter(pill.id)}
                            className={cn(
                              "rounded px-2 py-0.5 text-[11px] transition-colors",
                              modelFilter === pill.id
                                ? "bg-sky-500/15 font-medium text-sky-300"
                                : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200",
                            )}
                          >
                            {pill.label}
                          </button>
                        ))}
                      </div>

                      {/* Models Table */}
                      <ul id="agent-providers-models-list" className="max-h-[28rem] divide-y divide-zinc-900 overflow-y-auto">
                        {!modelQuery.trim() && modelFilter === "all" ? (
                          <li
                            className={cn(
                              "flex items-center justify-between gap-3 px-3 py-2",
                              activeData.defaultModelId === "" && "bg-sky-500/10",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <span className="w-8 shrink-0" />
                              <button
                                id="agent-providers-model-auto-default"
                                type="button"
                                disabled={busy}
                                onClick={() => onChange({ models: { ...value.models, [provider]: "" } })}
                                className={cn(
                                  "flex size-6 shrink-0 items-center justify-center rounded-md transition-colors",
                                  activeData.defaultModelId === ""
                                    ? "bg-sky-500/20 text-sky-300"
                                    : "text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300",
                                )}
                                title="Let the agent pick its own default model"
                                aria-label="Let the agent decide default model"
                              >
                                <Star size={13} className={activeData.defaultModelId === "" ? "fill-sky-400 text-sky-400" : ""} />
                              </button>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-zinc-200">Let the agent decide (Auto)</p>
                                <p className="truncate text-[11px] text-zinc-500">Uses the provider's recommended model when starting a new chat.</p>
                              </div>
                            </div>
                          </li>
                        ) : null}

                        {visibleModelRows.map((model) => {
                          const rowId = domId("agent-providers-model", `${provider}:${model.id}`);
                          const shown = !providerHidden.has(model.id);
                          const isDefault = activeData.defaultModelId === model.id;
                          const offered = activeData.quotes.some((item) => item.id === model.id);
                          const missing = !offered && activeData.accessible != null;

                          return (
                            <li
                              id={rowId}
                              key={model.id}
                              className={cn(
                                "flex flex-wrap items-center justify-between gap-2 px-3 py-2 transition-colors sm:flex-nowrap",
                                isDefault && "bg-sky-500/10",
                                !shown && "opacity-55",
                              )}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                <ToggleSwitch
                                  id={`${rowId}-show`}
                                  checked={shown}
                                  disabled={busy}
                                  label={`Show ${model.name} in composer`}
                                  title={shown ? "Visible in composer" : "Hidden from composer"}
                                  onChange={(next) => setModelShown(provider, model.id, next)}
                                />

                                <button
                                  id={`${rowId}-default`}
                                  type="button"
                                  disabled={busy}
                                  title={isDefault ? "Default model" : `Set ${model.name} as default`}
                                  aria-label={`Set ${model.name} as default`}
                                  onClick={() => onChange({ models: { ...value.models, [provider]: model.id } })}
                                  className={cn(
                                    "flex size-6 shrink-0 items-center justify-center rounded-md transition-colors",
                                    isDefault ? "bg-sky-500/20 text-sky-300" : "text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300",
                                  )}
                                >
                                  <Star size={13} className={isDefault ? "fill-sky-400 text-sky-400" : ""} />
                                </button>

                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate text-sm text-zinc-100">{model.name}</span>
                                    {isDefault ? (
                                      <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                                        Default
                                      </span>
                                    ) : null}
                                    {missing ? (
                                      <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                        Not available
                                      </span>
                                    ) : !offered ? (
                                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                                        Custom
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="truncate font-mono text-[11px] text-zinc-500">{model.id}</p>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-2.5 pl-10 sm:pl-0">
                                <ModelPrice id={rowId} model={model} />
                                <div className="w-32">
                                  <ThinkingSelect
                                    id={`${rowId}-thinking`}
                                    label={`${model.name} thinking`}
                                    value={value.modelThinking[provider]?.[model.id] ?? ""}
                                    disabled={busy}
                                    defaultLabel={providerThinkingLabel ? `Inherit (${providerThinkingLabel})` : "Default"}
                                    onChange={(level) => setModelThinking(provider, model.id, level)}
                                  />
                                </div>
                              </div>
                            </li>
                          );
                        })}
                      </ul>

                      {visibleModelRows.length === 0 ? (
                        <p className="px-3 py-5 text-center text-xs text-zinc-500">
                          {modelsLoading || providerProbing
                            ? "Loading models…"
                            : activeData.rows.length === 0
                              ? "No models reported yet. Click Probe Models above or enter a custom model ID below."
                              : "No models match your filter."}
                        </p>
                      ) : null}

                      {/* Custom Model ID Footer */}
                      <div className="flex items-center gap-2 border-t border-zinc-800 bg-zinc-900/30 px-3 py-2">
                        <input
                          id="agent-providers-custom-model-input"
                          value={customModel}
                          disabled={busy}
                          spellCheck={false}
                          aria-label="Custom model id"
                          placeholder="Enter any custom model ID (e.g. claude-sonnet-4-5)…"
                          onChange={(event) => setCustomModel(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter") return;
                            event.preventDefault();
                            addCustomModel();
                          }}
                          className={cn(inputClass, "h-7 flex-1 font-mono text-xs")}
                        />
                        <Button
                          id="agent-providers-custom-model-add"
                          size="xs"
                          type="button"
                          disabled={busy || !customModel.trim()}
                          onClick={addCustomModel}
                        >
                          <Plus size={12} />
                          Add &amp; set default
                        </Button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-6 text-center text-xs text-zinc-500">
                    Select a provider from the list to configure its models.
                  </div>
                )}
              </div>
            </section>
          )}

          {error ? (
            <p id="agent-providers-error" className="text-sm text-red-400" role="alert">
              {error}
            </p>
          ) : null}
        </form>
    </div>
    <Dialog
      id="agent-providers-custom-modal"
      title={editingCustom ? "Edit Custom ACP" : "Add Custom ACP"}
      open={customModal !== null}
      onClose={() => {
        setCustomModal(null);
        setCustomModalError(null);
      }}
      panelClassName="max-w-lg"
    >
      {customModal ? (
        <form
          id="agent-providers-custom-modal-form"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            saveCustomModal();
          }}
        >
          <p id="agent-providers-custom-hint" className="text-xs leading-5 text-zinc-500">
            Any program that speaks the Agent Client Protocol over stdio. Saving writes it to ~/.acpx/config.json as agents.&lt;name&gt;.argv, keeping your other acpx settings.
          </p>
          <label id="agent-providers-custom-modal-name-field" className="flex flex-col gap-1">
            <span id="agent-providers-custom-modal-name-label" className="mb-1 block text-xs text-zinc-400">Name</span>
            <input
              id="agent-providers-custom-modal-name"
              ref={customNameRef}
              aria-label="Name"
              value={customModal.name}
              disabled={busy}
              spellCheck={false}
              placeholder="name, e.g. my-agent"
              onChange={(event) => {
                setCustomModalError(null);
                setCustomModal({ ...customModal, name: event.target.value });
              }}
              className={inputClass}
            />
          </label>
          <label id="agent-providers-custom-modal-label-field" className="flex flex-col gap-1">
            <span id="agent-providers-custom-modal-label-label" className="mb-1 block text-xs text-zinc-400">Label</span>
            <input
              id="agent-providers-custom-modal-label"
              aria-label="Label"
              value={customModal.label}
              disabled={busy}
              placeholder="Label shown in the picker"
              onChange={(event) => setCustomModal({ ...customModal, label: event.target.value })}
              className={inputClass}
            />
          </label>
          <label id="agent-providers-custom-modal-command-field" className="flex flex-col gap-1">
            <span id="agent-providers-custom-modal-command-label" className="mb-1 block text-xs text-zinc-400">Command</span>
            <input
              id="agent-providers-custom-modal-command"
              aria-label="Command"
              value={customModal.command}
              disabled={busy}
              spellCheck={false}
              placeholder="Command line, e.g. node C:\agents\my-agent.js --acp"
              onChange={(event) => {
                setCustomModalError(null);
                setCustomModal({ ...customModal, command: event.target.value });
              }}
              className={cn(inputClass, "font-mono text-xs")}
            />
          </label>
          {customModalError ? (
            <p id="agent-providers-custom-modal-error" className="text-xs text-red-400" role="alert">
              {customModalError}
            </p>
          ) : null}
          <div id="agent-providers-custom-modal-actions" className="flex items-center justify-between gap-2 pt-1">
            {editingCustom ? (
              <Button
                id="agent-providers-custom-modal-remove"
                size="xs"
                variant="ghost"
                type="button"
                disabled={busy}
                onClick={() => removeCustom(customModal)}
              >
                <Trash2 id="agent-providers-custom-modal-remove-icon" size={12} />
                Remove
              </Button>
            ) : (
              <span id="agent-providers-custom-modal-remove-spacer" />
            )}
            <div id="agent-providers-custom-modal-save-row" className="flex items-center gap-2">
              <Button
                id="agent-providers-custom-modal-cancel"
                size="xs"
                variant="ghost"
                type="button"
                onClick={() => {
                  setCustomModal(null);
                  setCustomModalError(null);
                }}
              >
                Cancel
              </Button>
              <Button id="agent-providers-custom-modal-save" size="xs" variant="primary" type="submit" disabled={busy}>
                Save
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </Dialog>
    </>
  );
});

