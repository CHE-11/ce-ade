import { useEffect, useState } from "react";
import type { AgentSoundId, AiChatProvider, AiChatSettings as AiChatSettingsData, AiChatStatus } from "../../../../types/git";
import { AGENT_SOUNDS } from "@/lib/agent-alerts";
import { aiChatStatus, clearAiChatKey, saveAiChatKey } from "@/lib/chat-client";
import { cn } from "@/lib/cn";
import { ChangedMark, useChangedClass } from "./setting-changed";

const PROVIDERS: { id: AiChatProvider; label: string; hint: string }[] = [
  { id: "vercel", label: "Vercel AI Gateway", hint: "Default. Uses a Vercel AI Gateway key." },
  { id: "openrouter", label: "OpenRouter", hint: "Uses an OpenRouter API key." },
  { id: "cloudflare", label: "Cloudflare AI Gateway", hint: "Needs a Cloudflare account id and API token." },
  { id: "requesty", label: "Requesty", hint: "Uses a Requesty API key." },
  { id: "litellm", label: "LiteLLM", hint: "A LiteLLM proxy. The base URL can point at this computer." },
];

const ALERTS: { id: "done" | "failure" | "cancelled"; label: string; hint: string }[] = [
  { id: "done", label: "Done", hint: "The reply finished." },
  { id: "failure", label: "Failed", hint: "The reply stopped with an error." },
  { id: "cancelled", label: "Cancelled", hint: "The reply was stopped." },
];

type Props = {
  busy: boolean;
  value: AiChatSettingsData;
  error: string | null;
  onChange: (next: AiChatSettingsData) => void;
};

