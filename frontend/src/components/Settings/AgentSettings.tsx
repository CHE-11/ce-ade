import { CircleAlert, CircleCheck, CircleX, GripVertical, Loader2, Plus, RefreshCw, Trash2, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentAuthState, AgentCliAuth, AgentCliStatus, AgentModelQuote, AgentSettings, McpServer, SessionModelCatalog, ThinkingMode } from "../../../../types/git";
import { AGENT_ALERT_EVENTS, AGENT_SOUNDS, allowNotifications, isAgentSound, normalizeAgentAlerts, notificationPermission, playAgentSound, sendAgentNotification, type NotificationPermission } from "../../lib/agent-alerts";
import { advertisedModelsFor, BUILTIN_AGENTS, builtinAgentLabel, isThinkingLevel, orderAgents, quotesForAdvertised, selectableAgents, THINKING_LEVELS } from "../../lib/agent-models";
import { AGENT_PERMISSIONS, SECURITY_RULES, isSecurityToken, normalizeAlwaysAsk, normalizePermissionMode } from "../../lib/agent-security";
import { cn } from "../../lib/cn";
import { agentAdvertisedModels, agentCliAuth, agentCliVersions, listAgentModels, openAcpxConfig, probeAgentModels } from "../../lib/git-client";
import { useAgents } from "../../lib/stores/agents";
import { domId } from "../../lib/tree";
import { dragHas } from "../../lib/workbench-drag";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import { Button } from "../Button";
import { NumberInput } from "../NumberInput";
import { JsonEditor } from "../Editor/JsonEditor";
import { ModelPrice } from "./ModelCombobox";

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

/** Agents already asked for their models since the app started. Opening Settings again does not start them twice. */
const probedThisRun = new Set<string>();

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
    permissionMode: normalizePermissionMode(settings.permissionMode),
    computerUse: settings.computerUse !== false,
    alerts: normalizeAgentAlerts(settings.alerts),
    alwaysAsk: normalizeAlwaysAsk(settings.alwaysAsk),
    models: { ...settings.models },
    thinking: { ...(settings.thinking ?? {}) },
    hiddenModels: Object.fromEntries(Object.entries(settings.hiddenModels ?? {}).map(([agent, ids]) => [agent, [...ids]])),
    modelThinking: Object.fromEntries(Object.entries(settings.modelThinking ?? {}).map(([agent, levels]) => [agent, { ...levels }])),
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
  const hiddenModels = Object.fromEntries(
    Object.entries(draft.hiddenModels ?? {})
      .filter(([agent]) => known.has(agent))
      .map(([agent, ids]): [string, string[]] => [agent, [...new Set(ids.map((id) => id.trim()).filter(Boolean))]])
      .filter(([, ids]) => ids.length > 0),
  );
  const modelThinking = Object.fromEntries(
    Object.entries(draft.modelThinking ?? {})
      .filter(([agent]) => known.has(agent))
      .map(([agent, levels]): [string, Record<string, ThinkingMode>] => [
        agent,
        Object.fromEntries(Object.entries(levels).filter((entry): entry is [string, ThinkingMode] => Boolean(entry[0].trim()) && isThinkingLevel(entry[1]))),
      ])
      .filter(([, levels]) => Object.keys(levels).length > 0),
  );
  const timeoutSecs = Math.max(0, Math.min(24 * 60 * 60, Math.round(draft.timeoutSecs || 0)));
  const enabledAgents = normalizeEnabledAgents(draft.enabledAgents);
  const agentOrder = normalizeAgentOrder(draft.agentOrder);
  const allowed = enabledAgents === null ? known : new Set(enabledAgents.filter((name) => known.has(name)));
  const defaultAgent = allowed.has(draft.defaultAgent) ? draft.defaultAgent : [...allowed][0] ?? (known.has(draft.defaultAgent) ? draft.defaultAgent : builtins[0] ?? "codex");
  return { settings: { defaultAgent, permissionMode: normalizePermissionMode(draft.permissionMode), policyJson, alwaysAsk: normalizeAlwaysAsk(draft.alwaysAsk), timeoutSecs, models, thinking, hiddenModels, modelThinking, enabledAgents, agentOrder, customAgents, mcpServers, alerts: normalizeAgentAlerts(draft.alerts), computerUse: draft.computerUse !== false } };
}

type AgentSettingsProps = {
  busy: boolean;
  value: AgentSettingsDraft;
  error: string | null;
  onChange: (patch: Partial<AgentSettingsDraft>) => void;
  onSubmit: () => void;
};

