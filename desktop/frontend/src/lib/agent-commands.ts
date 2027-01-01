import type { AcpToolContent } from "../../../types/agents";
import type { AgentPermissionRequest, ToolItem } from "./stores/agents";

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

// Display only. Keep quoted arguments, nested expressions and existing line breaks intact.
export function formatCommandPreview(source: string) {
  if (!source.includes(";")) return source;
  let quote = "";
  let depth = 0;
  let start = 0;
  const lines: string[] = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote !== "'" && (ch === "`" || ch === "\\")) {
      i++;
    } else if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "#" && (!i || /\s/.test(source[i - 1]))) {
      const end = source.indexOf("\n", i);
      if (end < 0) break;
      i = end;
    } else if ("([{".includes(ch)) {
      depth++;
    } else if (")]}".includes(ch)) {
      depth = Math.max(0, depth - 1);
    } else if (ch === ";" && !depth && source[i - 1] !== ";") {
      let next = i + 1;
      while (source[next] === " " || source[next] === "\t") next++;
      if (next >= source.length || ";\r\n#".includes(source[next])) continue;
      lines.push(source.slice(start, i + 1));
      start = next;
    }
  }
  return [...lines, source.slice(start)].join("\n");
}

function inputFields(value: unknown) {
  if (typeof value === "string" && value.trimStart().startsWith("{")) {
    try { return fields(JSON.parse(value)); } catch { /* Partial streamed input */ }
  }
  return fields(value);
}

function firstText(...values: unknown[]) {
  return values.find((value): value is string => typeof value === "string" && !!value.trim());
}

const taskLabels: Record<string, string> = {
  run_task: "Run task", task_status: "Check task", task_log: "Read task log",
  stop_task: "Stop task", close_task: "Close task",
};

function taskAction(item: ToolItem, input: Record<string, unknown>) {
  for (const value of [item.title, input.tool, input.toolName, input.name]) {
    if (typeof value !== "string") continue;
    const action = value.trim().toLowerCase().split(/__|[.:/]/).pop();
    if (action && Object.hasOwn(taskLabels, action)) return action;
  }
}

export function commandDetails(item: ToolItem) {
  const input = inputFields(item.rawInput);
  const args = inputFields(input.arguments ?? input.args ?? input.input ?? input.params ?? input);
  const command = commandText(args) ?? commandText(input);
  const purpose = firstText(args.justification, args.description, args.reason, input.justification);
  const action = taskAction(item, input);
  const name = action && firstText(args.name, args.taskName, fields(item.rawOutput).name);
  const task = action && name && name !== item.title && name !== action
    ? `${taskLabels[action]} ${name}${typeof args.runId === "number" ? ` (#${args.runId})` : ""}`
    : undefined;
  const summary = task ?? command ?? purpose ?? item.title;
  return { summary, command, purpose, args };
}

export function isCommand(item: ToolItem) {
  return item.toolKind === "execute" || (item.toolKind === "other" &&
    (!!commandText(item.rawInput) || taskAction(item, inputFields(item.rawInput)) === "run_task"));
}

export function isRunTask(item: ToolItem) {
  return taskAction(item, inputFields(item.rawInput)) === "run_task";
}

export function matchesLiveRun(command: Command, runId: number | null,
  run?: { generation: number; running: boolean; stopped: boolean; startedAtMs: number | null }) {
  // Run IDs restart with the app, while command history survives restarts.
  return !!run && run.running && !run.stopped && runId != null && runId > 0 &&
    run.generation === runId && run.startedAtMs != null &&
    run.startedAtMs >= command.startedAt && run.startedAtMs <= (command.endedAt ?? Date.now());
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
  awaitingApproval?: boolean;
};

export function matchesCommandApproval(tool: ToolItem, request: AgentPermissionRequest) {
  if (request.turnId !== tool.turnId || !request.toolCall) return false;
  const { toolCallId, rawInput } = request.toolCall;
  if (toolCallId) return toolCallId === tool.id;
  const input = inputFields(rawInput);
  const { command, args } = commandDetails(tool);
  if (request.source === "task" && input.taskName && taskAction(tool, inputFields(tool.rawInput)) === "run_task") {
    return input.taskName === (args.name ?? args.taskName);
  }
  return !!command && command === commandText(input);
}

export function uniqueApproval(command: Command, running: Command[], requests: AgentPermissionRequest[]) {
  const matches = requests.filter(request => matchesCommandApproval(command.tool, request));
  if (matches.length !== 1 || running.some(row => row.key !== command.key && matchesCommandApproval(row.tool, matches[0]))) return null;
  return matches[0];
}

export function commandStatus(command: Command) {
  return command.awaitingApproval ? "approval" : command.tool.status;
}

export function commandStatusLabel(status: string) {
  if (status === "approval") return "Awaiting approval";
  if (status === "in_progress") return "Running";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function commandKey(owner: CommandOwner, turnId: string, id: string) {
  return JSON.stringify([owner.project, owner.agent, owner.session, turnId, id]);
}

export type CommandSelection = { keys: Set<string>; anchor: string | null };

export function selectCommand(rows: Command[], current: CommandSelection, key: string, range: boolean, additive: boolean) {
  const start = range ? rows.findIndex(row => row.key === current.anchor) : -1;
  if (start >= 0) {
    const end = rows.findIndex(row => row.key === key);
    const keys = new Set(additive ? current.keys : []);
    for (const row of rows.slice(Math.min(start, end), Math.max(start, end) + 1)) keys.add(row.key);
    return { keys, anchor: current.anchor };
  }
  const keys = new Set(current.keys);
  if (!keys.delete(key)) keys.add(key);
  return { keys, anchor: key };
}

export function commandClipboard(rows: Command[], withOutput: boolean) {
  return rows.map(({ tool }) => {
    const { command, summary } = commandDetails(tool);
    const text = command ?? summary;
    if (!withOutput) return text;
    const { output } = commandResult(tool);
    return [text, output].filter(Boolean).join("\n");
  }).join(withOutput ? "\n\n" : "\n");
}
