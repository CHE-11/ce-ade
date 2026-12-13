import { Loader2, RefreshCw, Search, Star, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { AiChatModel, AiChatProvider, AiChatSettings as AiChatSettingsData, AiChatStatus } from "../../../../types/git";
import { aiChatModelDomId, hiddenAiChatModels } from "@/lib/ai-chat-models";
import { aiChatModels, aiChatStatus, clearAiChatKey, saveAiChatKey, testAiChatKey } from "@/lib/chat-client";
import { cn } from "@/lib/cn";
import { useAiChat } from "@/lib/stores/ai-chat";
import { Button } from "../Button";
import { ChangedMark, useChangedClass } from "./setting-changed";

const PROVIDERS: { id: AiChatProvider; label: string; hint: string }[] = [
  { id: "vercel", label: "Vercel AI Gateway", hint: "Default. Uses a Vercel AI Gateway key." },
  { id: "openrouter", label: "OpenRouter", hint: "Uses an OpenRouter API key." },
  { id: "cloudflare", label: "Cloudflare AI Gateway", hint: "Needs a Cloudflare account id and API token." },
  { id: "requesty", label: "Requesty", hint: "Uses a Requesty API key." },
  { id: "litellm", label: "LiteLLM", hint: "A LiteLLM proxy. The base URL can point at this computer." },
];

type Props = {
  busy: boolean;
  value: AiChatSettingsData;
  error: string | null;
  onChange: (next: AiChatSettingsData) => void;
};

type KeyAction = "saving" | "testing" | "removing";
type KeyFeedback = { kind: "ok" | "error"; message: string };
type ModelFilter = "all" | "visible" | "hidden";

export const AiChatSettings = memo(function AiChatSettings({ busy, value, error, onChange }: Props) {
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
  const providerConfigured = configured(value.provider);
  const hidden = useMemo(() => new Set(hiddenAiChatModels(value)), [value]);
  const selectedModel = value.models[value.provider] ?? "";
  const providerLabel = PROVIDERS.find((item) => item.id === value.provider)?.label ?? value.provider;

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
      void aiChatModels(value.provider)
        .then((next) => {
          if (cancelled) return;
          setModels(next);
        })
        .catch((caught) => {
          if (cancelled) return;
          setModels([]);
          setModelsError(caught instanceof Error ? caught.message : String(caught));
        })
        .finally(() => {
          if (!cancelled) setModelsLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [providerConfigured, value.provider, value.cloudflareAccountId, value.requestyRegion, value.litellmBaseUrl, modelsNonce]);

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

  const visibleRows = useMemo(() => {
    const needle = modelQuery.trim().toLowerCase();
    return listedModels.filter((model) => {
      const shown = !hidden.has(model.id);
      if (modelFilter === "visible" && !shown) return false;
      if (modelFilter === "hidden" && shown) return false;
      if (!needle) return true;
      return model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle);
    });
  }, [listedModels, modelQuery, modelFilter, hidden]);

  const shownCount = listedModels.filter((model) => !hidden.has(model.id)).length;
  const shownModels = listedModels.filter((model) => !hidden.has(model.id));

  const applyChange = (next: AiChatSettingsData) => {
    onChange(next);
    void useAiChat.getState().refresh();
  };

  const setHiddenForProvider = (ids: string[]) => {
    const hiddenModels = { ...(value.hiddenModels ?? {}) };
    if (ids.length > 0) hiddenModels[value.provider] = ids;
    else delete hiddenModels[value.provider];
    const nextHidden = new Set(ids);
    const remaining = listedModels.filter((model) => !nextHidden.has(model.id));
    const modelsMap = { ...value.models };
    const current = modelsMap[value.provider] ?? "";
    if (current && nextHidden.has(current)) {
      if (remaining[0]) modelsMap[value.provider] = remaining[0].id;
      else delete modelsMap[value.provider];
    }
    applyChange({ ...value, hiddenModels, models: modelsMap });
  };

  const setModelShown = (id: string, shown: boolean) => {
    const current = hiddenAiChatModels(value);
    const next = shown ? current.filter((item) => item !== id) : [...new Set([...current, id])];
    setHiddenForProvider(next);
  };

  const setModelsShownBulk = (ids: string[], shown: boolean) => {
    const kept = hiddenAiChatModels(value).filter((item) => !ids.includes(item));
    setHiddenForProvider(shown ? kept : [...kept, ...ids]);
  };

  const saveKey = (provider: AiChatProvider) => {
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
        void useAiChat.getState().refresh();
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
    const key = (drafts[provider] ?? "").trim();
    if (!key && !configured(provider)) return;
    setProviderAction(provider, "testing");
    setProviderFeedback(provider, undefined);
    setKeyError(null);
    void testAiChatKey(provider, key, {
      cloudflareAccountId: value.cloudflareAccountId,
      requestyRegion: value.requestyRegion,
      litellmBaseUrl: value.litellmBaseUrl,
    })
      .then((message) => {
        setProviderFeedback(provider, { kind: "ok", message });
      })
      .catch((caught) => {
        setProviderFeedback(provider, {
          kind: "error",
          message: caught instanceof Error ? caught.message : String(caught),
        });
      })
      .finally(() => setProviderAction(provider, undefined));
  };

  const removeKey = (provider: AiChatProvider) => {
    setProviderAction(provider, "removing");
    setProviderFeedback(provider, undefined);
    setKeyError(null);
    void clearAiChatKey(provider)
      .then(() => {
        refresh();
        setModelsNonce((current) => current + 1);
        void useAiChat.getState().refresh();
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
    <form id="settings-panel-ai-chat" role="tabpanel" aria-labelledby="settings-tab-ai-chat" className="mt-4 flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
      <p id="ai-chat-settings-intro" className="text-sm leading-5 text-zinc-400">
        AI Chat talks to a gateway over HTTP. It does not use acpx, and it cannot change files. Keys stay in the system credential manager.
      </p>

      <section id="ai-chat-settings-provider" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="ai-chat-settings-provider-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          <ChangedMark id="ai-chat-settings-provider" />
          Provider
        </h3>
        <div id="ai-chat-settings-provider-list" className="mt-3 flex flex-col gap-2" role="radiogroup" aria-labelledby="ai-chat-settings-provider-heading">
          {PROVIDERS.map((provider) => {
            const selected = value.provider === provider.id;
            const isConfigured = configured(provider.id);
            const draft = drafts[provider.id] ?? "";
            const actionState = actions[provider.id];
            const itemFeedback = feedback[provider.id];
            const rowBusy = busy || actionState !== undefined;
            return (
              <div
                id={`ai-chat-settings-provider-${provider.id}`}
                key={provider.id}
                className={cn(
                  "rounded-md border px-3 py-2.5",
                  selected ? "border-sky-500 bg-zinc-800" : "border-zinc-700 bg-zinc-950 hover:bg-zinc-900/70",
                  busy && "opacity-50",
                )}
              >
                <div id={`ai-chat-settings-provider-${provider.id}-main`} className="flex flex-wrap items-center justify-between gap-3">
                  <label
                    id={`ai-chat-settings-provider-${provider.id}-select`}
                    className={cn("flex min-w-48 flex-1 cursor-pointer items-start gap-2", busy && "cursor-not-allowed")}
                  >
                    <input
                      id={`ai-chat-settings-provider-${provider.id}-input`}
                      type="radio"
                      name="ai-chat-settings-provider"
                      checked={selected}
                      disabled={busy}
                      onChange={() => applyChange({ ...value, provider: provider.id })}
                      className="mt-0.5 size-4 shrink-0 accent-sky-500"
                    />
                    <span id={`ai-chat-settings-provider-${provider.id}-copy`} className="min-w-0">
                      <span id={`ai-chat-settings-provider-${provider.id}-label`} className="flex flex-wrap items-center gap-2 text-sm text-zinc-100">
                        <span>{provider.label}</span>
                        {isConfigured ? <span id={`ai-chat-settings-provider-${provider.id}-saved`} className="text-xs text-emerald-400">Key saved</span> : null}
                      </span>
                      <span id={`ai-chat-settings-provider-${provider.id}-hint`} className="mt-0.5 block text-xs leading-4 text-zinc-500">
                        {provider.hint}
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
                      placeholder={isConfigured ? "Replace saved key" : "Paste API key"}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && draft.trim()) {
                          event.preventDefault();
                          saveKey(provider.id);
                        }
                      }}
                      onChange={(event) => {
                        const next = event.target.value;
                        setDrafts((current) => ({ ...current, [provider.id]: next }));
                        setProviderFeedback(provider.id, undefined);
                      }}
                      className="w-48 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none sm:w-56"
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
                      disabled={busy}
                      spellCheck={false}
                      placeholder="Cloudflare account id"
                      onChange={(event) => {
                        setProviderFeedback("cloudflare", undefined);
                        onChange({ ...value, cloudflareAccountId: event.target.value });
                      }}
                      className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-600"
                    />
                  </label>
                ) : null}

                {provider.id === "requesty" ? (
                  <label id="ai-chat-settings-requesty-region" className={cn("mt-2 flex items-center gap-2 pl-6", requestyChanged)}>
                    <span id="ai-chat-settings-requesty-region-label" className="shrink-0 text-xs text-zinc-400">Region</span>
                    <select
                      id="ai-chat-settings-requesty-region-input"
                      value={value.requestyRegion}
                      disabled={busy}
                      onChange={(event) => {
                        setProviderFeedback("requesty", undefined);
                        onChange({ ...value, requestyRegion: event.target.value === "eu" ? "eu" : "global" });
                      }}
                      className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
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
                      disabled={busy}
                      spellCheck={false}
                      onChange={(event) => {
                        setProviderFeedback("litellm", undefined);
                        onChange({ ...value, litellmBaseUrl: event.target.value });
                      }}
                      className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-100"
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

      <section id="ai-chat-settings-models" className={cn("rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3", modelsChanged)}>
        <div id="ai-chat-settings-models-header" className="flex flex-wrap items-start justify-between gap-2">
          <div id="ai-chat-settings-models-copy" className="min-w-0">
            <h3 id="ai-chat-settings-models-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
              <ChangedMark id="ai-chat-settings-models" />
              Models
            </h3>
            <p id="ai-chat-settings-models-hint" className="mt-1 text-xs leading-4 text-zinc-500">
              Choose which {providerLabel} models appear in the AI Chat picker. Hidden models stay available here.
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
                  className="h-7 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-7 pl-7 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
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
            </div>

            <label id="ai-chat-settings-models-default" className="mt-3 flex flex-wrap items-center gap-2">
              <span id="ai-chat-settings-models-default-label" className="text-xs text-zinc-400">Default model</span>
              <select
                id="ai-chat-settings-models-default-input"
                value={shownModels.some((model) => model.id === selectedModel) ? selectedModel : (shownModels[0]?.id ?? "")}
                disabled={busy || shownModels.length === 0}
                onChange={(event) => applyChange({ ...value, models: { ...value.models, [value.provider]: event.target.value } })}
                className="min-w-48 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
              >
                {shownModels.length === 0 ? <option id="ai-chat-settings-models-default-empty" value="">No visible models</option> : null}
                {shownModels.map((model) => (
                  <option id={`${aiChatModelDomId(value.provider, model.id)}-default-option`} key={model.id} value={model.id}>
                    {model.name || model.id}
                  </option>
                ))}
              </select>
            </label>

            {modelsError ? (
              <p id="ai-chat-settings-models-error" className="mt-3 text-xs text-red-400" role="alert">{modelsError}</p>
            ) : null}

            <ul id="ai-chat-settings-models-list" className="mt-3 max-h-[28rem] divide-y divide-zinc-900 overflow-y-auto rounded-md border border-zinc-800">
              {visibleRows.map((model) => {
                const rowId = aiChatModelDomId(value.provider, model.id);
                const shown = !hidden.has(model.id);
                const isDefault = selectedModel === model.id || (!selectedModel && shownModels[0]?.id === model.id);
                return (
                  <li
                    id={rowId}
                    key={model.id}
                    className={cn("flex items-center gap-2.5 px-3 py-2", isDefault && shown && "bg-sky-500/10", !shown && "opacity-55")}
                  >
                    <input
                      id={`${rowId}-show`}
                      type="checkbox"
                      checked={shown}
                      disabled={busy}
                      aria-label={`Show ${model.name || model.id} in AI Chat`}
                      onChange={(event) => setModelShown(model.id, event.target.checked)}
                      className="size-4 shrink-0 accent-sky-500"
                    />
                    <button
                      id={`${rowId}-default`}
                      type="button"
                      disabled={busy || !shown}
                      title={isDefault ? "Default model" : `Set ${model.name || model.id} as default`}
                      aria-label={`Set ${model.name || model.id} as default`}
                      onClick={() => applyChange({ ...value, models: { ...value.models, [value.provider]: model.id } })}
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
                    </div>
                  </li>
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