function CliVersion({ id, status }: { id: string; status?: AgentCliStatus }) {
  if (!status) return null;
  const title = status.latest ? `${status.installed} is installed. ${status.latest} is available.` : `${status.installed} is installed.`;
  return (
    <span id={id} title={title} className="block truncate font-mono text-[8px] leading-3 text-zinc-500">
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

const AUTH_LABELS: Record<AgentAuthState, string> = {
  signedIn: "Signed in",
  signedOut: "Not signed in",
  missing: "CLI not found",
  unknown: "Can't confirm",
};

type AgentAuthStatusProps = {
  agent: string;
  label: string;
  auth?: AgentCliAuth;
  checking: boolean;
  error?: string;
  onCheck: () => void;
};

function AgentAuthStatus({ agent, label, auth, checking, error, onCheck }: AgentAuthStatusProps) {
  const state = auth?.state;
  const Icon = checking ? Loader2 : error ? CircleAlert : state === "signedIn" ? CircleCheck : state === "signedOut" || state === "missing" ? CircleX : CircleAlert;
  const tone = checking ? "text-zinc-400" : error ? "text-red-400" : state === "signedIn" ? "text-emerald-400" : state === "signedOut" || state === "missing" ? "text-red-400" : "text-amber-300";
  const title = checking ? `Checking ${label}…` : error ? "Check failed" : state ? AUTH_LABELS[state] : "Not checked";
  const needsLogin = !checking && !error && auth?.loginCommand && (state === "signedOut" || state === "unknown");
  return (
    <div id="agent-settings-default-auth" role="status" aria-live="polite" className="flex items-start gap-2 rounded-md border border-zinc-800 px-2.5 py-2 sm:col-span-2">
      <Icon id="agent-settings-default-auth-icon" size={14} className={cn("mt-0.5 shrink-0", tone, checking && "animate-spin")} />
      <div id="agent-settings-default-auth-text" className="min-w-0 flex-1 text-xs">
        <p id="agent-settings-default-auth-title" className={cn("font-medium", tone)}>
          {title}
          {!checking && auth?.installed ? <span id="agent-settings-default-auth-version" className="ml-1.5 font-mono font-normal text-zinc-500">{auth.installed}</span> : null}
        </p>
        {!checking && (error || auth?.detail) ? (
          <p id="agent-settings-default-auth-detail" className="mt-0.5 break-words text-zinc-400">
            {error ?? auth?.detail}
          </p>
        ) : null}
        {needsLogin ? (
          <p id="agent-settings-default-auth-hint" className="mt-0.5 text-zinc-500">
            Run <code id="agent-settings-default-auth-command" className="rounded bg-zinc-800 px-1 font-mono text-zinc-200">{auth.loginCommand}</code> in a terminal, then check again.
          </p>
        ) : null}
      </div>
      <Button id="agent-settings-default-auth-check" size="xs" type="button" disabled={checking} title={`Check that ${agent} is installed and signed in`} onClick={onCheck}>
        <RefreshCw id="agent-settings-default-auth-check-icon" size={12} />
        Check
      </Button>
    </div>
  );
}

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const labelClass = "mb-1 block text-xs text-zinc-400";
const sectionClass = "rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3";
const headingClass = "text-[11px] font-semibold tracking-wide text-zinc-500 uppercase";
const modelGridClass = "grid grid-cols-[2.75rem_3.25rem_minmax(0,1fr)_9rem] items-center gap-2 px-2.5";

type ThinkingSelectProps = {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  defaultLabel: string;
  onChange: (level: string) => void;
};

function ThinkingSelect({ id, label, value, disabled, defaultLabel, onChange }: ThinkingSelectProps) {
  return (
    <select id={id} aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} className={cn(inputClass, "h-7 px-2 text-xs")}>
      <option id={`${id}-default`} value="">
        {defaultLabel}
      </option>
      {THINKING_LEVELS.map((level) => (
        <option id={`${id}-${level.id}`} key={level.id} value={level.id}>
          {level.label}
        </option>
      ))}
    </select>
  );
}

export function AgentSettings({ busy, value, error, onChange, onSubmit }: AgentSettingsProps) {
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
  const [auth, setAuth] = useState<Record<string, AgentCliAuth>>({});
  const [authErrors, setAuthErrors] = useState<Record<string, string>>({});
  const [authChecking, setAuthChecking] = useState<string[]>([]);
  const [probing, setProbing] = useState<string[]>([]);
  const [probeErrors, setProbeErrors] = useState<Record<string, string>>({});
  const [configError, setConfigError] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState(value.defaultAgent);
  const [customModel, setCustomModel] = useState("");
  const [securityPattern, setSecurityPattern] = useState("");
  const modelsMounted = useRef(true);
  const alerts = normalizeAgentAlerts(value.alerts);

  const checkAuth = (agent: string) => {
    setAuthChecking((current) => (current.includes(agent) ? current : [...current, agent]));
    setAuthErrors(({ [agent]: _dropped, ...rest }) => rest);
    void agentCliAuth(agent)
      .then((result) => {
        if (modelsMounted.current) setAuth((current) => ({ ...current, [agent]: result }));
      })
      .catch((caught) => {
        if (modelsMounted.current) setAuthErrors((current) => ({ ...current, [agent]: caught instanceof Error ? caught.message : String(caught) }));
      })
      .finally(() => {
        if (modelsMounted.current) setAuthChecking((current) => current.filter((name) => name !== agent));
      });
  };

  useEffect(() => {
    const agent = value.defaultAgent;
    if (agent && !auth[agent] && !authErrors[agent] && !authChecking.includes(agent)) checkAuth(agent);
    // Only a new default agent starts a check; results and errors must not retrigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.defaultAgent]);

  const probeModels = (names: readonly string[], showErrors: boolean) => {
    for (const agent of names) {
      probedThisRun.add(agent);
      setProbing((current) => (current.includes(agent) ? current : [...current, agent]));
      setProbeErrors(({ [agent]: _dropped, ...rest }) => rest);
      void probeAgentModels(agent)
        .then((found) => {
          if (!modelsMounted.current) return;
          setAdvertised((current) => [
            found,
            ...(current ?? []).filter((row) =>
              found.agent === "cursor"
                ? row.agent !== found.agent
                : !(row.agent === found.agent && row.session === found.session),
            ),
          ]);
        })
        .catch((caught) => {
          probedThisRun.delete(agent);
          if (modelsMounted.current && showErrors) setProbeErrors((current) => ({ ...current, [agent]: caught instanceof Error ? caught.message : String(caught) }));
        })
        .finally(() => {
          if (modelsMounted.current) setProbing((current) => current.filter((name) => name !== agent));
        });
    }
  };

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
    const sessions = agentAdvertisedModels().catch(() => null);
    const statuses = agentCliVersions(refresh).catch(() => [] as AgentCliStatus[]);
    void statuses.then((found) => {
      if (modelsMounted.current) setClis(Object.fromEntries(found.map((status) => [status.agent, status])));
    });
    if (refresh) {
      void sessions.then((rows) => {
        if (!modelsMounted.current) return;
        setAdvertised(rows);
        probeModels(listed, true);
      });
      return;
    }
    void sessions.then((rows) => {
      if (modelsMounted.current) setAdvertised(rows);
    });
    void Promise.all([sessions, statuses]).then(([rows, found]) => {
      if (!modelsMounted.current || rows == null) return;
      const installed = new Set(found.map((status) => status.agent));
      const missing = listed.filter((agent) => installed.has(agent) && !probedThisRun.has(agent) && (agent === "cursor" || !rows.some((row) => row.agent === agent)));
      probeModels(missing, false);
    });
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
  const labelFor = (name: string) => value.customAgents.find((custom) => custom.name.trim().toLowerCase() === name)?.label.trim() || builtinAgentLabel(name);

  const provider = ordered.includes(selectedProvider) ? selectedProvider : (ordered[0] ?? "");
  const providerModel = value.models[provider] ?? "";
  const providerAccessible = advertised == null ? null : advertisedModelsFor(advertised, provider);
  const providerQuotes = quotesForAdvertised(catalog[provider] ?? [], providerAccessible);
  const providerRows: AgentModelQuote[] =
    providerModel && !providerQuotes.some((model) => model.id === providerModel)
      ? [...providerQuotes, { id: providerModel, name: providerModel, inputPerMillion: Number.NaN, outputPerMillion: Number.NaN }]
      : providerQuotes;
  const providerHidden = new Set(value.hiddenModels[provider] ?? []);
  const providerThinking = value.thinking?.[provider] ?? "";
  const providerThinkingLabel = THINKING_LEVELS.find((level) => level.id === providerThinking)?.label;
  const shownCount = providerRows.filter((model) => !providerHidden.has(model.id)).length;

  const setModelShown = (agent: string, id: string, shown: boolean) => {
    const current = value.hiddenModels[agent] ?? [];
    const next = shown ? current.filter((item) => item !== id) : [...new Set([...current, id])];
    const hiddenModels = { ...value.hiddenModels };
    if (next.length > 0) hiddenModels[agent] = next;
    else delete hiddenModels[agent];
    onChange({ hiddenModels });
  };

  const setAllModelsShown = (agent: string, ids: string[], shown: boolean) => {
    const hiddenModels = { ...value.hiddenModels };
    const kept = (value.hiddenModels[agent] ?? []).filter((item) => !ids.includes(item));
    const next = shown ? kept : [...kept, ...ids];
    if (next.length > 0) hiddenModels[agent] = next;
    else delete hiddenModels[agent];
    onChange({ hiddenModels });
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

  const setAgentThinking = (agent: string, level: string) => {
    const thinking = { ...(value.thinking ?? {}) };
    if (isThinkingLevel(level)) thinking[agent] = level;
    else delete thinking[agent];
    onChange({ thinking });
  };

  const addCustomModel = () => {
    const id = customModel.trim();
    if (!id || !provider) return;
    onChange({ models: { ...value.models, [provider]: id } });
    setCustomModel("");
  };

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

  const alwaysAsk = normalizeAlwaysAsk(value.alwaysAsk);
  const alwaysAskSet = new Set(alwaysAsk);
  const builtinAsk = new Set(SECURITY_RULES.flatMap((rule) => rule.tokens));
  const customAsk = alwaysAsk.filter((token) => !builtinAsk.has(token));
  const securityToken = securityPattern.trim().toLowerCase();
  const securityTokenOk = isSecurityToken(securityToken) && !alwaysAskSet.has(securityToken);

  const setAlwaysAsk = (tokens: readonly string[], on: boolean) => {
    const next = new Set(alwaysAsk);
    for (const token of tokens) {
      if (on) next.add(token);
      else next.delete(token);
    }
    onChange({ alwaysAsk: [...next] });
  };

  const addSecurityPattern = () => {
    if (!securityTokenOk) return;
    onChange({ alwaysAsk: [...alwaysAsk, securityToken] });
    setSecurityPattern("");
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
              {runtime?.message ?? "Checking…"} Install Node.js 22.13 or later, then run npm install -g acpx.
            </p>
          )}
          <p id="agent-settings-runtime-config" className="mt-1 text-zinc-500">
            Agent launch commands live in{" "}
            <button
              id="agent-settings-runtime-config-open"
              type="button"
              disabled={busy}
              title="Open ~/.acpx/config.json in the default editor"
              onClick={() => {
                setConfigError(null);
                void openAcpxConfig().catch((caught) => {
                  setConfigError(caught instanceof Error ? caught.message : String(caught));
                });
              }}
              className="text-sky-400 underline-offset-2 hover:text-sky-300 hover:underline disabled:opacity-50"
            >
              ~/.acpx/config.json
            </button>
            . Open that file to review or override a built-in agent command.
          </p>
          {configError ? (
            <p id="agent-settings-runtime-config-error" className="mt-1 text-amber-200" role="alert">
              {configError}
            </p>
          ) : null}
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
          Choose a sound and Windows notification for approval requests and turn outcomes. Approval alerts fire while the agent is still running.
        </p>
        <label id="agent-settings-alerts-background-label" htmlFor="agent-settings-alerts-background" className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
          <input
            id="agent-settings-alerts-background"
            type="checkbox"
            checked={alerts.whenBackground}
            disabled={busy}
            onChange={(event) => setAlert({ whenBackground: event.target.checked })}
            className="size-3.5 shrink-0 accent-sky-500"
          />
          <span id="agent-settings-alerts-background-text">
            Only when this window is in the background, or the chat is not on screen
          </span>
        </label>
        <div id="agent-settings-alerts-list" className="mt-3 divide-y divide-zinc-800 rounded-md border border-zinc-800">
          {AGENT_ALERT_EVENTS.map((event) => {
            const rule = alerts[event.id];
            return (
              <div id={`agent-settings-alert-${event.id}`} key={event.id} className="flex items-center gap-3 px-2.5 py-1.5">
                <div id={`agent-settings-alert-${event.id}-title`} className="flex min-w-0 flex-1 items-baseline gap-2" title={event.hint}>
                  <span id={`agent-settings-alert-${event.id}-label`} className="w-28 shrink-0 text-sm text-zinc-100">
                    {event.label}
                  </span>
                  <span id={`agent-settings-alert-${event.id}-hint`} className="truncate text-xs text-zinc-500">
                    {event.hint}
                  </span>
                </div>
                <div id={`agent-settings-alert-${event.id}-controls`} className="flex shrink-0 items-center gap-1.5">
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
                    className={cn(inputClass, "h-7 w-28 px-2 text-xs")}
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
                    variant="ghost"
                    type="button"
                    disabled={busy || rule.sound === "none"}
                    title={rule.sound === "none" ? "Pick a sound to preview" : `Play ${rule.sound}`}
                    aria-label={`Play ${event.label} sound`}
                    onClick={() => playAgentSound(rule.sound)}
                    className="size-7 px-0"
                  >
                    <Volume2 id={`agent-settings-alert-${event.id}-play-icon`} size={14} />
                  </Button>
                  <label
                    id={`agent-settings-alert-${event.id}-notify-label`}
                    htmlFor={`agent-settings-alert-${event.id}-notify`}
                    title="Show a Windows notification"
                    className="ml-1 flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300"
                  >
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
                      className="size-3.5 accent-sky-500"
                    />
                    Notify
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
                  {labelFor(agent)}
                </option>
              ))}
            </select>
          </div>
          <div id="agent-settings-timeout-field">
            <label id="agent-settings-timeout-label" htmlFor="agent-settings-timeout" className={labelClass} title="Zero lets a turn run until the agent finishes.">
              Turn timeout (seconds)
            </label>
            <NumberInput
              id="agent-settings-timeout"
              min={0}
              max={86400}
              value={value.timeoutSecs}
              disabled={busy}
              onChange={(timeoutSecs) => onChange({ timeoutSecs })}
              className={inputClass}
            />
          </div>
          <AgentAuthStatus
            agent={value.defaultAgent}
            label={labelFor(value.defaultAgent)}
            auth={auth[value.defaultAgent]}
            error={authErrors[value.defaultAgent]}
            checking={authChecking.includes(value.defaultAgent)}
            onCheck={() => checkAuth(value.defaultAgent)}
          />
        </div>
      </section>

      <section id="agent-settings-providers" className={sectionClass}>
        <div id="agent-settings-models-title" className="flex items-center justify-between gap-2">
          <h3 id="agent-settings-models-heading" className={headingClass}>
            Providers/Models
          </h3>
          <Button
            id="agent-settings-models-refresh"
            size="xs"
            type="button"
            disabled={modelsLoading || probing.length > 0}
            title="Reload prices and versions, and ask each checked agent which models it can use"
            onClick={() => loadModels(true)}
          >
            {modelsLoading || probing.length > 0 ? <Loader2 id="agent-settings-models-refresh-spinner" size={12} className="animate-spin" /> : <RefreshCw id="agent-settings-models-refresh-icon" size={12} />}
            Refresh
          </Button>
        </div>
        <p id="agent-settings-models-hint" className="mt-1 text-xs text-zinc-500">
          Check a provider to show it in the editor agent menu, and drag it to set its place. Click a provider to choose which of its models the composer offers, its default model, and the default thinking level for each model. Refresh asks each checked provider again for the models it can use. Prices are USD per million tokens, input / output, when models.dev knows the model. Green is cheapest and rose is most expensive.
        </p>
        {modelsError ? (
          <p id="agent-settings-models-error" className="mt-1 text-xs text-amber-200" role="status">
            {modelsError}
          </p>
        ) : null}
        {Object.keys(probeErrors).length > 0 ? (
          <ul id="agent-settings-models-probe-errors" className="mt-1 flex flex-col gap-0.5 text-xs text-amber-200" role="status">
            {Object.entries(probeErrors).map(([agent, message]) => (
              <li id={`agent-settings-models-probe-error-${agent}`} key={agent} className="truncate" title={message}>
                {agent}: {message}
              </li>
            ))}
          </ul>
        ) : null}
        <div id="agent-settings-providers-panes" className="mt-3 grid grid-cols-[14rem_minmax(0,1fr)] gap-3">
          <div
            id="agent-settings-models-list"
            aria-label="Providers"
            className="flex flex-col gap-0.5 self-start rounded-md border border-zinc-800 p-1"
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
              const selected = agent === provider;
              return (
                <div
                  id={`agent-settings-provider-${agent}`}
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
                    "flex items-center gap-1.5 rounded-md px-1 py-1",
                    selected ? "bg-sky-500/10 ring-1 ring-sky-500/40" : "hover:bg-zinc-900",
                    !agentOn(agent) && "opacity-60",
                    dragAgent === agent && "opacity-40",
                    dropIndex === index && "shadow-[inset_0_2px_0_0_#38bdf8]",
                    dropIndex === index + 1 && index === ordered.length - 1 && "shadow-[inset_0_-2px_0_0_#38bdf8]",
                  )}
                >
                  <button
                    id={`agent-settings-provider-${agent}-drag`}
                    type="button"
                    draggable={!busy}
                    title="Drag to reorder"
                    aria-label={`Drag to reorder ${agent}`}
                    disabled={busy}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(AGENT_ORDER_MIME, agent);
                      event.dataTransfer.effectAllowed = "move";
                      const row = document.getElementById(`agent-settings-provider-${agent}`);
                      if (row) event.dataTransfer.setDragImage(row, 16, 12);
                      setDragAgent(agent);
                    }}
                    onDragEnd={() => {
                      setDragAgent(null);
                      setDropIndex(null);
                    }}
                    className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300 active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
                  >
                    <GripVertical id={`agent-settings-provider-${agent}-drag-icon`} size={12} />
                  </button>
                  <input
                    id={`agent-settings-enabled-${agent}`}
                    type="checkbox"
                    checked={agentOn(agent)}
                    disabled={busy}
                    title={agentOn(agent) ? `${labelFor(agent)} is enabled` : `${labelFor(agent)} is off`}
                    aria-label={`Enable ${labelFor(agent)}`}
                    onChange={(event) => setAgentEnabled(agent, event.target.checked)}
                    className="size-3.5 shrink-0 accent-sky-500"
                  />
                  <button
                    id={`agent-settings-provider-${agent}-select`}
                    type="button"
                    aria-pressed={selected}
                    title={`Show the models for ${labelFor(agent)}`}
                    onClick={() => setSelectedProvider(agent)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left outline-none focus-visible:ring-1 focus-visible:ring-sky-500"
                  >
                    {hasAgentBrand(agent) ? <AgentBrandIcon id={`agent-settings-provider-${agent}-icon`} agent={agent} /> : null}
                    <span id={`agent-settings-provider-${agent}-text`} className="min-w-0 flex-1">
                      <span id={`agent-settings-provider-${agent}-name`} className={cn("block truncate text-xs", selected ? "text-zinc-100" : "text-zinc-300")}>
                        {labelFor(agent)}
                      </span>
                      <CliVersion id={`agent-settings-cli-${agent}`} status={clis[agent]} />
                    </span>
                  </button>
                  {probing.includes(agent) ? (
                    <Loader2 id={`agent-settings-provider-${agent}-probing`} size={12} className="shrink-0 animate-spin text-zinc-500" aria-label={`Asking ${agent} for its models`} />
                  ) : null}
                </div>
              );
            })}
          </div>

          <div id="agent-settings-provider-models" className="flex min-w-0 flex-col rounded-md border border-zinc-800">
            {provider ? (
              <>
                <div id="agent-settings-provider-models-header" className="flex items-center gap-2 border-b border-zinc-800 px-2.5 py-2">
                  {hasAgentBrand(provider) ? <AgentBrandIcon id="agent-settings-provider-models-icon" agent={provider} /> : null}
                  <span id="agent-settings-provider-models-name" className="min-w-0 flex-1 truncate text-sm text-zinc-100">
                    {labelFor(provider)}
                  </span>
                  {providerRows.length > 0 ? (
                    <>
                      <span id="agent-settings-provider-models-count" className="shrink-0 text-[11px] text-zinc-500">
                        {shownCount} of {providerRows.length} shown
                      </span>
                      <Button
                        id="agent-settings-provider-models-toggle-all"
                        size="xs"
                        variant="ghost"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setAllModelsShown(
                            provider,
                            providerRows.map((model) => model.id),
                            shownCount < providerRows.length,
                          )
                        }
                      >
                        {shownCount < providerRows.length ? "Show all" : "Hide all"}
                      </Button>
                    </>
                  ) : null}
                </div>
                <div id="agent-settings-provider-models-columns" className={cn(modelGridClass, "border-b border-zinc-800 py-1.5 text-[11px] font-medium text-zinc-500")}>
                  <span id="agent-settings-provider-models-column-show" title="Show in the composer model picker">
                    Show
                  </span>
                  <span id="agent-settings-provider-models-column-default" title="Model a new chat starts with">
                    Default
                  </span>
                  <span id="agent-settings-provider-models-column-model">Model</span>
                  <span id="agent-settings-provider-models-column-thinking">Thinking</span>
                </div>
                <ul id="agent-settings-provider-models-list" className="max-h-96 divide-y divide-zinc-900 overflow-y-auto">
                  <li id="agent-settings-provider-model-auto" className={cn(modelGridClass, "py-1.5")}>
                    <span id="agent-settings-provider-model-auto-show" />
                    <input
                      id="agent-settings-provider-model-auto-default"
                      type="radio"
                      name={`agent-settings-default-model-${provider}`}
                      checked={providerModel === ""}
                      disabled={busy}
                      aria-label={`Let ${labelFor(provider)} pick its model`}
                      onChange={() => onChange({ models: { ...value.models, [provider]: "" } })}
                      className="size-3.5 accent-sky-500"
                    />
                    <label id="agent-settings-provider-model-auto-label" htmlFor="agent-settings-provider-model-auto-default" className="min-w-0 cursor-pointer">
                      <span id="agent-settings-provider-model-auto-name" className="block truncate text-sm text-zinc-200">
                        Let the agent decide
                      </span>
                      <span id="agent-settings-provider-model-auto-hint" className="block truncate text-[11px] text-zinc-500">
                        Thinking here applies to any model without its own level.
                      </span>
                    </label>
                    <ThinkingSelect
                      id={`agent-settings-thinking-${provider}`}
                      label={`${labelFor(provider)} default thinking`}
                      value={providerThinking}
                      disabled={busy}
                      defaultLabel="Agent default"
                      onChange={(level) => setAgentThinking(provider, level)}
                    />
                  </li>
                  {providerRows.map((model) => {
                    const rowId = domId("agent-settings-provider-model", `${provider}:${model.id}`);
                    const shown = !providerHidden.has(model.id);
                    const offered = providerQuotes.some((item) => item.id === model.id);
                    const missing = !offered && providerAccessible != null;
                    return (
                      <li id={rowId} key={model.id} className={cn(modelGridClass, "py-1.5", !shown && "opacity-60")}>
                        <input
                          id={`${rowId}-show`}
                          type="checkbox"
                          checked={shown}
                          disabled={busy}
                          title={shown ? "Shown in the composer" : "Hidden from the composer"}
                          aria-label={`Show ${model.name} in the composer`}
                          onChange={(event) => setModelShown(provider, model.id, event.target.checked)}
                          className="size-3.5 accent-sky-500"
                        />
                        <input
                          id={`${rowId}-default`}
                          type="radio"
                          name={`agent-settings-default-model-${provider}`}
                          checked={providerModel === model.id}
                          disabled={busy}
                          aria-label={`Use ${model.name} by default`}
                          onChange={() => onChange({ models: { ...value.models, [provider]: model.id } })}
                          className="size-3.5 accent-sky-500"
                        />
                        <label id={`${rowId}-label`} htmlFor={`${rowId}-default`} className="flex min-w-0 cursor-pointer items-center gap-2">
                          <span id={`${rowId}-text`} className="min-w-0 flex-1">
                            <span id={`${rowId}-name`} className="block truncate text-sm text-zinc-100">
                              {model.name}
                            </span>
                            <span id={`${rowId}-id`} className="block truncate font-mono text-[11px] text-zinc-500">
                              {model.id}
                              {missing ? (
                                <span id={`${rowId}-missing`} className="ml-1.5 font-sans text-amber-300">
                                  Not available
                                </span>
                              ) : !offered ? (
                                <span id={`${rowId}-custom`} className="ml-1.5 font-sans text-zinc-400">
                                  Custom
                                </span>
                              ) : null}
                            </span>
                          </span>
                          <ModelPrice id={rowId} model={model} />
                        </label>
                        <ThinkingSelect
                          id={`${rowId}-thinking`}
                          label={`${model.name} default thinking`}
                          value={value.modelThinking[provider]?.[model.id] ?? ""}
                          disabled={busy}
                          defaultLabel={providerThinkingLabel ? `Default (${providerThinkingLabel})` : "Default"}
                          onChange={(level) => setModelThinking(provider, model.id, level)}
                        />
                      </li>
                    );
                  })}
                </ul>
                {providerRows.length === 0 ? (
                  <p id="agent-settings-provider-models-empty" className="px-2.5 py-3 text-xs text-zinc-500">
                    {modelsLoading || probing.includes(provider) ? "Loading models…" : "This agent has not reported its models yet. Refresh asks it again."}
                  </p>
                ) : null}
                {providerAccessible == null ? (
                  <div id="agent-settings-provider-models-custom" className="flex items-center gap-2 border-t border-zinc-800 px-2.5 py-2">
                    <input
                      id="agent-settings-provider-models-custom-input"
                      value={customModel}
                      disabled={busy}
                      spellCheck={false}
                      aria-label="Custom model id"
                      placeholder="Custom model id"
                      onChange={(event) => setCustomModel(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        event.preventDefault();
                        addCustomModel();
                      }}
                      className={cn(inputClass, "h-7 flex-1 font-mono text-xs")}
                    />
                    <Button id="agent-settings-provider-models-custom-add" size="xs" type="button" disabled={busy || !customModel.trim()} onClick={addCustomModel}>
                      <Plus id="agent-settings-provider-models-custom-add-icon" size={12} />
                      Use as default
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              <p id="agent-settings-provider-models-none" className="px-2.5 py-3 text-xs text-zinc-500">
                No providers.
              </p>
            )}
          </div>
        </div>
        <div id="agent-settings-custom" className="mt-4 border-t border-zinc-800 pt-3">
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
        </div>
      </section>

      <section id="agent-settings-security" className={sectionClass}>
        <h3 id="agent-settings-security-heading" className={headingClass}>
          Security
        </h3>
        <div id="agent-settings-permission-block">
        <p id="agent-settings-security-hint" className="mt-1 text-xs text-zinc-500">
          The default mode covers every tool an always-ask rule does not match.
        </p>
        <p id="agent-settings-permission-mode-label" className={cn(labelClass, "mt-3")}>
          Default permission mode
        </p>
        <div id="agent-settings-permission-list" role="radiogroup" aria-labelledby="agent-settings-permission-mode-label" className="mt-1.5 flex flex-col gap-1.5">
          {AGENT_PERMISSIONS.map((item) => (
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
        <label id="agent-settings-computer-use-label" htmlFor="agent-settings-computer-use" className="mt-3 flex cursor-pointer items-start gap-2 rounded-md border border-zinc-800 px-2.5 py-2 hover:border-zinc-700">
          <input
            id="agent-settings-computer-use"
            type="checkbox"
            checked={value.computerUse !== false}
            disabled={busy}
            onChange={(event) => onChange({ computerUse: event.target.checked })}
            className="mt-0.5 size-3.5 shrink-0 accent-sky-500"
          />
          <span id="agent-settings-computer-use-text" className="flex flex-col">
            <span id="agent-settings-computer-use-title" className="text-sm text-zinc-100">
              Allow agent computer use
            </span>
            <span id="agent-settings-computer-use-hint" className="text-xs text-zinc-500">
              Expose screen capture, window management, program launching, mouse, and keyboard MCP tools (`ce-ade-computer`) to agents.
            </span>
          </span>
        </label>
        </div>
        <div id="agent-settings-security-ask" className="mt-4">
          <h4 id="agent-settings-security-ask-heading" className={headingClass}>
            Always ask
          </h4>
          <p id="agent-settings-security-ask-hint" className="mt-1 text-xs text-zinc-500">
            A checked rule denies that tool for the turn, including in Allow all, and the transcript offers Allow and retry. Allow and retry approves that one turn. acpx matches the tool name or the first word of the title, so a command that starts with doppler is caught. A doppler call later in a bash title is not caught.
          </p>
          <table id="agent-settings-security-ask-list" className="mt-3 w-full border-collapse overflow-visible text-left">
            <caption id="agent-settings-security-ask-caption" className="sr-only">
              Always ask rules
            </caption>
            <thead id="agent-settings-security-ask-head">
              <tr id="agent-settings-security-ask-header-row">
                <th id="agent-settings-security-ask-col-ask" scope="col" className="w-12 border-b border-zinc-800 px-2 py-1.5 text-left text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                  Ask
                </th>
                <th id="agent-settings-security-ask-col-rule" scope="col" className="border-b border-zinc-800 px-2 py-1.5 text-left text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                  Rule
                </th>
                <th id="agent-settings-security-ask-col-matches" scope="col" className="border-b border-zinc-800 px-2 py-1.5 text-left text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                  Matches
                </th>
              </tr>
            </thead>
            {(["secrets", "commands"] as const).map((group) => (
              <tbody id={`agent-settings-security-${group}`} key={group}>
                <tr id={`agent-settings-security-${group}-header`}>
                  <th id={`agent-settings-security-${group}-heading`} colSpan={3} scope="colgroup" className="bg-zinc-900/50 px-2 py-1 text-left text-[11px] font-medium text-zinc-400">
                    {group === "secrets" ? "Secrets" : "Commands"}
                  </th>
                </tr>
                {SECURITY_RULES.filter((rule) => rule.group === group).map((rule) => {
                  const checked = rule.tokens.some((token) => alwaysAskSet.has(token));
                  return (
                    <tr id={`agent-settings-security-rule-${rule.id}`} key={rule.id} className={cn("border-b border-zinc-800/80", checked && "bg-sky-500/10")}>
                      <td id={`agent-settings-security-rule-${rule.id}-ask`} className="px-2 py-1.5 align-middle">
                        <input
                          id={`agent-settings-security-rule-${rule.id}-input`}
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          aria-label={rule.label}
                          onChange={(event) => setAlwaysAsk(rule.tokens, event.target.checked)}
                          className="size-3.5 accent-sky-500"
                        />
                      </td>
                      <td id={`agent-settings-security-rule-${rule.id}-rule`} className="px-2 py-1.5">
                        <label id={`agent-settings-security-rule-${rule.id}-text`} htmlFor={`agent-settings-security-rule-${rule.id}-input`} className="cursor-pointer">
                          <span id={`agent-settings-security-rule-${rule.id}-title`} className="text-sm text-zinc-100">
                            {rule.label}
                          </span>
                        </label>
                      </td>
                      <td id={`agent-settings-security-rule-${rule.id}-matches`} className="px-2 py-1.5">
                        <span id={`agent-settings-security-rule-${rule.id}-hint`} className="text-xs text-zinc-500">
                          {rule.hint}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
            {customAsk.length > 0 ? (
              <tbody id="agent-settings-security-other">
                <tr id="agent-settings-security-other-header">
                  <th id="agent-settings-security-other-heading" colSpan={3} scope="colgroup" className="bg-zinc-900/50 px-2 py-1 text-left text-[11px] font-medium text-zinc-400">
                    Other
                  </th>
                </tr>
                {customAsk.map((token) => (
                  <tr id={`agent-settings-security-rule-${token}`} key={token} className="border-b border-zinc-800/80 bg-sky-500/10">
                    <td id={`agent-settings-security-rule-${token}-ask`} className="px-2 py-1.5 align-middle">
                      <input
                        id={`agent-settings-security-rule-${token}-input`}
                        type="checkbox"
                        checked
                        disabled={busy}
                        aria-label={`Always ask when ${token} is involved`}
                        onChange={() => onChange({ alwaysAsk: alwaysAsk.filter((item) => item !== token) })}
                        className="size-3.5 accent-sky-500"
                      />
                    </td>
                    <td id={`agent-settings-security-rule-${token}-rule`} className="px-2 py-1.5">
                      <label id={`agent-settings-security-rule-${token}-text`} htmlFor={`agent-settings-security-rule-${token}-input`} className="cursor-pointer">
                        <span id={`agent-settings-security-rule-${token}-title`} className="text-sm text-zinc-100">
                          Always ask when {token} is involved
                        </span>
                      </label>
                    </td>
                    <td id={`agent-settings-security-rule-${token}-matches`} className="px-2 py-1.5">
                      <span id={`agent-settings-security-rule-${token}-hint`} className="text-xs text-zinc-500">
                        Custom rule. Uncheck to remove it.
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            ) : null}
          </table>
          <div id="agent-settings-security-custom" className="mt-3 flex items-center gap-2">
            <label id="agent-settings-security-custom-label" htmlFor="agent-settings-security-custom-input" className="sr-only">
              Other command or tool name
            </label>
            <input
              id="agent-settings-security-custom-input"
              value={securityPattern}
              disabled={busy}
              spellCheck={false}
              placeholder="Other command or tool name, e.g. pulumi"
              title="Letters, numbers, dots, dashes, underscores, or plus signs"
              onChange={(event) => setSecurityPattern(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addSecurityPattern();
              }}
              className={cn(inputClass, "h-7 flex-1 font-mono text-xs")}
            />
            <Button id="agent-settings-security-custom-add" size="xs" type="button" disabled={busy || !securityTokenOk} title="Add an always-ask rule for this command or tool name" onClick={addSecurityPattern}>
              <Plus id="agent-settings-security-custom-add-icon" size={12} />
              Add
            </Button>
          </div>
        </div>
        <div id="agent-settings-policy-block">
          <label id="agent-settings-policy-label" htmlFor="agent-settings-policy" className={cn(labelClass, "mt-3")}>
            Policy JSON
          </label>
          <JsonEditor id="agent-settings-policy" value={value.policyJson} disabled={busy} placeholder={POLICY_EXAMPLE} onChange={(policyJson) => onChange({ policyJson })} />
          <p id="agent-settings-policy-hint" className="mt-1 text-[11px] text-zinc-500">
            Used by Custom policy. autoApprove, autoDeny, and escalate list tool kinds or titles; autoDeny wins over autoApprove. defaultAction (approve, deny, or escalate) covers the rest. An escalation is denied, and the transcript offers Allow and retry. Always ask rules are added to autoDeny on each prompt.
          </p>
        </div>
      </section>

      {error ? (
        <p id="agent-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
