import type { AcpToolContent } from "../../../types/agents";
import type { ToolItem } from "./stores/agents";

export function outputText(content: AcpToolContent[]) {
  return content
    .map((item) => (item.type === "content" && item.content && typeof item.content.text === "string" ? item.content.text : ""))
    .filter(Boolean)
    .join("\n");
}

export function errorText(value: unknown, depth = 0): string | null {
  if (depth > 3 || value == null) return null;
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) return value.map((entry) => errorText(entry, depth + 1)).find(Boolean) ?? null;
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["error", "message", "stderr", "detail", "reason"]) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === "object") {
      const nested = errorText(candidate, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function commandText(input: unknown) {
  const { command, cmd } = fields(input);
  return [command, cmd].find((v): v is string => typeof v === "string" && !!v.trim());
}

export function isCommand(item: ToolItem) {
  return item.toolKind === "execute" || (item.toolKind === "other" && !!commandText(item.rawInput));
}

export function commandDirectory(item: ToolItem) {
  const { cwd, workdir, working_directory, workingDirectory } = fields(item.rawInput);
  return [cwd, workdir, working_directory, workingDirectory].find((v): v is string => typeof v === "string" && !!v);
}

// Some adapters send only an exit code or directory on the final update.
export function mergeCommandDetails(previous: ToolItem, next: ToolItem): ToolItem {
  function merge(before: unknown, after: unknown) {
    if (before === after) return after;
    if (after == null) return before;
    if (!before || typeof before !== "object" || Array.isArray(before) ||
        typeof after !== "object" || Array.isArray(after)) return after;
    return { ...before, ...after };
  }
  return {
    ...next,
    rawInput: merge(previous.rawInput, next.rawInput),
    rawOutput: merge(previous.rawOutput, next.rawOutput),
    content: next.content.length ? next.content : previous.content,
  };
}

export function commandResult(item: ToolItem) {
  const raw = fields(item.rawOutput);
  const code = raw.exitCode ?? raw.exit_code ?? raw.code;
  const parts = [outputText(item.content), item.rawOutput, raw.stdout, raw.output, raw.stderr, errorText(raw.error)];
  if (item.status === "failed") parts.push(errorText(raw));
  const unique: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string" || !part.trim() || unique.some(text => text.trim() === part.trim() || text.split("\n").includes(part.trim()))) continue;
    unique.push(part);
  }
  return {
    output: unique.join("\n"),
    exitCode: typeof code === "number" || typeof code === "string" ? code : null,
  };
}

export type CommandOwner = { project: string; agent: string; session: string; title?: string | null };
export type Command = CommandOwner & {
  key: string;
  tool: ToolItem;
  startedAt: number;
  endedAt?: number;
};

export function commandKey(owner: CommandOwner, turnId: string, id: string) {
  return JSON.stringify([owner.project, owner.agent, owner.session, turnId, id]);
}
