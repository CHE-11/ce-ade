import type { AgentPermissionRequest } from "./stores/agents";

type Request = Pick<AgentPermissionRequest, "toolCall" | "prompt" | "reason" | "source">;

function inputOf(request: Request) {
  const raw = request.toolCall?.rawInput;
  return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

/** What an approval asks for. The chat and the Dashboard show the same reading of a request. */
export function permissionPreview(request: Request) {
  const call = request.toolCall;
  const raw = call?.rawInput;
  const input = inputOf(request);
  const command = input.command ?? input.cmd ?? input.script ?? input.commandLine ?? input.command_line;
  const path = input.path ?? input.file_path ?? input.filePath ?? input.directory ?? input.folder;
  const cwd = input.cwd ?? input.workdir ?? input.workingDirectory ?? input.working_directory;
  const isTask = request.source === "task";
  const execute = isTask || command != null || call?.kind === "execute";
  const kind = execute ? "execute" : call?.kind === "edit" ? "edit" : call?.kind === "read" || call?.kind === "search" ? "read" : "other";
  const question = isTask ? "Run this command in the built-in terminal?"
    : execute ? "Can I run this command?"
    : kind === "edit" ? "Can I edit this file?"
    : kind === "read" ? "Can I read this location?"
    : "Allow this action?";
  const kindLabel = isTask ? "Terminal Task"
    : execute ? "Command Execution"
    : kind === "edit" ? "File Edit"
    : kind === "read" ? "Read Access"
    : "Tool Permission";
  const value = command ?? path ?? raw;
  const detail = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value, null, 2);
  const taskName = isTask && typeof input.taskName === "string" && input.taskName.trim() ? `Task: ${input.taskName.trim()}` : undefined;
  return {
    kind,
    kindLabel,
    question,
    detail: detail || request.prompt || call?.title,
    path: typeof path === "string" ? path : undefined,
    cwd: typeof cwd === "string" ? cwd : undefined,
    reason: request.reason?.trim() || taskName || (typeof input.justification === "string" ? input.justification : call?.title),
    full: raw != null && value !== raw ? JSON.stringify(raw, null, 2) : undefined,
  } as const;
}

export type PermissionPreview = ReturnType<typeof permissionPreview>;

export type EditHunk = { removed: string; added: string };

function firstText(input: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) if (typeof input[key] === "string") return input[key];
  return null;
}

/** The text an edit removes and adds. Empty when the tool does not send both sides, so the raw request is shown instead. */
export function editHunks(request: Request): EditHunk[] {
  const input = inputOf(request);
  const read = (value: unknown): EditHunk[] => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    const added = firstText(row, ["new_string", "newString", "new_str", "newText", "content", "file_text"]);
    if (added === null) return [];
    return [{ removed: firstText(row, ["old_string", "oldString", "old_str", "oldText"]) ?? "", added }];
  };
  return Array.isArray(input.edits) ? input.edits.flatMap(read) : read(input);
}

/** True when an edit changes every match in the file, not only the one shown. */
export function editsEveryMatch(request: Request) {
  const input = inputOf(request);
  return input.replace_all === true || input.replaceAll === true;
}
