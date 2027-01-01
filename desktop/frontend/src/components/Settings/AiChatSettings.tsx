import { Combobox } from "@/components/Combobox";
import { Loader2, RefreshCw } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { gatewayMetadata, modelIgnore } from "@/lib/agent-models";
import { ModelIgnore } from "./ModelIgnore";
import { gatewayModelDates, listAgentModels } from "@/lib/git-client";
import { AiChatPresets } from "./AiChatPresets";
import { GatewayModelTable } from "./GatewayModelTable";
import type { AgentModelQuote, ModelDates, AiChatModel, AiChatProvider, AiChatSettings as AiChatSettingsData, AiChatStatus } from "../../../../types/git";
import { hiddenAiChatModels } from "@/lib/ai-chat-models";
import { listGatewayModels, testGatewayKey, gatewayErrorText } from "@/lib/ai-chat-gateway";
import { aiChatStatus, clearAiChatKey, saveAiChatKey } from "@/lib/chat-client";
import { cn } from "@/lib/cn";
import { Button } from "../Button";
import { ChangedMark, useChangedClass } from "./setting-changed";

const PROVIDERS: { id: AiChatProvider; label: string; hint: string }[] = [
  { id: "vercel", label: "Vercel AI Gateway", hint: "Default. Uses a Vercel AI Gateway key." },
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

export const AiChatSettings = memo(function AiChatSettings({ busy, value, error, onChange, modelsOnly }: Props) {
  const [status, setStatus] = useState<AiChatStatus | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [keyError, setKeyError] = useState<string | null>(null);
  const [actions, setActions] = useState<Partial<Record<AiChatProvider, KeyAction>>>({});
  const [feedback, setFeedback] = useState<Partial<Record<AiChatProvider, KeyFeedback>>>({});
  const [models, setModels] = useState<AiChatModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<Record<string, AgentModelQuote[]>>({});
  const [dates, setDates] = useState<Record<string, ModelDates> | null>(null);
  const [datesError, setDatesError] = useState(false);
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

  const ignored = useMemo(() => modelIgnore(value.modelIgnore, "vercel", models), [value.modelIgnore, models]);
  const listedModels = useMemo(() => {
    const rows = [...models];
    const known = new Set(rows.map(model => model.id));
    for (const id of new Set([selectedModel, ...hidden])) {
      if (id && !known.has(id)) rows.push({ id, name: id });
    }
    return rows.filter(model => !model.id.endsWith("-batch") && !ignored(model.id));
  }, [models, selectedModel, hidden, ignored]);

  const needsDates = providerConfigured && models.length > 0;
  // Keep visibility changes from restarting the metadata requests.
  const dateIds = useMemo(() => models.map(model => model.id), [models]);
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

  const setHiddenForProvider = (ids: string[]) => {
    const hiddenModels = { ...value.hiddenModels };
    if (ids.length) hiddenModels.vercel = ids;
    else delete hiddenModels.vercel;
    onChange({ ...value, hiddenModels });
  };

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
        AI Chat uses the Vercel AI Gateway through the AI SDK. It does not use a coding agent runtime, and it cannot change files. Keys stay in the system credential manager.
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
                        onChange({ ...value, provider: "vercel" });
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
                    <Combobox
                      id="ai-chat-settings-requesty-region-input"
                      value={value.requestyRegion}
                      disabled
                      onValueChange={picked => {
                        setProviderFeedback("requesty", undefined);
                        onChange({ ...value, requestyRegion: picked === "eu" ? "eu" : "global" });
                      }}
                    >
                      <option id="ai-chat-settings-requesty-region-global" value="global">Global</option>
                      <option id="ai-chat-settings-requesty-region-eu" value="eu">EU</option>
                    </Combobox>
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

      <ModelIgnore id="ai-chat-settings-model-ignore" scope="AI Chat and Gateway tools" value={value.modelIgnore} busy={busy}
        onChange={modelIgnore => onChange({ ...value, modelIgnore })} />

      <AiChatPresets value={value} models={models} ignored={ignored} configured={providerConfigured} loading={modelsLoading}
        busy={busy} onChange={onChange} />

      <section id="ai-chat-settings-models" className={cn("rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3", modelsChanged)}>
        <div id="ai-chat-settings-models-header" className="flex flex-wrap items-start justify-between gap-2">
          <div id="ai-chat-settings-models-copy" className="min-w-0">
            <h3 id="ai-chat-settings-models-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
              <ChangedMark id="ai-chat-settings-models" />
              Gateway models
            </h3>
            <p id="ai-chat-settings-models-hint" className="mt-1 text-xs leading-4 text-zinc-500">
              Enable {providerLabel} models for AI Chat, completions, Companion and other Gateway pickers.
              Choose a different AI Chat default before disabling the current one.
            </p>
          </div>
          <Button
            id="ai-chat-settings-models-refresh"
            size="xs"
            type="button"
            disabled={busy || modelsLoading || !providerConfigured}
            title="Refresh Vercel AI Gateway models"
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
            {modelsError && (
              <p id="ai-chat-settings-models-error" className="mt-3 text-xs text-red-400" role="alert">
                {modelsError} {models.length ? "Showing the previous catalog." : "Refresh to retry."}
              </p>
            )}
            {needsDates && (datesError || !dates) && (
              <p id="ai-chat-settings-model-dates-status" role="status" className="mt-2 text-xs text-zinc-400">
                {datesError ? "Could not load models.dev dates. Refresh to retry." : "Loading models.dev dates…"}
              </p>
            )}
            <GatewayModelTable
              models={enrichedModels}
              busy={busy}
              loading={modelsLoading}
              hidden={hidden}
              selected={selectedModel}
              onHiddenChange={setHiddenForProvider}
              onDefault={vercel => onChange({ ...value, provider: "vercel", models: { ...value.models, vercel } })}
            />
          </>
        )}
      </section>

      {error || keyError ? (
        <p id="ai-chat-settings-error" className="text-sm text-red-400" role="alert">{error ?? keyError}</p>
      ) : null}
    </form>
  );
});
