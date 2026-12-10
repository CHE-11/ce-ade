import { GripVertical, Loader2, Plus, RefreshCw, Trash2, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentCliStatus, AgentModelQuote, AgentPermissionMode, AgentSettings, McpServer, SessionModelCatalog, ThinkingMode } from "../../../../types/git";
import { AGENT_ALERT_EVENTS, AGENT_SOUNDS, allowNotifications, isAgentSound, normalizeAgentAlerts, notificationPermission, playAgentSound, sendAgentNotification, type NotificationPermission } from "../../lib/agent-alerts";
import { advertisedModelsFor, BUILTIN_AGENTS, isThinkingLevel, orderAgents, quotesForAdvertised, selectableAgents, THINKING_LEVELS } from "../../lib/agent-models";
import { cn } from "../../lib/cn";
import { agentAdvertisedModels, agentCliVersions, listAgentModels } from "../../lib/git-client";
import { useAgents } from "../../lib/stores/agents";
import { dragHas } from "../../lib/workbench-drag";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { Button } from "../Button";
import { JsonEditor } from "../Editor/JsonEditor";
import { ModelCombobox } from "./ModelCombobox";

export type CustomAgentDraft = { key: string; name: string; label: string; command: string };
export type AgentSettingsDraft = Omit<AgentSettings, "customAgents"> & { customAgents: CustomAgentDraft[] };

function normalizeEnabledAgents(enabledAgents: readonly string[] | null | undefined) {
  if (enabledAgents == null) return null;
  const kept: string[] = [];
  for (const name of enabledAgents) {
    const next = name.trim().toLowerCase();
    if (!NAME_PATTERN.test(next) || kept.includes(next)) continue;
    kept.push(next);
  }
  return kept;
}

function normalizeAgentOrder(order: readonly string[] | null | undefined) {
  const kept: string[] = [];
  for (const name of order ?? []) {
    const next = name.trim().toLowerCase();
    if (!NAME_PATTERN.test(next) || kept.includes(next)) continue;
    kept.push(next);
    if (kept.length >= 40) break;
  }
  return kept;
}

/** Replaces `previous` with `nextName`, dropping the old name when the new one is blank. */
function renameAgentOrder(order: readonly string[], previous: string, nextName: string) {
  if (!previous || previous === nextName) return [...order];
  const renamed: string[] = [];
  for (const name of order) {
    if (name === nextName) continue;
    const next = name === previous ? nextName : name;
    if (next && !renamed.includes(next)) renamed.push(next);
  }
  return renamed;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const AGENT_ORDER_MIME = "application/x-ce-ade-agent-order";
const MAX_CUSTOM_AGENTS = 20;

const PERMISSIONS: { mode: AgentPermissionMode; label: string; hint: string }[] = [
  { mode: "approve-reads", label: "Ask for edits", hint: "Reads and searches run. Edits and commands are denied, and the transcript offers Allow and retry." },
  { mode: "approve-all", label: "Allow all", hint: "The agent edits files and runs commands without asking. Use with a clean git tree." },
  { mode: "deny-all", label: "Read only", hint: "Every tool request is denied." },
  { mode: "policy", label: "Custom policy", hint: "The JSON policy below decides each request." },
];

const POLICY_EXAMPLE = `{
  "defaultAction": "escalate",
  "autoApprove": ["read", "search"],
  "autoDeny": ["delete"]
}`;

/** Splits a command line into argv. Double and single quotes group words. */
export function splitCommand(command: string) {
  const argv: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (const char of command.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) argv.push(current);
      current = "";
      started = false;
      continue;
    }
    current += char;
    started = true;
  }
  if (started) argv.push(current);
  return argv;
}

