import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { AgentPermissionMode, AgentSettings } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { useAgents } from "../../../lib/stores/agents";
import { Button } from "../../Button";
import { JsonEditor } from "../../Editor/JsonEditor";

export type CustomAgentDraft = { key: string; name: string; label: string; command: string };
export type AgentSettingsDraft = Omit<AgentSettings, "customAgents"> & { customAgents: CustomAgentDraft[] };

const FALLBACK_AGENTS = ["codex", "claude", "gemini"];
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,39}$/;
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

function joinCommand(argv: string[]) {
  return argv.map((part) => (/[\s"']/.test(part) || part === "" ? `"${part.replaceAll('"', "'")}"` : part)).join(" ");
}

export function agentDraftFrom(settings: AgentSettings): AgentSettingsDraft {
  return {
    ...settings,
    models: { ...settings.models },
    customAgents: settings.customAgents.map((agent, index) => ({ key: `custom-${index}-${agent.name}`, name: agent.name, label: agent.label, command: joinCommand(agent.argv) })),
  };
}

/** Checks the draft and turns it back into settings. Returns an error message for the first problem found. */
export function agentSettingsFromDraft(draft: AgentSettingsDraft, builtins: readonly string[]): { settings: AgentSettings } | { error: string } {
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
  const timeoutSecs = Math.max(0, Math.min(24 * 60 * 60, Math.round(draft.timeoutSecs || 0)));
  const defaultAgent = known.has(draft.defaultAgent) ? draft.defaultAgent : builtins[0] ?? "codex";
  return { settings: { defaultAgent, permissionMode: draft.permissionMode, policyJson, timeoutSecs, models, customAgents } };
}

type AgentSettingsTabProps = {
  busy: boolean;
  value: AgentSettingsDraft;
  error: string | null;
  onChange: (patch: Partial<AgentSettingsDraft>) => void;
  onSubmit: () => void;
};

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const labelClass = "mb-1 block text-xs text-zinc-400";
const sectionClass = "rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3";
const headingClass = "text-[11px] font-semibold tracking-wide text-zinc-500 uppercase";

export function AgentSettingsTab({ busy, value, error, onChange, onSubmit }: AgentSettingsTabProps) {
  const runtime = useAgents((state) => state.runtime);
  const runtimeLoading = useAgents((state) => state.runtimeLoading);
  const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : FALLBACK_AGENTS;
  const customNames = value.customAgents.map((agent) => agent.name.trim().toLowerCase()).filter(Boolean);
  const agents = [...new Set([...builtins, ...customNames])];

  const updateCustom = (key: string, patch: Partial<CustomAgentDraft>) => {
    onChange({ customAgents: value.customAgents.map((agent) => (agent.key === key ? { ...agent, ...patch } : agent)) });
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
              {(agents.includes(value.defaultAgent) ? agents : [value.defaultAgent, ...agents]).map((agent) => (
                <option id={`agent-settings-default-${agent}`} key={agent} value={agent}>
                  {value.customAgents.find((custom) => custom.name.trim().toLowerCase() === agent)?.label.trim() || agent}
                </option>
              ))}
            </select>
          </div>
          <div id="agent-settings-timeout-field">
            <label id="agent-settings-timeout-label" htmlFor="agent-settings-timeout" className={labelClass}>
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
            <p id="agent-settings-timeout-hint" className="mt-1 text-[11px] text-zinc-500">
              Zero lets a turn run until the agent finishes.
            </p>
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

      <section id="agent-settings-models" className={sectionClass}>
        <h3 id="agent-settings-models-heading" className={headingClass}>
          Models
        </h3>
        <p id="agent-settings-models-hint" className="mt-1 text-xs text-zinc-500">
          A model id per agent, such as gpt-5 or sonnet. Leave blank for the agent's default.
        </p>
        <div id="agent-settings-models-grid" className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {agents.map((agent) => (
            <div id={`agent-settings-model-${agent}-field`} key={agent} className="flex items-center gap-2">
              <label id={`agent-settings-model-${agent}-label`} htmlFor={`agent-settings-model-${agent}`} className="w-20 shrink-0 truncate text-xs text-zinc-400">
                {agent}
              </label>
              <input
                id={`agent-settings-model-${agent}`}
                value={value.models[agent] ?? ""}
                disabled={busy}
                spellCheck={false}
                placeholder="Default"
                onChange={(event) => onChange({ models: { ...value.models, [agent]: event.target.value } })}
                className={inputClass}
              />
            </div>
          ))}
        </div>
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
                  onClick={() => onChange({ customAgents: value.customAgents.filter((item) => item.key !== agent.key) })}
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
