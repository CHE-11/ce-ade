import type { AgentPermissionMode } from "../../../types/git";

export type AgentPermissionOption = {
  mode: AgentPermissionMode;
  label: string;
  hint: string;
  color: string;
};

export const AGENT_PERMISSIONS: readonly AgentPermissionOption[] = [
  {
    mode: "read-project-strict",
    label: "Read this Project, Don't Ask for Other",
    hint: "Reads and searches inside this project run automatically. Everything else is denied without asking.",
    color: "text-emerald-400",
  },
  {
    mode: "read-project-ask",
    label: "Read this Project, Allow Asking for Others",
    hint: "Reads and searches inside this project run automatically. Edits, commands, or access outside this project ask first.",
    color: "text-sky-400",
  },
  {
    mode: "edit-project-ask",
    label: "Read and Edit this Project, Allow Asking for Others",
    hint: "Reads, searches, and edits inside this project run automatically. Commands or access outside this project ask first.",
    color: "text-amber-400",
  },
  {
    mode: "read-anywhere-edit-project",
    label: "Allow Reading Anywhere, Only Edit This Project",
    hint: "Can read files anywhere on this computer, but may only edit files inside this project.",
    color: "text-orange-400",
  },
  {
    mode: "full-access",
    label: "Full Access to Read and Write on This Computer",
    hint: "Full read, write, command, and computer access across this computer. Always ask rules in Agent settings still apply.",
    color: "text-red-400",
  },
  {
    mode: "policy",
    label: "Custom policy",
    hint: "Uses the JSON policy from Agent settings. Always ask rules still apply.",
    color: "text-violet-300",
  },
];

const PERMISSION_MODE_SET = new Set<string>(AGENT_PERMISSIONS.map((item) => item.mode));

export function normalizePermissionMode(mode: string | null | undefined): AgentPermissionMode {
  switch (mode) {
    case "deny-all":
      return "read-project-strict";
    case "approve-reads":
      return "read-project-ask";
    case "approve-all":
      return "full-access";
    default:
      return mode && PERMISSION_MODE_SET.has(mode) ? (mode as AgentPermissionMode) : "read-project-ask";
  }
}

/** A command or tool name that can be denied even when the permission mode would allow it. */
export type SecurityRule = {
  id: string;
  /** Matched against the tool name or the first word of the tool title. */
  tokens: readonly string[];
  label: string;
  hint: string;
  group: "secrets" | "commands";
  /** On when an older settings file has no `alwaysAsk` list. */
  defaultOn: boolean;
};

/**
 * Built-in always-ask rules.
 * Default-on tokens must match `default_always_ask` in `src-tauri/src/app_settings.rs`.
 */
export const SECURITY_RULES: readonly SecurityRule[] = [
  { id: "doppler", tokens: ["doppler"], label: "Always ask when doppler is involved", hint: "Secret manager CLI.", group: "secrets", defaultOn: true },
  { id: "op", tokens: ["op"], label: "Always ask when 1Password is involved", hint: "The op command.", group: "secrets", defaultOn: true },
  { id: "vault", tokens: ["vault"], label: "Always ask when Vault is involved", hint: "HashiCorp Vault CLI.", group: "secrets", defaultOn: true },
  { id: "sops", tokens: ["sops"], label: "Always ask when sops is involved", hint: "File encryption CLI.", group: "secrets", defaultOn: true },
  { id: "sudo", tokens: ["sudo"], label: "Always ask when sudo is involved", hint: "Commands that start with sudo.", group: "commands", defaultOn: true },
  { id: "ssh", tokens: ["ssh", "scp", "sftp"], label: "Always ask when ssh is involved", hint: "ssh, scp, and sftp.", group: "commands", defaultOn: false },
  { id: "aws", tokens: ["aws"], label: "Always ask when the AWS CLI is involved", hint: "The aws command.", group: "commands", defaultOn: false },
  { id: "gcloud", tokens: ["gcloud"], label: "Always ask when gcloud is involved", hint: "Google Cloud CLI.", group: "commands", defaultOn: false },
  { id: "az", tokens: ["az"], label: "Always ask when the Azure CLI is involved", hint: "The az command.", group: "commands", defaultOn: false },
  { id: "kubectl", tokens: ["kubectl"], label: "Always ask when kubectl is involved", hint: "Kubernetes CLI.", group: "commands", defaultOn: false },
  { id: "docker", tokens: ["docker"], label: "Always ask when docker is involved", hint: "The docker command.", group: "commands", defaultOn: false },
  { id: "gh", tokens: ["gh"], label: "Always ask when the GitHub CLI is involved", hint: "The gh command.", group: "commands", defaultOn: false },
  {
    id: "shell",
    tokens: ["execute", "bash", "shell"],
    label: "Always ask before a shell command",
    hint: "Tools whose kind is execute, or a title that starts with bash or shell.",
    group: "commands",
    defaultOn: false,
  },
  {
    id: "computer",
    tokens: ["ce-ade-computer", "launch_program", "mouse_click", "mouse_drag", "keyboard_type", "keyboard_press"],
    label: "Always ask when computer use is involved",
    hint: "Desktop control tools (launch apps, click, drag, type).",
    group: "commands",
    defaultOn: false,
  },
];

/** Tokens applied when ce-ade.json has no alwaysAsk. Keep in sync with default_always_ask in app_settings.rs. */
export const DEFAULT_ALWAYS_ASK: readonly string[] = SECURITY_RULES.filter((rule) => rule.defaultOn).flatMap((rule) => [...rule.tokens]);

// Built-in command approvals still apply to all agents. Draft integration only writes reviewed files.
export function allowsSwarmDrafts(settings: { permissionMode: string; alwaysAsk: string[] }) {
  return ["edit-project-ask", "read-anywhere-edit-project", "full-access"].includes(settings.permissionMode)
    && settings.alwaysAsk.every(token => DEFAULT_ALWAYS_ASK.includes(token));
}

const TOKEN_PATTERN = /^[a-z0-9][a-z0-9._+\-]{0,63}$/;
const MAX_ALWAYS_ASK = 40;

/** A command or tool name acpx can match: letters, numbers, and . _ + -. */
export function isSecurityToken(value: string) {
  return TOKEN_PATTERN.test(value);
}

/**
 * Cleans a saved always-ask list.
 * `null` and `undefined` mean the key was missing, so the defaults apply. An empty list stays empty.
 */
export function normalizeAlwaysAsk(patterns: readonly string[] | null | undefined) {
  if (patterns == null) return [...DEFAULT_ALWAYS_ASK];
  const kept: string[] = [];
  for (const pattern of patterns) {
    const token = pattern.trim().toLowerCase();
    if (!isSecurityToken(token) || kept.includes(token)) continue;
    kept.push(token);
    if (kept.length >= MAX_ALWAYS_ASK) break;
  }
  return kept;
}
