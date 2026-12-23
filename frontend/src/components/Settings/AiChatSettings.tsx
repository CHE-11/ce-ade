import { SettingsSwitch } from "./SettingsSwitch";
import { ChevronRight, ListTree, Loader2, RefreshCw, Search, Star, X } from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useState } from "react";
import { gatewayMetadata, sortModels, type ModelSort } from "@/lib/agent-models";
import { gatewayModelDates, listAgentModels } from "@/lib/git-client";
import { ModelDateLabel } from "./ModelDateLabel";
import { ModelSortSelect } from "./ModelSortSelect";
import type { AgentModelQuote, ModelDates, AiChatModel, AiChatProvider, AiChatSettings as AiChatSettingsData, AiChatStatus } from "../../../../types/git";
import { aiChatModelDomId, hiddenAiChatModels } from "@/lib/ai-chat-models";
import { groupModelsByProvider } from "@/lib/model-groups";
import { listGatewayModels, testGatewayKey, gatewayErrorText } from "@/lib/ai-chat-gateway";
import { aiChatStatus, clearAiChatKey, saveAiChatKey } from "@/lib/chat-client";
import { cn } from "@/lib/cn";
import { Button } from "../Button";
import { ModelGroupToggle } from "./ModelGroupToggle";
import { ModelPrice } from "./ModelCombobox";
import { ChangedMark, useChangedClass } from "./setting-changed";

const PROVIDERS: { id: AiChatProvider; label: string; hint: string }[] = [
  { id: "vercel", label: "Vercel AI Gateway", hint: "Default. Uses a Vercel AI Gateway key." },
  { id: "openrouter", label: "OpenRouter", hint: "Uses an OpenRouter API key." },
  { id: "cloudflare", label: "Cloudflare AI Gateway", hint: "Needs a Cloudflare account id and API token." },
  { id: "requesty", label: "Requesty", hint: "Uses a Requesty API key." },
  { id: "litellm", label: "LiteLLM", hint: "A LiteLLM proxy. The base URL can point at this computer." },
];

type Props = {
  modelsOnly?: boolean;
  busy: boolean;
  value: AiChatSettingsData;
  error: string | null;
  onChange: (next: AiChatSettingsData) => void;
};

type KeyAction = "saving" | "testing" | "removing";
type KeyFeedback = { kind: "ok" | "error"; message: string };
type ModelFilter = "all" | "visible" | "hidden";