export function AiChatSettings({ busy, value, error, onChange }: Props) {
  const [status, setStatus] = useState<AiChatStatus | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [keyError, setKeyError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const refresh = () => {
    void aiChatStatus()
      .then(setStatus)
      .catch((caught) => setKeyError(caught instanceof Error ? caught.message : String(caught)));
  };

  useEffect(() => {
    refresh();
  }, []);

  const configured = (provider: AiChatProvider) => status?.keys.find((item) => item.provider === provider)?.configured === true;

  const saveKey = (provider: AiChatProvider) => {
    const key = (drafts[provider] ?? "").trim();
    if (!key) return;
    setSavingKey(provider);
    setKeyError(null);
    void saveAiChatKey(provider, key)
      .then(() => {
        setDrafts((current) => ({ ...current, [provider]: "" }));
        refresh();
      })
      .catch((caught) => setKeyError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setSavingKey(null));
  };

  const removeKey = (provider: AiChatProvider) => {
    setSavingKey(provider);
    setKeyError(null);
    void clearAiChatKey(provider)
      .then(refresh)
      .catch((caught) => setKeyError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setSavingKey(null));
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
            return (
              <label
                id={`ai-chat-settings-provider-${provider.id}`}
                key={provider.id}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2",
                  selected ? "border-sky-500 bg-zinc-800" : "border-zinc-700 bg-zinc-950 hover:bg-zinc-900",
                  busy && "cursor-not-allowed opacity-50",
                )}
              >
                <input
                  id={`ai-chat-settings-provider-${provider.id}-input`}
                  type="radio"
                  name="ai-chat-settings-provider"
                  checked={selected}
                  disabled={busy}
                  onChange={() => onChange({ ...value, provider: provider.id })}
                  className="mt-0.5 size-4 shrink-0 accent-sky-500"
                />
                <span id={`ai-chat-settings-provider-${provider.id}-copy`} className="min-w-0">
                  <span id={`ai-chat-settings-provider-${provider.id}-label`} className="block text-sm text-zinc-100">
                    {provider.label}
                    {configured(provider.id) ? <span id={`ai-chat-settings-provider-${provider.id}-saved`} className="ml-2 text-xs text-emerald-400">Key saved</span> : null}
                  </span>
                  <span id={`ai-chat-settings-provider-${provider.id}-hint`} className="mt-0.5 block text-xs leading-4 text-zinc-500">
                    {provider.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </section>

      {PROVIDERS.map((provider) => (
        <section id={`ai-chat-settings-key-${provider.id}`} key={provider.id} className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
          <h3 id={`ai-chat-settings-key-${provider.id}-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
            {provider.label} key
          </h3>
          <p id={`ai-chat-settings-key-${provider.id}-state`} className="mt-2 text-xs text-zinc-500">
            {configured(provider.id) ? "A key is saved on this computer." : "No key is saved on this computer."}
          </p>
          <div id={`ai-chat-settings-key-${provider.id}-row`} className="mt-2 flex gap-2">
            <input
              id={`ai-chat-settings-key-${provider.id}-input`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={busy || savingKey === provider.id}
              value={drafts[provider.id] ?? ""}
              placeholder={configured(provider.id) ? "Replace the saved key" : "Paste the API key"}
              onChange={(event) => setDrafts((current) => ({ ...current, [provider.id]: event.target.value }))}
              className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-100"
            />
            <button
              id={`ai-chat-settings-key-${provider.id}-save`}
              type="button"
              disabled={busy || savingKey === provider.id || !(drafts[provider.id] ?? "").trim()}
              onClick={() => saveKey(provider.id)}
              className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
            >
              Save
            </button>
            <button
              id={`ai-chat-settings-key-${provider.id}-remove`}
              type="button"
              disabled={busy || savingKey === provider.id || !configured(provider.id)}
              onClick={() => removeKey(provider.id)}
              className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
            >
              Remove
            </button>
          </div>
          {provider.id === "cloudflare" ? (
            <label id="ai-chat-settings-cloudflare-account" className={cn("mt-3 block", useChangedClass("ai-chat-settings-cloudflare-account"))}>
              <span id="ai-chat-settings-cloudflare-account-label" className="block text-xs text-zinc-400">Account id</span>
              <input
                id="ai-chat-settings-cloudflare-account-input"
                value={value.cloudflareAccountId}
                disabled={busy}
                spellCheck={false}
                onChange={(event) => onChange({ ...value, cloudflareAccountId: event.target.value })}
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-100"
              />
            </label>
          ) : null}
          {provider.id === "requesty" ? (
            <label id="ai-chat-settings-requesty-region" className={cn("mt-3 block", useChangedClass("ai-chat-settings-requesty-region"))}>
              <span id="ai-chat-settings-requesty-region-label" className="block text-xs text-zinc-400">Region</span>
              <select
                id="ai-chat-settings-requesty-region-input"
                value={value.requestyRegion}
                disabled={busy}
                onChange={(event) => onChange({ ...value, requestyRegion: event.target.value === "eu" ? "eu" : "global" })}
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-sm text-zinc-100"
              >
                <option id="ai-chat-settings-requesty-region-global" value="global">Global</option>
                <option id="ai-chat-settings-requesty-region-eu" value="eu">EU</option>
              </select>
            </label>
          ) : null}
          {provider.id === "litellm" ? (
            <label id="ai-chat-settings-litellm-url" className={cn("mt-3 block", useChangedClass("ai-chat-settings-litellm-url"))}>
              <span id="ai-chat-settings-litellm-url-label" className="block text-xs text-zinc-400">Base URL</span>
              <input
                id="ai-chat-settings-litellm-url-input"
                value={value.litellmBaseUrl}
                disabled={busy}
                spellCheck={false}
                onChange={(event) => onChange({ ...value, litellmBaseUrl: event.target.value })}
                className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 font-mono text-sm text-zinc-100"
              />
            </label>
          ) : null}
        </section>
      ))}

      <section id="ai-chat-settings-alerts" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <h3 id="ai-chat-settings-alerts-heading" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          <ChangedMark id="ai-chat-settings-alerts" />
          Alerts
        </h3>
        <label id="ai-chat-settings-alerts-background-label" className="mt-3 flex cursor-pointer items-start gap-2.5">
          <input
            id="ai-chat-settings-alerts-background"
            type="checkbox"
            checked={value.alerts.whenBackground}
            disabled={busy}
            onChange={(event) => onChange({ ...value, alerts: { ...value.alerts, whenBackground: event.target.checked } })}
            className="mt-0.5 size-4 shrink-0 accent-sky-500"
          />
          <span id="ai-chat-settings-alerts-background-copy" className="text-sm text-zinc-100">Only alert when the window is in the background or AI Chat is hidden</span>
        </label>
        <div id="ai-chat-settings-alerts-rules" className="mt-3 flex flex-col gap-2">
          {ALERTS.map((alert) => (
            <div id={`ai-chat-settings-alert-${alert.id}`} key={alert.id} className="flex items-center gap-2">
              <span id={`ai-chat-settings-alert-${alert.id}-label`} className="w-24 shrink-0 text-sm text-zinc-200">{alert.label}</span>
              <select
                id={`ai-chat-settings-alert-${alert.id}-sound`}
                value={value.alerts[alert.id].sound}
                disabled={busy}
                onChange={(event) => onChange({
                  ...value,
                  alerts: { ...value.alerts, [alert.id]: { ...value.alerts[alert.id], sound: event.target.value as AgentSoundId } },
                })}
                className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-zinc-100"
              >
                {AGENT_SOUNDS.map((sound) => (
                  <option id={`ai-chat-settings-alert-${alert.id}-sound-${sound.id}`} key={sound.id} value={sound.id}>{sound.label}</option>
                ))}
              </select>
              <label id={`ai-chat-settings-alert-${alert.id}-notify-label`} className="flex items-center gap-1.5 text-xs text-zinc-400">
                <input
                  id={`ai-chat-settings-alert-${alert.id}-notify`}
                  type="checkbox"
                  checked={value.alerts[alert.id].notify}
                  disabled={busy}
                  onChange={(event) => onChange({
                    ...value,
                    alerts: { ...value.alerts, [alert.id]: { ...value.alerts[alert.id], notify: event.target.checked } },
                  })}
                  className="size-4 accent-sky-500"
                />
                Notify
              </label>
              <span id={`ai-chat-settings-alert-${alert.id}-hint`} className="sr-only">{alert.hint}</span>
            </div>
          ))}
        </div>
      </section>

      {error || keyError ? (
        <p id="ai-chat-settings-error" className="text-sm text-red-400" role="alert">{error ?? keyError}</p>
      ) : null}
    </form>
  );
}
