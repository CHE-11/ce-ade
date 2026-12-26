import { Combobox } from "@/components/Combobox";
import type { AgentAuthState, AgentCliStatus, AgentSettings as AgentSettingsData, ThinkingMode } from "../../../../types/git";
import { THINKING_LEVELS } from "../../lib/agent-models";

export type CustomAgentDraft = { key: string; name: string; label: string; command: string };
export type AgentSettingsDraft = Omit<AgentSettingsData, "customAgents"> & { customAgents: CustomAgentDraft[] };

/** Replaces `previous` with `nextName`, dropping the old name when the new one is blank. */
export function renameAgentOrder(order: readonly string[], previous: string, nextName: string) {
  if (!previous || previous === nextName) return [...order];
  const renamed: string[] = [];
  for (const name of order) {
    if (name === nextName) continue;
    const next = name === previous ? nextName : name;
    if (next && !renamed.includes(next)) renamed.push(next);
  }
  return renamed;
}

export const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const AGENT_ORDER_MIME = "application/x-ce-ade-agent-order";
export const MAX_CUSTOM_AGENTS = 20;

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

export function CliVersion({ id, status }: { id: string; status?: AgentCliStatus }) {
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

export const AUTH_LABELS: Record<AgentAuthState, string> = {
  signedIn: "Signed in",
  signedOut: "Not signed in",
  missing: "CLI not found",
  unknown: "Can't confirm",
};

type ThinkingSelectProps = {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  defaultLabel: string;
  offered?: readonly string[] | null;
  className?: string;
  onChange: (level: string) => void;
};

export function ThinkingSelect({ id, label, value, disabled, defaultLabel, offered, className, onChange }: ThinkingSelectProps) {
  return (
    <Combobox id={id} aria-label={label} value={value} disabled={disabled} className={className} onValueChange={onChange}>
      <option id={`${id}-default`} value="">
        {defaultLabel}
      </option>
      {THINKING_LEVELS.map((level) => (
        <option id={`${id}-${level.id}`} key={level.id} value={level.id} disabled={offered != null && !offered.includes(level.id)}>
          {level.label}
        </option>
      ))}
    </Combobox>
  );
}

export type { ThinkingMode };