export function joinCommand(argv: string[]) {
  return argv.map((part) => (/[\s"']/.test(part) || part === "" ? `"${part.replaceAll('"', "'")}"` : part)).join(" ");
}

export function agentDraftFrom(settings: AgentSettings): AgentSettingsDraft {
  return {
    ...settings,
    alerts: normalizeAgentAlerts(settings.alerts),
    models: { ...settings.models },
    thinking: { ...(settings.thinking ?? {}) },
    enabledAgents: settings.enabledAgents ? [...settings.enabledAgents] : null,
    agentOrder: [...(settings.agentOrder ?? [])],
    customAgents: settings.customAgents.map((agent, index) => ({ key: `custom-${index}-${agent.name}`, name: agent.name, label: agent.label, command: joinCommand(agent.argv) })),
  };
}

/** Checks the draft and turns it back into settings. Returns an error message for the first problem found. */
export function agentSettingsFromDraft(draft: AgentSettingsDraft, builtins: readonly string[], mcpServers: McpServer[]): { settings: AgentSettings } | { error: string } {
  const names = new Set<string>();
  const customAgents = [];
  for (const agent of draft.customAgents) {
    const name = agent.name.trim().toLowerCase();
    if (!NAME_PATTERN.test(name)) return { error: `Custom agent names use lowercase letters, numbers, dots, dashes, or underscores. "${agent.name}" does not.` };
    if (builtins.includes(name)) return { error: `"${name}" is already a built-in agent. Pick another name.` };
    if (names.has(name)) return { error: `Two custom agents are named "${name}".` };
    names.add(name);
    const argv = splitCommand(agent.command);
    if (argv.length === 0) return { error: `Enter the command that starts "${name}".` };
    customAgents.push({ name, label: agent.label.trim(), argv });
  }
  const policyJson = draft.policyJson.trim();
  if (policyJson) {
    try {
      const parsed: unknown = JSON.parse(policyJson);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: "The policy must be a JSON object." };
    } catch (caught) {
      return { error: `The policy is not valid JSON: ${caught instanceof Error ? caught.message : String(caught)}` };
    }
  } else if (draft.permissionMode === "policy") {
    return { error: "Enter a JSON policy, or pick another permission mode." };
  }
  const known = new Set([...builtins, ...names]);
  const models = Object.fromEntries(
    Object.entries(draft.models)
      .map(([agent, model]) => [agent, model.trim()] as const)
      .filter(([agent, model]) => model && known.has(agent)),
  );
  const thinking = Object.fromEntries(
    Object.entries(draft.thinking ?? {})
      .map(([agent, level]) => [agent, level.trim()] as const)
      .filter((entry): entry is [string, ThinkingMode] => isThinkingLevel(entry[1]) && known.has(entry[0])),
  );
  const timeoutSecs = Math.max(0, Math.min(24 * 60 * 60, Math.round(draft.timeoutSecs || 0)));
  const enabledAgents = normalizeEnabledAgents(draft.enabledAgents);
  const agentOrder = normalizeAgentOrder(draft.agentOrder);
  const allowed = enabledAgents === null ? known : new Set(enabledAgents.filter((name) => known.has(name)));
  const defaultAgent = allowed.has(draft.defaultAgent) ? draft.defaultAgent : [...allowed][0] ?? (known.has(draft.defaultAgent) ? draft.defaultAgent : builtins[0] ?? "codex");
  return { settings: { defaultAgent, permissionMode: draft.permissionMode, policyJson, timeoutSecs, models, thinking, enabledAgents, agentOrder, customAgents, mcpServers, alerts: normalizeAgentAlerts(draft.alerts) } };
}

type AgentSettingsTabProps = {
  busy: boolean;
  value: AgentSettingsDraft;
  error: string | null;
  onChange: (patch: Partial<AgentSettingsDraft>) => void;
  onSubmit: () => void;
};

function CliVersion({ id, status }: { id: string; status?: AgentCliStatus }) {
  if (!status) return <span id={id} className="min-w-0 flex-1" />;
  const title = status.latest ? `${status.installed} is installed. ${status.latest} is available.` : `${status.installed} is installed.`;
  return (
    <span id={id} title={title} className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-500">
      <span id={`${id}-installed`}>{status.installed}</span>
      {status.latest ? (
        <span id={`${id}-latest`} className="text-amber-300">
          {" "}
          → {status.latest}
        </span>
      ) : null}
    </span>
  );
}

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const labelClass = "mb-1 block text-xs text-zinc-400";
const sectionClass = "rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3";
const headingClass = "text-[11px] font-semibold tracking-wide text-zinc-500 uppercase";

export function AgentSettingsTab({ busy, value, error, onChange, onSubmit }: AgentSettingsTabProps) {
  const runtime = useAgents((state) => state.runtime);
  const [catalog, setCatalog] = useState<Record<string, AgentModelQuote[]>>({});
  const [advertised, setAdvertised] = useState<SessionModelCatalog[] | null>(null);
  const [clis, setClis] = useState<Record<string, AgentCliStatus>>({});
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [dragAgent, setDragAgent] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [notifyPermission, setNotifyPermission] = useState<NotificationPermission | null>(null);
  const [notifyNote, setNotifyNote] = useState<string | null>(null);
  const modelsMounted = useRef(true);
  const alerts = normalizeAgentAlerts(value.alerts);

  const loadModels = (refresh: boolean) => {
    setModelsLoading(true);
    setModelsError(null);
    void listAgentModels(refresh)
      .then((groups) => {
        if (!modelsMounted.current) return;
        setCatalog(Object.fromEntries(groups.map((group) => [group.agent, group.models])));
      })
      .catch((caught) => {
        if (modelsMounted.current) setModelsError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (modelsMounted.current) setModelsLoading(false);
      });
    void agentAdvertisedModels()
      .then((sessions) => {
        if (modelsMounted.current) setAdvertised(sessions);
      })
      .catch(() => {
        if (modelsMounted.current) setAdvertised(null);
      });
    void agentCliVersions(refresh)
      .then((statuses) => {
        if (!modelsMounted.current) return;
        setClis(Object.fromEntries(statuses.map((status) => [status.agent, status])));
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    modelsMounted.current = true;
    loadModels(false);
    void notificationPermission().then((permission) => {
      if (modelsMounted.current) setNotifyPermission(permission);
    });
    return () => {
      modelsMounted.current = false;
    };
  }, []);

  const setAlert = (patch: Partial<typeof alerts>) => onChange({ alerts: { ...alerts, ...patch } });
  const runtimeLoading = useAgents((state) => state.runtimeLoading);
  const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS;
  const customNames = value.customAgents.map((agent) => agent.name.trim().toLowerCase()).filter(Boolean);
  const agents = [...new Set([...builtins, ...customNames])];

  const ordered = orderAgents(agents, value.agentOrder);
  const listed = selectableAgents(agents, value.enabledAgents, value.agentOrder);
  const defaultOptions = listed.includes(value.defaultAgent) ? listed : [value.defaultAgent, ...listed];
  const agentOn = (name: string) => value.enabledAgents === null || value.enabledAgents.includes(name);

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

  return (
    <form
      id="settings-panel-agents"
      role="tabpanel"
      aria-labelledby="settings-tab-agents"
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <p id="agent-settings-intro" className="text-sm text-zinc-300">
        Agents run through the acpx CLI in the project folder. Each agent keeps its own sign-in and API keys; ce-ade does not store them.
      </p>

      <section id="agent-settings-runtime" className={cn(sectionClass, "flex items-start gap-3")}>
        <div id="agent-settings-runtime-text" className="min-w-0 flex-1 text-xs">
          <h3 id="agent-settings-runtime-heading" className={headingClass}>
            acpx
          </h3>
          {runtime?.ready ? (
            <p id="agent-settings-runtime-ready" className="mt-1 text-zinc-300">
              {runtime.viaNpx ? "Running through npx" : "Installed"}
              {runtime.acpxVersion ? ` · ${runtime.acpxVersion}` : ""}
              {runtime.nodeVersion ? ` · Node ${runtime.nodeVersion}` : ""}
              {runtime.acpxPath ? (
                <span id="agent-settings-runtime-path" className="mt-0.5 block truncate font-mono text-[11px] text-zinc-500" title={runtime.acpxPath}>
                  {runtime.acpxPath}
                </span>
              ) : null}
            </p>
          ) : (
            <p id="agent-settings-runtime-missing" className="mt-1 whitespace-pre-wrap text-amber-200">
              {runtime?.message ?? "Checking…"} Install Node.js 20 or later, then run npm install -g acpx.
            </p>
          )}
        </div>
        <Button id="agent-settings-runtime-check" size="xs" type="button" disabled={runtimeLoading} onClick={() => void useAgents.getState().refreshRuntime()}>
          {runtimeLoading ? <Loader2 id="agent-settings-runtime-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-settings-runtime-icon" size={12} />}
          Check again
        </Button>
      </section>

      <section id="agent-settings-alerts" className={sectionClass}>
        <div id="agent-settings-alerts-header" className="flex items-center justify-between gap-2">
          <h3 id="agent-settings-alerts-heading" className={headingClass}>
            Alerts
          </h3>
          <Button
            id="agent-settings-alerts-test"
            size="xs"
            type="button"
            disabled={busy}
            onClick={() => {
              setNotifyNote(null);
              void sendAgentNotification("ce-ade", "Windows notifications are on.")
                .then((permission) => {
                  setNotifyPermission(permission);
                  setNotifyNote(permission === "granted" ? "Sent a test notification." : "Windows blocked notifications. Allow ce-ade under Settings, System, Notifications.");
                })
                .catch(() => setNotifyNote("Windows could not show a notification."));
            }}
          >
            Test notification
          </Button>
        </div>
        <p id="agent-settings-alerts-hint" className="mt-1 text-xs text-zinc-500">
          Play a sound and show a Windows notification when an agent finishes, needs a decision, or stops.
        </p>
        <label id="agent-settings-alerts-background-label" htmlFor="agent-settings-alerts-background" className="mt-3 flex cursor-pointer items-start gap-2 text-sm text-zinc-200">
          <input
            id="agent-settings-alerts-background"
            type="checkbox"
            checked={alerts.whenBackground}
            disabled={busy}
            onChange={(event) => setAlert({ whenBackground: event.target.checked })}
            className="mt-0.5 size-4 shrink-0 accent-sky-500"
          />
          <span id="agent-settings-alerts-background-text">
            Only when this window is in the background, or the chat is not on screen
          </span>
        </label>
        <div id="agent-settings-alerts-list" className="mt-3 flex flex-col gap-2">
          {AGENT_ALERT_EVENTS.map((event) => {
            const rule = alerts[event.id];
            return (
              <div id={`agent-settings-alert-${event.id}`} key={event.id} className="rounded-md border border-zinc-800 px-2.5 py-2">
                <div id={`agent-settings-alert-${event.id}-title`} className="flex items-baseline justify-between gap-3">
                  <span id={`agent-settings-alert-${event.id}-label`} className="text-sm text-zinc-100">
                    {event.label}
                  </span>
                  <span id={`agent-settings-alert-${event.id}-hint`} className="text-right text-xs text-zinc-500">
                    {event.hint}
                  </span>
                </div>
                <div id={`agent-settings-alert-${event.id}-controls`} className="mt-2 flex flex-wrap items-center gap-2">
                  <label id={`agent-settings-alert-${event.id}-sound-label`} htmlFor={`agent-settings-alert-${event.id}-sound`} className="sr-only">
                    {event.label} sound
                  </label>
                  <select
                    id={`agent-settings-alert-${event.id}-sound`}
                    aria-label={`${event.label} sound`}
                    value={rule.sound}
                    disabled={busy}
                    onChange={(change) => {
                      const sound = change.target.value;
                      if (!isAgentSound(sound)) return;
                      const next = { ...alerts };
                      next[event.id] = { ...rule, sound };
                      onChange({ alerts: next });
                    }}
                    className={cn(inputClass, "w-36 shrink-0")}
                  >
                    {AGENT_SOUNDS.map((sound) => (
                      <option id={`agent-settings-alert-${event.id}-sound-${sound.id}`} key={sound.id} value={sound.id}>
                        {sound.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    id={`agent-settings-alert-${event.id}-play`}
                    size="xs"
                    type="button"
                    disabled={busy || rule.sound === "none"}
                    title={rule.sound === "none" ? "Pick a sound to preview" : `Play ${rule.sound}`}
                    onClick={() => playAgentSound(rule.sound)}
                  >
                    <Volume2 id={`agent-settings-alert-${event.id}-play-icon`} size={12} />
                    Play
                  </Button>
                  <label id={`agent-settings-alert-${event.id}-notify-label`} htmlFor={`agent-settings-alert-${event.id}-notify`} className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
                    <input
                      id={`agent-settings-alert-${event.id}-notify`}
                      type="checkbox"
                      checked={rule.notify}
                      disabled={busy}
                      onChange={(change) => {
                        const notify = change.target.checked;
                        const next = { ...alerts };
                        next[event.id] = { ...rule, notify };
                        onChange({ alerts: next });
                        if (notify) {
                          void allowNotifications().then((permission) => {
                            setNotifyPermission(permission);
                            if (permission === "denied") setNotifyNote("Windows blocked notifications. Allow ce-ade under Settings, System, Notifications.");
                          });
                        }
                      }}
                      className="size-4 accent-sky-500"
                    />
                    Windows notification
                  </label>
                </div>
              </div>
            );
          })}
        </div>
        {notifyPermission === "denied" || notifyNote ? (
          <p id="agent-settings-alerts-note" className="mt-2 text-xs text-amber-200" role="status">
            {notifyNote ?? "Windows blocked notifications. Allow ce-ade under Settings, System, Notifications."}
          </p>
        ) : null}
      </section>

      <section id="agent-settings-defaults" className={sectionClass}>
        <h3 id="agent-settings-defaults-heading" className={headingClass}>
          Defaults
        </h3>
        <div id="agent-settings-defaults-grid" className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div id="agent-settings-default-field">
            <label id="agent-settings-default-label" htmlFor="agent-settings-default" className={labelClass}>
              Default agent
            </label>
            <select id="agent-settings-default" value={value.defaultAgent} disabled={busy} onChange={(event) => onChange({ defaultAgent: event.target.value })} className={inputClass}>
              {defaultOptions.map((agent) => (
                <option id={`agent-settings-default-${agent}`} key={agent} value={agent}>
                  {value.customAgents.find((custom) => custom.name.trim().toLowerCase() === agent)?.label.trim() || agent}
                </option>
              ))}
            </select>
          </div>
          <div id="agent-settings-timeout-field">
            <label id="agent-settings-timeout-label" htmlFor="agent-settings-timeout" className={labelClass} title="Zero lets a turn run until the agent finishes.">
              Turn timeout (seconds)
            </label>
            <input
              id="agent-settings-timeout"
              type="number"
              min={0}
              max={86400}
              value={value.timeoutSecs}
              disabled={busy}
              onChange={(event) => onChange({ timeoutSecs: Number(event.target.value) || 0 })}
              className={inputClass}
            />
          </div>
        </div>

        <div id="agent-settings-models" className="mt-4">
          <div id="agent-settings-models-title" className="flex items-center justify-between gap-2">
            <h4 id="agent-settings-models-heading" className={headingClass}>
              Models
            </h4>
            <Button
              id="agent-settings-models-refresh"
              size="xs"
              type="button"
              disabled={modelsLoading}
              onClick={() => loadModels(true)}
            >
              {modelsLoading ? <Loader2 id="agent-settings-models-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-settings-models-refresh-icon" size={12} />}
              Refresh
            </Button>
          </div>
          <p id="agent-settings-models-hint" className="mt-1 text-xs text-zinc-500">
            Drag an agent to set its place in the editor agent menu. Check an agent to show it there. After an agent reports the models it can use, only those models can be selected. Prices are USD per million tokens, input / output, when models.dev knows the model. Green is cheapest and rose is most expensive. Default leaves the model to the agent. An installed CLI shows its version, and a newer release when one is published.
          </p>
          {modelsError ? (
            <p id="agent-settings-models-error" className="mt-1 text-xs text-amber-200" role="status">
              {modelsError}
            </p>
          ) : null}
          <div id="agent-settings-models-header" className="mt-3 flex items-center gap-2 text-[11px] font-medium text-zinc-500">
            <span id="agent-settings-models-header-drag" className="w-5 shrink-0" />
            <span id="agent-settings-models-header-agent" className="w-40 shrink-0">
              Agent
            </span>
            <span id="agent-settings-models-header-model" className="w-64 shrink-0">
              Model
            </span>
            <span id="agent-settings-models-header-cli" className="min-w-0 flex-1">
              CLI
            </span>
            <span id="agent-settings-models-header-thinking" className="w-36 shrink-0">
              Thinking
            </span>
          </div>
          <div
            id="agent-settings-models-list"
            className="mt-1.5 flex flex-col gap-2"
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
            {ordered.map((agent, index) => {
              const model = value.models[agent] ?? "";
              const accessible = advertised == null ? null : advertisedModelsFor(advertised, agent);
              const models = quotesForAdvertised(catalog[agent] ?? [], accessible);
              const unavailable = Boolean(model && accessible && !accessible.some((item) => item.id === model));
              return (
                <div
                  id={`agent-settings-model-${agent}-field`}
                  key={agent}
                  onDragOver={(event) => {
                    if (!dragHas(event.dataTransfer.types, AGENT_ORDER_MIME)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = "move";
                    const rect = event.currentTarget.getBoundingClientRect();
                    setDropIndex(event.clientY > rect.top + rect.height / 2 ? index + 1 : index);
                  }}
                  className={cn(
                    "flex items-center gap-2 rounded-md",
                    !agentOn(agent) && "opacity-60",
                    dragAgent === agent && "opacity-40",
                    dropIndex === index && "shadow-[inset_0_2px_0_0_#38bdf8]",
                    dropIndex === index + 1 && index === ordered.length - 1 && "shadow-[inset_0_-2px_0_0_#38bdf8]",
                  )}
                >
                  <button
                    id={`agent-settings-model-${agent}-drag`}
                    type="button"
                    draggable={!busy}
                    title="Drag to reorder"
                    aria-label={`Drag to reorder ${agent}`}
                    disabled={busy}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(AGENT_ORDER_MIME, agent);
                      event.dataTransfer.effectAllowed = "move";
                      const row = document.getElementById(`agent-settings-model-${agent}-field`);
                      if (row) event.dataTransfer.setDragImage(row, 16, 12);
                      setDragAgent(agent);
                    }}
                    onDragEnd={() => {
                      setDragAgent(null);
                      setDropIndex(null);
                    }}
                    className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300 active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
                  >
                    <GripVertical id={`agent-settings-model-${agent}-drag-icon`} size={12} />
                  </button>
                  <div id={`agent-settings-model-${agent}-name`} className="flex w-40 shrink-0 items-center gap-1.5">
                    <input
                      id={`agent-settings-enabled-${agent}`}
                      type="checkbox"
                      checked={agentOn(agent)}
                      disabled={busy}
                      aria-label={`Show ${agent} in the editor`}
                      onChange={(event) => setAgentEnabled(agent, event.target.checked)}
                      className="size-4 shrink-0 accent-sky-500"
                    />
                    {hasAgentBrand(agent) ? (
                      <AgentBrandIcon id={`agent-settings-model-${agent}-icon`} agent={agent} />
                    ) : null}
                    <label id={`agent-settings-model-${agent}-label`} htmlFor={`agent-settings-model-${agent}`} className="min-w-0 flex-1 truncate text-xs text-zinc-400">
                      {agent}
                    </label>
                  </div>
                  <ModelCombobox
                    id={`agent-settings-model-${agent}`}
                    value={model}
                    models={models}
                    loading={modelsLoading}
                    disabled={busy}
                    allowCustom={accessible == null}
                    className="w-64 shrink-0"
                    title={unavailable ? `${model} is not available for ${agent}` : undefined}
                    onChange={(next) => onChange({ models: { ...value.models, [agent]: next } })}
                  />
                  <CliVersion id={`agent-settings-cli-${agent}`} status={clis[agent]} />
                  <select
                    id={`agent-settings-thinking-${agent}`}
                    aria-label={`${agent} thinking`}
                    value={value.thinking?.[agent] ?? ""}
                    disabled={busy}
                    onChange={(event) => {
                      const next = { ...(value.thinking ?? {}) };
                      const level = event.target.value;
                      if (isThinkingLevel(level)) next[agent] = level;
                      else delete next[agent];
                      onChange({ thinking: next });
                    }}
                    className={cn(inputClass, "w-36 shrink-0")}
                  >
                    <option id={`agent-settings-thinking-${agent}-default`} value="">
                      Default
                    </option>
                    {THINKING_LEVELS.map((level) => (
                      <option id={`agent-settings-thinking-${agent}-${level.id}`} key={level.id} value={level.id}>
                        {level.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section id="agent-settings-permissions" className={sectionClass}>
        <h3 id="agent-settings-permissions-heading" className={headingClass}>
          Permissions
        </h3>
        <div id="agent-settings-permission-list" role="radiogroup" aria-labelledby="agent-settings-permissions-heading" className="mt-3 flex flex-col gap-1.5">
          {PERMISSIONS.map((item) => (
            <label
              id={`agent-settings-permission-${item.mode}-label`}
              key={item.mode}
              htmlFor={`agent-settings-permission-${item.mode}`}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2",
                value.permissionMode === item.mode ? "border-sky-500/60 bg-sky-500/10" : "border-zinc-800 hover:border-zinc-700",
              )}
            >
              <input
                id={`agent-settings-permission-${item.mode}`}
                type="radio"
                name="agent-permission"
                checked={value.permissionMode === item.mode}
                disabled={busy}
                onChange={() => onChange({ permissionMode: item.mode })}
                className="mt-0.5 accent-sky-500"
              />
              <span id={`agent-settings-permission-${item.mode}-text`} className="flex flex-col">
                <span id={`agent-settings-permission-${item.mode}-title`} className="text-sm text-zinc-100">
                  {item.label}
                </span>
                <span id={`agent-settings-permission-${item.mode}-hint`} className="text-xs text-zinc-500">
                  {item.hint}
                </span>
              </span>
            </label>
          ))}
        </div>
        <label id="agent-settings-policy-label" htmlFor="agent-settings-policy" className={cn(labelClass, "mt-3")}>
          Policy JSON
        </label>
        <JsonEditor id="agent-settings-policy" value={value.policyJson} disabled={busy} placeholder={POLICY_EXAMPLE} onChange={(policyJson) => onChange({ policyJson })} />
        <p id="agent-settings-policy-hint" className="mt-1 text-[11px] text-zinc-500">
          Used by Custom policy. autoApprove, autoDeny, and escalate list tool kinds or titles; autoDeny wins over autoApprove. defaultAction (approve, deny, or escalate) covers the rest. An escalation is denied, and the transcript offers Allow and retry.
        </p>
      </section>

      <section id="agent-settings-custom" className={sectionClass}>
        <div id="agent-settings-custom-header" className="flex items-center justify-between">
          <h3 id="agent-settings-custom-heading" className={headingClass}>
            Custom agents
          </h3>
          <Button
            id="agent-settings-custom-add"
            size="xs"
            type="button"
            disabled={busy || value.customAgents.length >= MAX_CUSTOM_AGENTS}
            onClick={() => onChange({ customAgents: [...value.customAgents, { key: `custom-${crypto.randomUUID()}`, name: "", label: "", command: "" }] })}
          >
            <Plus id="agent-settings-custom-add-icon" size={12} />
            Add agent
          </Button>
        </div>
        <p id="agent-settings-custom-hint" className="mt-1 text-xs text-zinc-500">
          Any program that speaks the Agent Client Protocol over stdio. Saving writes it to ~/.acpx/config.json as agents.&lt;name&gt;.argv, keeping your other acpx settings.
        </p>
        {value.customAgents.length === 0 ? (
          <p id="agent-settings-custom-empty" className="mt-3 text-xs text-zinc-600">
            No custom agents.
          </p>
        ) : (
          <ul id="agent-settings-custom-list" className="mt-3 flex flex-col gap-2">
            {value.customAgents.map((agent) => (
              <li id={`agent-settings-custom-${agent.key}`} key={agent.key} className="grid grid-cols-[1fr_1fr_auto] gap-2 rounded-md border border-zinc-800 p-2">
                <input
                  id={`agent-settings-custom-${agent.key}-name`}
                  aria-label="Name"
                  value={agent.name}
                  disabled={busy}
                  spellCheck={false}
                  placeholder="name, e.g. my-agent"
                  onChange={(event) => updateCustom(agent.key, { name: event.target.value })}
                  className={inputClass}
                />
                <input
                  id={`agent-settings-custom-${agent.key}-label`}
                  aria-label="Label"
                  value={agent.label}
                  disabled={busy}
                  placeholder="Label shown in the picker"
                  onChange={(event) => updateCustom(agent.key, { label: event.target.value })}
                  className={inputClass}
                />
                <button
                  id={`agent-settings-custom-${agent.key}-remove`}
                  type="button"
                  aria-label={`Remove ${agent.name || "agent"}`}
                  disabled={busy}
                  onClick={() => {
                    const name = agent.name.trim().toLowerCase();
                    const customAgents = value.customAgents.filter((item) => item.key !== agent.key);
                    const agentOrder = value.agentOrder.filter((item) => item !== name);
                    if (value.enabledAgents === null) {
                      onChange({ customAgents, agentOrder });
                      return;
                    }
                    const enabledAgents = value.enabledAgents.filter((item) => item !== name);
                    const patch: Partial<AgentSettingsDraft> = { customAgents, enabledAgents, agentOrder };
                    if (name && value.defaultAgent === name) {
                      const fallback = enabledAgents.find((item) => item !== name);
                      if (fallback) patch.defaultAgent = fallback;
                    }
                    onChange(patch);
                  }}
                  className="flex size-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                >
                  <Trash2 id={`agent-settings-custom-${agent.key}-remove-icon`} size={14} />
                </button>
                <input
                  id={`agent-settings-custom-${agent.key}-command`}
                  aria-label="Command"
                  value={agent.command}
                  disabled={busy}
                  spellCheck={false}
                  placeholder="Command line, e.g. node C:\agents\my-agent.js --acp"
                  onChange={(event) => updateCustom(agent.key, { command: event.target.value })}
                  className={cn(inputClass, "col-span-3 font-mono text-xs")}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {error ? (
        <p id="agent-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
