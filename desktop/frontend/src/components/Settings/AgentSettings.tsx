import { Combobox } from "@/components/Combobox";
import { setCodeMode } from "../../lib/git-client";
import { useSettings } from "../../lib/stores/settings";
import { CompletionModelSelector } from "./CompletionModelSelector";
import { ModelIgnore } from "./ModelIgnore";
import { SettingsSwitch } from "./SettingsSwitch";
import { Plus } from "lucide-react";
import { lazy, memo, Suspense, useState, type ReactNode } from "react";
import type { AgentSettings as AgentSettingsData, McpServer, ParallelChats, ThinkingMode } from "../../../../types/git";
import { normalizeAgentAlerts } from "../../lib/agent-alerts";
import { isThinkingLevel } from "../../lib/agent-models";
import { AGENT_PERMISSIONS, SECURITY_RULES, isSecurityToken, normalizeAlwaysAsk, normalizePermissionMode } from "../../lib/agent-security";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import { AgentSettingsPanel } from "./AgentSettingsPanel";
import {
  joinCommand,
  NAME_PATTERN,
  splitCommand,
  ThinkingSelect,
  type AgentSettingsDraft,
  type CustomAgentDraft,
} from "./agent-settings-shared";

export type { AgentSettingsDraft, CustomAgentDraft };
export {
  AGENT_ORDER_MIME,
  AUTH_LABELS,
  CliVersion,
  joinCommand,
  MAX_CUSTOM_AGENTS,
  NAME_PATTERN,
  renameAgentOrder,
  splitCommand,
  ThinkingSelect,
} from "./agent-settings-shared";

const JsonEditor = lazy(() => import("../Editor/JsonEditor").then(module => ({ default: module.JsonEditor })));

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

export const POLICY_EXAMPLE = `{
  "defaultAction": "escalate",
  "autoApprove": ["read", "search"],
  "autoDeny": ["delete"]
}`;

const PARALLEL_HINTS: Record<ParallelChats, string> = {
  share: "Chats run at the same time in the project folder and see each other's changes right away. Two chats can still change the same file.",
  worktree: "When another chat is editing, a new chat starts in its own Git worktree and branch. It starts from the last commit, without uncommitted changes or ignored files such as node_modules. Chats that already have messages stay where they are. Folders that are not a Git repository are shared.",
  wait: "One chat edits the project at a time. The others start when it finishes.",
};