export const AiChatSettings = memo(function AiChatSettings({ busy, value, error, onChange, modelsOnly }: Props) {
  const [status, setStatus] = useState<AiChatStatus | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [keyError, setKeyError] = useState<string | null>(null);
  const [actions, setActions] = useState<Partial<Record<AiChatProvider, KeyAction>>>({});
  const [feedback, setFeedback] = useState<Partial<Record<AiChatProvider, KeyFeedback>>>({});
  const [models, setModels] = useState<AiChatModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [modelFilter, setModelFilter] = useState<ModelFilter>("all");
  const [modelSort, setModelSort] = useState<ModelSort>("default");
  const [catalog, setCatalog] = useState<Record<string, AgentModelQuote[]>>({});
  const [dates, setDates] = useState<Record<string, ModelDates> | null>(null);
  const [datesError, setDatesError] = useState(false);
  const [groupByProvider, setGroupByProvider] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [modelsNonce, setModelsNonce] = useState(0);
  const cloudflareChanged = useChangedClass("ai-chat-settings-cloudflare-account");
  const requestyChanged = useChangedClass("ai-chat-settings-requesty-region");
  const litellmChanged = useChangedClass("ai-chat-settings-litellm-url");
  const modelsChanged = useChangedClass("ai-chat-settings-models");

  const setProviderAction = (provider: AiChatProvider, next?: KeyAction) => {
    setActions((current) => {
      const copy = { ...current };
      if (next) copy[provider] = next;
      else delete copy[provider];
      return copy;
    });
  };

  const setProviderFeedback = (provider: AiChatProvider, next?: KeyFeedback) => {
    setFeedback((current) => {
      const copy = { ...current };
      if (next) copy[provider] = next;
      else delete copy[provider];
      return copy;
    });
  };

  const refresh = () => {
    void aiChatStatus()
      .then(setStatus)
      .catch((caught) => setKeyError(caught instanceof Error ? caught.message : String(caught)));
  };

  useEffect(() => {
    refresh();
  }, []);

  const configured = (provider: AiChatProvider) => status?.keys.find((item) => item.provider === provider)?.configured === true;
  const providerConfigured = configured("vercel");
  const hidden = useMemo(() => new Set(hiddenAiChatModels(value, "vercel")), [value]);
  const selectedModel = value.models.vercel ?? "";
  const providerLabel = "Vercel AI Gateway";

  useEffect(() => {
    if (!providerConfigured) {
      setModels([]);
      setModelsError(null);
      setModelsLoading(false);
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      setModelsLoading(true);
      setModelsError(null);
      void listGatewayModels()
        .then((next) => {
          if (cancelled) return;
          setModels(next);
        })
        .catch((caught) => {
          if (cancelled) return;
          setModels([]);
          setModelsError(gatewayErrorText(caught));
        })
        .finally(() => {
          if (!cancelled) setModelsLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [providerConfigured, modelsNonce]);

  const listedModels = useMemo(() => {
    const rows = [...models];
    if (selectedModel && !rows.some((item) => item.id === selectedModel)) {
      rows.push({ id: selectedModel, name: selectedModel });
    }
    for (const id of hidden) {
      if (!rows.some((item) => item.id === id)) rows.push({ id, name: id });
    }
    return rows;
  }, [models, selectedModel, hidden]);

  const needsDates = providerConfigured && listedModels.length > 0;
  const dateIds = useMemo(() => listedModels.map((model) => model.id), [listedModels]);
  useEffect(() => {
    if (!needsDates) return;
    let cancelled = false;
    setDatesError(false);
    void gatewayModelDates(dateIds)
      .then(async (result) => {
        if (cancelled) return;
        setDates(result);
        const groups = await listAgentModels();
        if (!cancelled) setCatalog(Object.fromEntries(groups.map(group => [group.agent, group.models])));
      })
      .catch(() => {
        if (cancelled) return;
        setDates(null);
        setDatesError(true);
      });
    return () => { cancelled = true; };
  }, [needsDates, dateIds, modelsNonce]);

  const enrichedModels = useMemo(
    () => listedModels.map(model => gatewayMetadata(model, catalog, dates?.[model.id])),
    [listedModels, catalog, dates],
  );

  const visibleRows = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    const filtered = enrichedModels.filter((model) => {
      const shown = !hidden.has(model.id);
      if (modelFilter === "visible" && !shown) return false;
      if (modelFilter === "hidden" && shown) return false;
      if (!needle) return true;
      return model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle);
    });
    return sortModels(filtered, modelSort);
  }, [enrichedModels, modelQuery, modelFilter, hidden, modelSort]);

  const shownCount = listedModels.filter((model) => !hidden.has(model.id)).length;
  const shownModels = listedModels.filter((model) => !hidden.has(model.id));

  const applyChange = (next: AiChatSettingsData) => {
    onChange(next);
  };

  const setHiddenForProvider = (ids: string[]) => {
    const hiddenModels = { ...(value.hiddenModels ?? {}) };
    if (ids.length > 0) hiddenModels.vercel = ids;
    else delete hiddenModels.vercel;
    const nextHidden = new Set(ids);
    const remaining = listedModels.filter((model) => !nextHidden.has(model.id));
    const modelsMap = { ...value.models };
    const current = modelsMap.vercel ?? "";
    if (current && nextHidden.has(current)) {
      if (remaining[0]) modelsMap.vercel = remaining[0].id;
      else delete modelsMap.vercel;
    }
    applyChange({ ...value, hiddenModels, models: modelsMap });
  };

  const setModelShown = (id: string, shown: boolean) => {
    const current = hiddenAiChatModels(value, "vercel");
    const next = shown ? current.filter((item) => item !== id) : [...new Set([...current, id])];
    setHiddenForProvider(next);
  };

  const setModelsShownBulk = (ids: string[], shown: boolean) => {
    const kept = hiddenAiChatModels(value, "vercel").filter((item) => !ids.includes(item));
    setHiddenForProvider(shown ? kept : [...kept, ...ids]);
  };

  const enableAllModels = () => setHiddenForProvider([]);

  const disableAllModels = () => setHiddenForProvider(listedModels.map((model) => model.id));

  const saveKey = (provider: AiChatProvider) => {
    if (provider !== "vercel") return;
    const key = (drafts[provider] ?? "").trim();
    if (!key) return;
    setProviderAction(provider, "saving");
    setProviderFeedback(provider, undefined);
    setKeyError(null);
    void saveAiChatKey(provider, key)
      .then(() => {
        setDrafts((current) => ({ ...current, [provider]: "" }));
        setProviderFeedback(provider, { kind: "ok", message: "Key saved." });
        refresh();
        setModelsNonce((current) => current + 1);
      })
      .catch((caught) => {
        setProviderFeedback(provider, {
          kind: "error",
          message: caught instanceof Error ? caught.message : String(caught),
        });
      })
      .finally(() => setProviderAction(provider, undefined));
  };

  const testKey = (provider: AiChatProvider) => {
    if (provider !== "vercel") return;
    const key = (drafts[provider] ?? "").trim();
    if (!key && !configured(provider)) return;
    setProviderAction(provider, "testing");
    setProviderFeedback(provider, undefined);
    setKeyError(null);
    void testGatewayKey(key)
      .then((message) => {
        setProviderFeedback(provider, { kind: "ok", message });
      })
      .catch((caught) => {
        setProviderFeedback(provider, {
          kind: "error",
          message: gatewayErrorText(caught),
        });
      })
      .finally(() => setProviderAction(provider, undefined));
  };

  const removeKey = (provider: AiChatProvider) => {
    if (provider !== "vercel") return;
    setProviderAction(provider, "removing");
    setProviderFeedback(provider, undefined);
    setKeyError(null);
    void clearAiChatKey(provider)
      .then(() => {
        refresh();
        setModelsNonce((current) => current + 1);
      })
      .catch((caught) => {
        setProviderFeedback(provider, {
          kind: "error",
          message: caught instanceof Error ? caught.message : String(caught),
        });
      })
      .finally(() => setProviderAction(provider, undefined));
  };

  return (
    <form id="settings-panel-ai-chat" role="tabpanel" aria-labelledby={modelsOnly ? "chat-tools-title" : "settings-tab-ai-chat"} className="mt-4 flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
      {(!modelsOnly || !providerConfigured) && <>
      <p id="ai-chat-settings-intro" className="text-sm leading-5 text-zinc-400">
        AI Chat uses the Vercel AI Gateway through the AI SDK. It does not use acpx, and it cannot change files. Keys stay in the system credential manager.
      </p>

      <section id="ai-chat-settings-provider" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="ai-chat-settings-provider-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          <ChangedMark id="ai-chat-settings-provider" />
          Provider
        </h3>
        <div id="ai-chat-settings-provider-list" className="mt-3 flex flex-col gap-2" role="radiogroup" aria-labelledby="ai-chat-settings-provider-heading">
          {PROVIDERS.map((provider) => {
            const soon = provider.id !== "vercel";
            const selected = !soon;
            const isConfigured = configured(provider.id);
            const draft = drafts[provider.id] ?? "";
            const actionState = actions[provider.id];
            const itemFeedback = feedback[provider.id];
            const rowBusy = busy || actionState !== undefined || soon;
            return (
              <div
                id={`ai-chat-settings-provider-${provider.id}`}
                key={provider.id}
                aria-disabled={soon || undefined}
                className={cn(
                  "rounded-md border px-3 py-2.5",
                  selected ? "border-sky-500 bg-zinc-800" : "border-zinc-700 bg-zinc-950",
                  soon && "opacity-70",
                  busy && "opacity-50",
                )}
              >
                <div id={`ai-chat-settings-provider-${provider.id}-main`} className="flex flex-wrap items-center justify-between gap-3">
                  <label
                    id={`ai-chat-settings-provider-${provider.id}-select`}
                    className={cn("flex min-w-48 flex-1 items-start gap-2", soon || busy ? "cursor-not-allowed" : "cursor-pointer")}
                  >
                    <input
                      id={`ai-chat-settings-provider-${provider.id}-input`}
                      type="radio"
                      name="ai-chat-settings-provider"
                      checked={selected}
                      disabled={busy || soon}
                      onChange={() => {
                        if (soon) return;
                        applyChange({ ...value, provider: "vercel" });
                      }}
                      className="mt-0.5 size-4 shrink-0 accent-sky-500"
                    />
                    <span id={`ai-chat-settings-provider-${provider.id}-copy`} className="min-w-0">
                      <span id={`ai-chat-settings-provider-${provider.id}-label`} className="flex flex-wrap items-center gap-2 text-sm text-zinc-100">
                        <span>{provider.label}</span>
                        {soon ? (
                          <span id={`ai-chat-settings-provider-${provider.id}-soon`} className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-zinc-400 uppercase">
                            Coming soon
                          </span>
                        ) : null}
                        {isConfigured ? <span id={`ai-chat-settings-provider-${provider.id}-saved`} className="text-xs text-emerald-400">Key saved</span> : null}
                      </span>
                      <span id={`ai-chat-settings-provider-${provider.id}-hint`} className="mt-0.5 block text-xs leading-4 text-zinc-500">
                        {soon ? "Coming soon." : provider.hint}
                      </span>
                    </span>
                  </label>

                  <div id={`ai-chat-settings-key-${provider.id}-row`} className="flex shrink-0 items-center gap-1.5">
                    <input
                      id={`ai-chat-settings-key-${provider.id}-input`}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={`${provider.label} API key`}
                      disabled={rowBusy}
                      value={draft}
                      placeholder={soon ? "Coming soon" : isConfigured ? "Replace saved key" : "Paste API key"}
                      onKeyDown={(event) => {
                        if (soon) return;
                        if (event.key === "Enter" && draft.trim()) {
                          event.preventDefault();
                          saveKey(provider.id);
                        }
                      }}
                      onChange={(event) => {
                        if (soon) return;
                        const next = event.target.value;
                        setDrafts((current) => ({ ...current, [provider.id]: next }));
                        setProviderFeedback(provider.id, undefined);
                      }}
                      className="w-48 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:w-56"
                    />
                    <button
                      id={`ai-chat-settings-key-${provider.id}-save`}
                      type="button"
                      disabled={rowBusy || !draft.trim()}
                      onClick={() => saveKey(provider.id)}
                      className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {actionState === "saving" ? "Saving…" : "Save"}
                    </button>
                    <button
                      id={`ai-chat-settings-key-${provider.id}-test`}
                      type="button"
                      disabled={rowBusy || (!draft.trim() && !isConfigured)}
                      onClick={() => testKey(provider.id)}
                      className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {actionState === "testing" ? "Testing…" : "Test"}
                    </button>
                    {isConfigured ? (
                      <button
                        id={`ai-chat-settings-key-${provider.id}-remove`}
                        type="button"
                        disabled={rowBusy}
                        onClick={() => removeKey(provider.id)}
                        className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {actionState === "removing" ? "Removing…" : "Remove"}
                      </button>
                    ) : null}
                  </div>
                </div>

                {provider.id === "cloudflare" ? (
                  <label id="ai-chat-settings-cloudflare-account" className={cn("mt-2 flex items-center gap-2 pl-6", cloudflareChanged)}>
                    <span id="ai-chat-settings-cloudflare-account-label" className="shrink-0 text-xs text-zinc-400">Account id</span>
                    <input
                      id="ai-chat-settings-cloudflare-account-input"
                      value={value.cloudflareAccountId}
                      disabled
                      spellCheck={false}
                      placeholder="Cloudflare account id"
                      onChange={(event) => {
                        setProviderFeedback("cloudflare", undefined);
                        onChange({ ...value, cloudflareAccountId: event.target.value });
                      }}
                      className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </label>
                ) : null}

                {provider.id === "requesty" ? (
                  <label id="ai-chat-settings-requesty-region" className={cn("mt-2 flex items-center gap-2 pl-6", requestyChanged)}>
                    <span id="ai-chat-settings-requesty-region-label" className="shrink-0 text-xs text-zinc-400">Region</span>
                    <select
                      id="ai-chat-settings-requesty-region-input"
                      value={value.requestyRegion}
                      disabled
                      onChange={(event) => {
                        setProviderFeedback("requesty", undefined);
                        onChange({ ...value, requestyRegion: event.target.value === "eu" ? "eu" : "global" });
                      }}
                      className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <option id="ai-chat-settings-requesty-region-global" value="global">Global</option>
                      <option id="ai-chat-settings-requesty-region-eu" value="eu">EU</option>
                    </select>
                  </label>
                ) : null}

                {provider.id === "litellm" ? (
                  <label id="ai-chat-settings-litellm-url" className={cn("mt-2 flex items-center gap-2 pl-6", litellmChanged)}>
                    <span id="ai-chat-settings-litellm-url-label" className="shrink-0 text-xs text-zinc-400">Base URL</span>
                    <input
                      id="ai-chat-settings-litellm-url-input"
                      value={value.litellmBaseUrl}
                      disabled
                      spellCheck={false}
                      onChange={(event) => {
                        setProviderFeedback("litellm", undefined);
                        onChange({ ...value, litellmBaseUrl: event.target.value });
                      }}
                      className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-100 disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </label>
                ) : null}

                {itemFeedback ? (
                  <p
                    id={`ai-chat-settings-key-${provider.id}-feedback`}
                    role={itemFeedback.kind === "error" ? "alert" : "status"}
                    className={cn("mt-1.5 pl-6 text-xs", itemFeedback.kind === "error" ? "text-red-400" : "text-emerald-400")}
                  >
                    {itemFeedback.message}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
      </>}

      <section id="ai-chat-settings-models" className={cn("rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3", modelsChanged)}>
        <div id="ai-chat-settings-models-header" className="flex flex-wrap items-start justify-between gap-2">
          <div id="ai-chat-settings-models-copy" className="min-w-0">
            <h3 id="ai-chat-settings-models-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
              <ChangedMark id="ai-chat-settings-models" />
              Models
            </h3>
            <p id="ai-chat-settings-models-hint" className="mt-1 text-xs leading-4 text-zinc-500">
              Choose which {providerLabel} models appear in the AI Chat picker. Hidden models stay available here. Prices are USD per million tokens, input / output.
            </p>
          </div>
          <Button
            id="ai-chat-settings-models-refresh"
            size="xs"
            type="button"
            disabled={busy || modelsLoading || !providerConfigured}
            title="Reload models for the selected provider"
            onClick={() => setModelsNonce((current) => current + 1)}
          >
            {modelsLoading ? <Loader2 id="ai-chat-settings-models-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="ai-chat-settings-models-refresh-icon" size={12} />}
            Refresh
          </Button>
        </div>

        {!providerConfigured ? (
          <p id="ai-chat-settings-models-missing-key" className="mt-3 text-xs text-zinc-500">
            Save a key for {providerLabel} to load its models.
          </p>
        ) : (
          <>
            <div id="ai-chat-settings-models-toolbar" className="mt-3 flex flex-wrap items-center gap-2">
              <div id="ai-chat-settings-models-search-wrap" className="relative min-w-44 flex-1">
                <Search id="ai-chat-settings-models-search-icon" size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
                <input
                  id="ai-chat-settings-models-search"
                  type="text"
                  value={modelQuery}
                  spellCheck={false}
                  placeholder="Search models by name or ID…"
                  onChange={(event) => setModelQuery(event.target.value)}
                  className="h-7 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-7 pl-8 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
                />
                {modelQuery ? (
                  <button
                    id="ai-chat-settings-models-search-clear"
                    type="button"
                    aria-label="Clear model search"
                    onClick={() => setModelQuery("")}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                  >
                    <X id="ai-chat-settings-models-search-clear-icon" size={12} />
                  </button>
                ) : null}
              </div>
              <p id="ai-chat-settings-models-count" className="text-xs text-zinc-500 tabular-nums">
                {shownCount} of {listedModels.length} shown
              </p>
              <Button
                id="ai-chat-settings-models-enable-all"
                size="xs"
                variant="ghost"
                type="button"
                disabled={busy || listedModels.length === 0 || hidden.size === 0}
                title="Show every model in the AI Chat picker"
                onClick={enableAllModels}
              >
                Enable all
              </Button>
              <Button
                id="ai-chat-settings-models-disable-all"
                size="xs"
                variant="ghost"
                type="button"
                disabled={busy || listedModels.length === 0 || shownCount === 0}
                title="Hide every model from the AI Chat picker"
                onClick={disableAllModels}
              >
                Disable all
              </Button>
              {visibleRows.length > 0 ? (
                <Button
                  id="ai-chat-settings-models-toggle-bulk"
                  size="xs"
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => setModelsShownBulk(visibleRows.map((model) => model.id), visibleRows.some((model) => hidden.has(model.id)))}
                >
                  {visibleRows.some((model) => hidden.has(model.id))
                    ? `Show ${visibleRows.length === listedModels.length ? "all" : visibleRows.length}`
                    : `Hide ${visibleRows.length === listedModels.length ? "all" : visibleRows.length}`}
                </Button>
              ) : null}
            </div>

            <div id="ai-chat-settings-models-filters" className="mt-2 flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "visible", label: "Visible" },
                  { id: "hidden", label: "Hidden" },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  id={`ai-chat-settings-models-filter-${pill.id}`}
                  type="button"
                  onClick={() => setModelFilter(pill.id)}
                  className={cn(
                    "rounded px-2 py-0.5 text-[11px] transition-colors",
                    modelFilter === pill.id ? "bg-sky-500/15 font-medium text-sky-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200",
                  )}
                >
                  {pill.label}
                </button>
              ))}
              <ModelSortSelect id="ai-chat-settings-models-sort" value={modelSort} onChange={setModelSort} />
              {groupByProvider ? (
                <>
                  <button
                    id="ai-chat-settings-models-expand-all"
                    type="button"
                    title="Expand all provider groups"
                    onClick={() => setExpandedGroups(new Set(groupModelsByProvider(listedModels).map((bucket) => bucket.group.id)))}
                    className="rounded px-2 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    Expand all
                  </button>
                  <button
                    id="ai-chat-settings-models-collapse-all"
                    type="button"
                    title="Collapse all provider groups"
                    onClick={() => setExpandedGroups(new Set())}
                    className="rounded px-2 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    Collapse all
                  </button>
                </>
              ) : null}
              <button
                id="ai-chat-settings-models-group"
                type="button"
                aria-label="Group by provider"
                aria-pressed={groupByProvider}
                title={groupByProvider ? "Show a flat model list" : "Group models by provider"}
                onClick={() => setGroupByProvider((current) => !current)}
                className={cn(
                  "inline-flex size-6 items-center justify-center rounded transition-colors focus-visible:ring-1 focus-visible:ring-sky-500",
                  groupByProvider ? "bg-sky-500/15 font-medium text-sky-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200",
                )}
              >
                <ListTree id="ai-chat-settings-models-group-icon" size={14} />
              </button>
            </div>

            <label id="ai-chat-settings-models-default" className="mt-3 flex flex-wrap items-center gap-2">
              <span id="ai-chat-settings-models-default-label" className="text-xs text-zinc-400">Default model</span>
              <select
                id="ai-chat-settings-models-default-input"
                value={shownModels.some((model) => model.id === selectedModel) ? selectedModel : (shownModels[0]?.id ?? "")}
                disabled={busy || shownModels.length === 0}
                onChange={(event) => applyChange({ ...value, provider: "vercel", models: { ...value.models, vercel: event.target.value } })}
                className="min-w-48 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
              >
                {shownModels.length === 0 ? <option id="ai-chat-settings-models-default-empty" value="">No visible models</option> : null}
                {shownModels.map((model) => (
                  <option id={`${aiChatModelDomId("vercel", model.id)}-default-option`} key={model.id} value={model.id}>
                    {model.name || model.id}
                  </option>
                ))}
              </select>
            </label>

            {needsDates && !dates ? (
              <p id="ai-chat-settings-model-dates-status" role="status" className="mt-2 text-xs text-zinc-400">
                {datesError ? "Could not load models.dev dates. Refresh to retry." : "Loading models.dev dates..."}
              </p>
            ) : null}
            {modelsError ? (
              <p id="ai-chat-settings-models-error" className="mt-3 text-xs text-red-400" role="alert">{modelsError}</p>
            ) : null}

            <ul id="ai-chat-settings-models-list" className="mt-3 max-h-[28rem] divide-y divide-zinc-900 overflow-y-auto rounded-md border border-zinc-800">
              {(groupByProvider ? groupModelsByProvider(visibleRows) : [{ group: null, models: visibleRows }]).map((bucket) => {
                const shownInGroup = bucket.group ? bucket.models.filter((model) => !hidden.has(model.id)).length : 0;
                const allShown = bucket.group !== null && shownInGroup === bucket.models.length && bucket.models.length > 0;
                const groupDom = bucket.group ? `ai-chat-settings-models-group-${bucket.group.id.replace(/[^a-z0-9]+/gi, "-")}` : "";
                const collapsed = bucket.group ? !expandedGroups.has(bucket.group.id) : false;
                return (
                  <Fragment key={bucket.group?.id ?? "flat"}>
                    {bucket.group ? (
                      <li id={groupDom} className="sticky top-0 z-10 flex items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-3 py-1.5">
                        <ModelGroupToggle
                          id={`${groupDom}-toggle`}
                          checked={allShown}
                          indeterminate={shownInGroup > 0 && !allShown}
                          disabled={busy}
                          label={`${allShown ? "Hide" : "Show"} every ${bucket.group.label} model`}
                          onChange={(shown) => setModelsShownBulk(bucket.models.map((item) => item.id), shown)}
                        />
                        <button
                          id={`${groupDom}-expand`}
                          type="button"
                          aria-expanded={!collapsed}
                          title={collapsed ? `Expand ${bucket.group.label}` : `Collapse ${bucket.group.label}`}
                          onClick={() =>
                            setExpandedGroups((current) => {
                              const next = new Set(current);
                              if (bucket.group && next.has(bucket.group.id)) next.delete(bucket.group.id);
                              else if (bucket.group) next.add(bucket.group.id);
                              return next;
                            })
                          }
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <ChevronRight
                            id={`${groupDom}-expand-icon`}
                            size={13}
                            className={cn("shrink-0 text-zinc-500 transition-transform", !collapsed && "rotate-90")}
                          />
                          <span id={`${groupDom}-label`} className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-200">
                            {bucket.group.label}
                          </span>
                        </button>
                        <span id={`${groupDom}-count`} className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                          {shownInGroup} of {bucket.models.length}
                        </span>
                      </li>
                    ) : null}
                    {collapsed ? null : bucket.models.map((model) => {
                const rowId = aiChatModelDomId("vercel", model.id);
                const shown = !hidden.has(model.id);
                const isDefault = selectedModel === model.id || (!selectedModel && shownModels[0]?.id === model.id);
                return (
                  <li
                    id={rowId}
                    key={model.id}
                    className={cn("flex items-center gap-2.5 px-3 py-2", isDefault && shown && "bg-sky-500/10", !shown && "opacity-55")}
                  >
                    <SettingsSwitch
                      id={`${rowId}-show`}
                      checked={shown}
                      disabled={busy}
                      aria-label={`Show ${model.name || model.id} in AI Chat`}
                      onChange={(event) => setModelShown(model.id, event.target.checked)}
                    />
                    <button
                      id={`${rowId}-default`}
                      type="button"
                      disabled={busy || !shown}
                      title={isDefault ? "Default model" : `Set ${model.name || model.id} as default`}
                      aria-label={`Set ${model.name || model.id} as default`}
                      onClick={() => applyChange({ ...value, provider: "vercel", models: { ...value.models, vercel: model.id } })}
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-md transition-colors",
                        isDefault && shown ? "bg-sky-500/20 text-sky-300" : "text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300",
                      )}
                    >
                      <Star id={`${rowId}-default-icon`} size={13} className={isDefault && shown ? "fill-sky-400 text-sky-400" : ""} />
                    </button>
                    <div id={`${rowId}-copy`} className="min-w-0 flex-1">
                      <div id={`${rowId}-name-row`} className="flex items-center gap-1.5">
                        <span id={`${rowId}-name`} className="truncate text-sm text-zinc-100">{model.name || model.id}</span>
                        {isDefault && shown ? (
                          <span id={`${rowId}-default-badge`} className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                            Default
                          </span>
                        ) : null}
                      </div>
                      <p id={`${rowId}-id`} className="truncate font-mono text-[11px] text-zinc-500">{model.id}</p>
                      <ModelDateLabel id={rowId} model={model} />
                    </div>
                    {typeof model.inputPerMillion === "number" && typeof model.outputPerMillion === "number" ? (
                      <ModelPrice
                        id={rowId}
                        model={{
                          id: model.id,
                          name: model.name,
                          inputPerMillion: model.inputPerMillion,
                          outputPerMillion: model.outputPerMillion,
                        }}
                      />
                    ) : null}
                  </li>
                );
              })}
                  </Fragment>
                );
              })}
            </ul>

            {visibleRows.length === 0 ? (
              <p id="ai-chat-settings-models-empty" className="px-3 py-5 text-center text-xs text-zinc-500">
                {modelsLoading ? "Loading models…" : listedModels.length === 0 ? "No models reported yet. Refresh after the gateway is reachable." : "No models match your filter."}
              </p>
            ) : null}
          </>
        )}
      </section>

      {error || keyError ? (
        <p id="ai-chat-settings-error" className="text-sm text-red-400" role="alert">{error ?? keyError}</p>
      ) : null}
    </form>
  );
});