function CodeModeSelector() {
  const mode = useSettings(s => s.agents.codeMode);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function change(next: AgentSettingsData["codeMode"]) {
    setSaving(true);
    setError("");
    try {
      await setCodeMode(next);
      useSettings.setState(s => ({ agents: { ...s.agents, codeMode: next } }));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  return <section id="agent-settings-code-mode-section" className={sectionClass}>
    <div id="agent-settings-code-mode-row" className="flex items-center justify-between gap-2 text-sm">
      <h3 id="agent-settings-code-mode-heading" className={headingClass}>
        <label id="agent-settings-code-mode-label" htmlFor="agent-settings-code-mode">Code Mode</label>
      </h3>
      <Combobox id="agent-settings-code-mode" value={mode} disabled={saving}
        onValueChange={picked => void change(picked as AgentSettingsData["codeMode"])}>
        <option value="off">Off</option><option value="readOnly">Read-only</option><option value="full">Full</option>
      </Combobox>
    </div>
    <p id="agent-settings-code-mode-hint" className="mt-1 text-xs text-zinc-400">Combine operations in compatible MCP chats. Off restores ordinary tools. Changes save immediately.</p>
    {mode !== "off" && <p id="agent-settings-code-mode-cache" className="mt-1 text-xs text-zinc-400">Use a new chat if the harness caches tools. Custom permission rules can restrict availability.</p>}
    {mode === "full" && <p id="agent-settings-code-mode-full" className="mt-1 text-xs text-zinc-400">Full mode saves local recovery data. Scoped commits skip Git hooks.</p>}
    {error && <p id="agent-settings-code-mode-error" role="alert">{error}</p>}
  </section>;
}

export function agentDraftFrom(settings: AgentSettingsData): AgentSettingsDraft {
  return {
    ...settings,
    modelIgnore: settings.modelIgnore ?? "",
    presets: (settings.presets ?? []).map(preset => ({ ...preset })),
    permissionMode: normalizePermissionMode(settings.permissionMode),
    codeMode: settings.codeMode,
    computerUse: settings.computerUse !== false,
    permissionAllow: Array.isArray(settings.permissionAllow) ? settings.permissionAllow.map((rule) => ({ ...rule })) : [],
    alerts: normalizeAgentAlerts(settings.alerts),
    alwaysAsk: normalizeAlwaysAsk(settings.alwaysAsk),
    models: { ...settings.models },
    thinking: { ...(settings.thinking ?? {}) },
    hiddenModels: Object.fromEntries(Object.entries(settings.hiddenModels ?? {}).map(([agent, ids]) => [agent, [...ids]])),
    modelFast: structuredClone(settings.modelFast ?? {}),
    modelThinking: Object.fromEntries(Object.entries(settings.modelThinking ?? {}).map(([agent, levels]) => [agent, { ...levels }])),
    enabledAgents: settings.enabledAgents ? [...settings.enabledAgents] : null,
    agentOrder: [...(settings.agentOrder ?? [])],
    customAgents: settings.customAgents.map((agent, index) => ({ key: `custom-${index}-${agent.name}`, name: agent.name, label: agent.label, command: joinCommand(agent.argv) })),
  };
}

/** Checks the draft and turns it back into settings. Returns an error message for the first problem found. */
export function agentSettingsFromDraft(draft: AgentSettingsDraft, builtins: readonly string[], mcpServers: McpServer[]): { settings: AgentSettingsData } | { error: string } {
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
  // The local runtime may list fewer providers than another machine.
  const known = new Set([...builtins, ...names, draft.defaultAgent, ...Object.keys(draft.models),
    ...Object.keys(draft.thinking ?? {}), ...Object.keys(draft.hiddenModels ?? {}),
    ...Object.keys(draft.modelThinking ?? {}), ...(draft.enabledAgents ?? [])].filter(Boolean));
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
  return { settings: { defaultAgent, permissionMode: normalizePermissionMode(draft.permissionMode), policyJson, alwaysAsk: normalizeAlwaysAsk(draft.alwaysAsk), timeoutSecs, codexIdleSecs: draft.codexIdleSecs ?? 30, cacheChatPages: draft.cacheChatPages === true,
    suggestWorktreeNames: draft.suggestWorktreeNames === true,
    keepRunning: draft.keepRunning !== false,
    worktreeNameModel: draft.worktreeNameModel?.trim() ?? "",
    parallelChats: draft.parallelChats ?? "share",
    approvalAskModel: draft.approvalAskModel?.trim() ?? "",
    approvalAskThinking: isThinkingLevel(draft.approvalAskThinking ?? "") ? draft.approvalAskThinking : "",
    modelIgnore: draft.modelIgnore,
    presets: draft.presets,
    workModes: draft.workModes,
    models, thinking, hiddenModels, modelThinking, modelFast: draft.modelFast, enabledAgents, agentOrder, autoContinue: draft.autoContinue === true, customAgents, mcpServers, alerts: normalizeAgentAlerts(draft.alerts), codeMode: draft.codeMode, chatRuntime: draft.chatRuntime, computerUse: draft.computerUse !== false, permissionAllow: Array.isArray(draft.permissionAllow) ? draft.permissionAllow.filter((rule) => rule && typeof rule.key === "string" && rule.key.trim()) : [] } };
}

type AgentSettingsProps = {
  headerActions: HTMLDivElement | null;
  runSettings: ReactNode;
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

export const AgentSettings = memo(function AgentSettings({ headerActions, runSettings, busy, value, error, onChange, onSubmit }: AgentSettingsProps) {
  const [securityPattern, setSecurityPattern] = useState("");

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

  return (
    <div
      id="settings-panel-agents"
      role="tabpanel"
      aria-labelledby="settings-tab-agents"
      className="mt-4 flex flex-col gap-3"
    >
      <AgentSettingsPanel
        headerActions={headerActions}
        embedded
        busy={busy}
        value={value}
        error={null}
        onChange={onChange}
        onSubmit={onSubmit}
      />

      <ModelIgnore id="agent-settings-model-ignore" scope="coding agents" value={value.modelIgnore} busy={busy}
        onChange={modelIgnore => onChange({ modelIgnore })} />

      <CodeModeSelector />

      <section id="agent-settings-auto-continue-section" className={sectionClass}>
        <h3 id="agent-settings-auto-continue-heading" className={headingClass}>
          Auto continue
        </h3>
        <label id="agent-settings-auto-continue-label" htmlFor="agent-settings-auto-continue" className="mt-3 flex cursor-pointer items-start gap-2 rounded-md border border-zinc-800 px-2.5 py-2 hover:border-zinc-700">
          <SettingsSwitch
            id="agent-settings-auto-continue"
            checked={value.autoContinue === true}
            disabled={busy}
            onChange={(event) => onChange({ autoContinue: event.target.checked })}
            className="mt-0.5"
          />
          <span id="agent-settings-auto-continue-text" className="flex flex-col">
            <span id="agent-settings-auto-continue-title" className="text-sm text-zinc-100">
              Continue when a harness reaches its usage limit
            </span>
            <span id="agent-settings-auto-continue-hint" className="text-xs text-zinc-500">
              The chat moves to the next enabled harness in the order above and uses its default model and thinking level in Agent mode.
            </span>
          </span>
        </label>
      </section>

      {runSettings}

      <section id="agent-settings-parallel" className={sectionClass}>
        <div id="agent-settings-parallel-row" className="flex items-center justify-between gap-2 text-sm">
          <h3 id="agent-settings-parallel-heading" className={headingClass}>
            <label id="agent-settings-parallel-label" htmlFor="agent-settings-parallel-chats">Parallel chats</label>
          </h3>
          <Combobox id="agent-settings-parallel-chats" value={value.parallelChats ?? "share"} disabled={busy}
            onValueChange={picked => onChange({ parallelChats: picked as ParallelChats })}>
            <option value="share">Share the project folder</option>
            <option value="worktree">New worktree for new chats</option>
            <option value="wait">Wait for the other chat</option>
          </Combobox>
        </div>
        <p id="agent-settings-parallel-hint" className="mt-1 text-xs text-zinc-400">{PARALLEL_HINTS[value.parallelChats ?? "share"]}</p>
        {value.parallelChats === "worktree" && <p id="agent-settings-parallel-names" className="mt-1 text-xs text-zinc-400">
          {value.worktreeNameModel ? "The model under Worktree names picks the branch name, so Vercel AI Gateway receives up to 4,000 characters of the prompt. Charges may apply."
            : "The first words of the prompt become the branch name. Choose a model under Worktree names for better ones."}
        </p>}
      </section>

      <section id="agent-settings-worktree" className={sectionClass}>
        <h3 id="agent-settings-worktree-heading" className={headingClass}>Worktree names</h3>
        <label id="agent-settings-worktree-label" htmlFor="agent-settings-worktree-enabled" className="mt-3 flex cursor-pointer items-start gap-2">
          <SettingsSwitch id="agent-settings-worktree-enabled" className="mt-0.5" disabled={busy}
            checked={value.suggestWorktreeNames === true}
            onChange={event => onChange({ suggestWorktreeNames: event.target.checked })} />
          <span id="agent-settings-worktree-text" className="flex flex-col gap-1">
            <span id="agent-settings-worktree-title" className="text-sm text-zinc-100">Suggest branch and folder names</span>
            <span id="agent-settings-worktree-hint" className="text-xs text-zinc-400">
              Opening Create worktree sends up to 4,000 characters of your chat draft to Vercel AI Gateway using the key in AI Chat settings. You can edit both names before creating. Charges may apply.
            </span>
          </span>
        </label>
        <p id="agent-settings-worktree-send" className="mt-2 text-xs text-zinc-400">
          Create Worktree (AI Generated Name) uses the model below even when suggestions are off.
          On Send, Vercel AI Gateway receives up to 4,000 characters of your prompt. Charges may apply.
        </p>
        <div id="agent-settings-worktree-model-field" className="mt-3 min-w-0">
          <CompletionModelSelector id="agent-settings-worktree-model" dense disabled={busy}
            emptyLabel="Choose a model for worktree names" value={value.worktreeNameModel ?? ""}
            onChange={worktreeNameModel => onChange({ worktreeNameModel })} />
        </div>
      </section>

      <section id="agent-settings-approval-ask" className={sectionClass}>
        <h3 id="agent-settings-approval-ask-heading" className={headingClass}>Approval Ask AI</h3>
        <p id="agent-settings-approval-ask-hint" className="mt-1 text-xs text-zinc-400">
          Ask AI on an agent approval sends the full command, and any local scripts it calls, to Vercel AI Gateway using the key in AI Chat settings. Charges may apply.
        </p>
        <div id="agent-settings-approval-ask-fields" className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <div id="agent-settings-approval-ask-model-field" className="min-w-0">
            <label id="agent-settings-approval-ask-model-label" htmlFor="agent-settings-approval-ask-model" className={labelClass}>Default model</label>
            <CompletionModelSelector id="agent-settings-approval-ask-model" dense disabled={busy}
              emptyLabel="Choose a model for approval reviews" value={value.approvalAskModel ?? ""}
              onChange={approvalAskModel => onChange({ approvalAskModel })} />
          </div>
          <div id="agent-settings-approval-ask-thinking-field">
            <label id="agent-settings-approval-ask-thinking-label" htmlFor="agent-settings-approval-ask-thinking" className={labelClass}>Default thinking</label>
            <ThinkingSelect id="agent-settings-approval-ask-thinking" label="Default thinking" disabled={busy}
              value={value.approvalAskThinking ?? ""} defaultLabel="Model default"
              onChange={approvalAskThinking => onChange({ approvalAskThinking: isThinkingLevel(approvalAskThinking) ? approvalAskThinking : "" })} />
          </div>
        </div>
      </section>

      <section id="agent-settings-computer-use-section" className={sectionClass}>
        <h3 id="agent-settings-computer-use-heading" className={headingClass}>
          Computer use
        </h3>
        <label id="agent-settings-computer-use-label" htmlFor="agent-settings-computer-use" className="mt-3 flex cursor-pointer items-start gap-2 rounded-md border border-zinc-800 px-2.5 py-2 hover:border-zinc-700">
          <SettingsSwitch
            id="agent-settings-computer-use"
            checked={value.computerUse !== false}
            disabled={busy}
            onChange={(event) => onChange({ computerUse: event.target.checked })}
            className="mt-0.5"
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
        </div>
        <div id="agent-settings-security-ask" className="mt-4">
          <h4 id="agent-settings-security-ask-heading" className={headingClass}>
            Always ask
          </h4>
          <p id="agent-settings-security-ask-hint" className="mt-1 text-xs text-zinc-500">
            A checked rule denies that tool for the turn, including in Allow all, and the transcript offers Allow and retry. Allow and retry approves that one turn. ce-ade matches the tool name or the first word of the title, so a command that starts with doppler is caught. A doppler call later in a bash title is not caught.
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
                        <SettingsSwitch
                          id={`agent-settings-security-rule-${rule.id}-input`}
                          checked={checked}
                          disabled={busy}
                          aria-label={rule.label}
                          onChange={(event) => setAlwaysAsk(rule.tokens, event.target.checked)}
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
                      <SettingsSwitch
                        id={`agent-settings-security-rule-${token}-input`}
                        checked
                        disabled={busy}
                        aria-label={`Always ask when ${token} is involved`}
                        onChange={() => onChange({ alwaysAsk: alwaysAsk.filter((item) => item !== token) })}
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
        <div id="agent-settings-permission-allow" className="mt-4">
          <h4 id="agent-settings-permission-allow-heading" className={headingClass}>
            Always allowed
          </h4>
          <p id="agent-settings-permission-allow-hint" className="mt-1 text-xs text-zinc-500">
            Commands and tools allowed for every project. Remove one to ask again.
          </p>
          {(value.permissionAllow ?? []).length === 0 ? (
            <p id="agent-settings-permission-allow-empty" className="mt-2 text-xs text-zinc-500">
              No saved permissions for every project.
            </p>
          ) : (
            <ul id="agent-settings-permission-allow-list" className="mt-2 flex flex-col gap-1">
              {(value.permissionAllow ?? []).map((rule, index) => (
                <li id={`agent-settings-permission-allow-${index}`} key={rule.key} className="flex items-center gap-2 rounded-md border border-zinc-800 px-2 py-1.5">
                  <span id={`agent-settings-permission-allow-${index}-label`} className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200" title={rule.label || rule.key}>
                    {rule.label || rule.key}
                  </span>
                  <Button
                    id={`agent-settings-permission-allow-${index}-remove`}
                    size="xs"
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => onChange({ permissionAllow: (value.permissionAllow ?? []).filter((item) => item.key !== rule.key) })}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div id="agent-settings-policy-block">
          <label id="agent-settings-policy-label" htmlFor="agent-settings-policy" className={cn(labelClass, "mt-3")}>
            Policy JSON
          </label>
          <Suspense fallback={<div id="agent-policy-loading" role="status" className="p-2 text-sm">Loading editor…</div>}>
            <JsonEditor id="agent-settings-policy" value={value.policyJson} disabled={busy} placeholder={POLICY_EXAMPLE} onChange={(policyJson) => onChange({ policyJson })} />
          </Suspense>
          <p id="agent-settings-policy-hint" className="mt-1 text-[11px] text-zinc-500">
            Custom Policy respects Read toggles. Installs, credentials and environment access are restricted. Harness isolation is incomplete. autoApprove, autoDeny, and escalate list tool kinds or titles; autoDeny wins over autoApprove. defaultAction (approve, deny, or escalate) covers the rest. An escalation is denied, and the transcript offers Allow and retry. Always ask rules are added to autoDeny on each prompt.
          </p>
        </div>
      </section>

      {error ? (
        <p id="agent-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});
