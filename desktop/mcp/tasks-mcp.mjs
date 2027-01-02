// Stdio MCP generated from a project's .ce-ade/tasks.yml.
// The running ce-ade process owns the tasks. This process only forwards tool calls.

import { readFileSync } from "node:fs";

const bridgePath = process.env.CE_ADE_TASKS_BRIDGE ?? "";
const project = process.env.CE_ADE_PROJECT ?? "";

const INSTRUCTIONS = `This project keeps ce-ade settings in a .ce-ade folder at the project root:
- .ce-ade/tasks.yml: named shell tasks. These tools run, stop, and read them.
- .ce-ade/mcp.json: MCP servers for this project, as { "mcpServers": { "<name>": { "command", "args", "env" } or { "url", "headers" } } }.
- .ce-ade/rules/*.mdc: rules sent ahead of every prompt.
Use list_tasks, then run_task, instead of starting the same command in a shell. run_task waits up to 20 seconds for completion or background readiness. A running or starting result is not completion: call task_status with name, runId, and waitSeconds: 20 until it completes, fails, is cancelled, or a concrete blocker prevents further waiting. Read task_log after completion before reporting the outcome. An empty log or null exitCode is not success. If runId changes, report that the original run was replaced. Keep the user informed during long waits. A task such as "Run Dev" starts the development server; leave it running after readiness.
Attach with run_task before using an existing service. Inspect task_status and task_log before cleanup. Respect shared and required services. Use exact name and runId with stop_task to keep output or close_task to stop and dismiss a tab. Verify status afterward.
To add or change a task, edit .ce-ade/tasks.yml yourself. Its keys follow VS Code tasks.json; call tasks_schema for the full reference before writing one. ce-ade reloads the file when it is saved. After editing, call list_tasks: its "warnings" list names keys or dependencies that were ignored, so fix those. Use run_task with command for a visible temporary task without editing the file.`;

const SCHEMA = `.ce-ade/tasks.yml is a YAML map. Each key is a task name (up to 40 tasks, names compared without case).
The value is a command string, or a map with these keys (all optional except that a task needs command or dependsOn):

command: shell command. Several lines allowed. Runs in PowerShell on Windows, the login shell elsewhere.
args: list of extra arguments added after command. Arguments with spaces are quoted.
color: hex dot color, #rgb, #rrggbb or #rrggbbaa. Default #8fbce1.
detail: short description shown under the name.
group: kind such as build or test, or { kind: build, isDefault: true }. The panel lists tasks under one heading per kind.
showInPanel: false keeps it out of the Tasks panel. It can still run as a dependency; true or omitted shows it.
showInStatusBar: false keeps it off the status bar (aliases: show_in_taskbar, showInTaskbar, statusBar, options.statusbar.hide).
dependsOn: task name or list of names that run first.
dependsOrder: parallel (default, start all at once) or sequence (one after another; a failure stops the chain).
isBackground: true for long-running tasks such as dev servers. Dependents wait until it is ready, not until it exits.
readyPattern: regex. A task is ready once a line of its output matches. Also read from problemMatcher.background.endsPattern.
mcpServer: MCP server name this task starts. startsMcp: true marks the task as the one that starts the project's local MCP. mcp is an alias.
options.cwd: working directory. Relative paths start at the project folder.
options.env: map of environment variables.
presentation.group: tasks with the same group open side by side in one split terminal. Parallel dependencies share a group automatically.
presentation.reveal: select the task tab in a visible Terminal always (default), on failure (silent), or never.
presentation.focus: true requests tab selection in a visible Terminal even when reveal is not always.
presentation.close: true closes the terminal when the task exits with code 0.
windows / osx / linux: map of the keys above that replace them on that platform.

Variables in command, args, options.cwd and options.env: \${workspaceFolder}, \${workspaceFolderBasename}, \${pathSeparator}, \${env:NAME}.
A bad value falls back to its default and is reported in list_tasks warnings; it never rejects the file. Unknown and circular dependencies are dropped.

Example:
"Dev All":
  dependsOn: ["Run Dev", "Watch Types"]
  detail: "App and type checker, side by side"
"Run Dev":
  command: "pnpm dev"
  color: "#cef413"
  group: build
  isBackground: true
  readyPattern: "ready in \\\\d+"
"Watch Types":
  command: "pnpm exec tsc --noEmit --watch"
  options:
    cwd: "\${workspaceFolder}/frontend"
  showInPanel: false`;

const tools = [
  {
    name: "list_tasks",
    description:
      "Tasks declared in this project's .ce-ade/tasks.yml, including whether each one is running, its group, and the tasks it depends on (dependsOn, run in dependsOrder). Also returns warnings for keys or dependencies the file got wrong.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "tasks_schema",
    description: "Reference for writing .ce-ade/tasks.yml: every key, its values, variables, and an example. Read it before adding or changing a task.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "run_task",
    description:
      "Start a fresh run after any exit, or attach if still active. Runs without opening the Terminal panel. For a new temporary task, supply a unique name and command for the user to approve. Waits up to 20 seconds for exit or background readiness. If still running, keep waiting with task_status using its runId; read task_log for the final output.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Saved or temporary task name." },
        parallel: { type: "boolean", description: "Start a saved task in a separate terminal without stopping existing runs. Check task_status first for conflicts. Use the returned name for status, logs, restart and stop. Incompatible with command and restartRunId." },
        restartRunId: { type: "integer", minimum: 1, description: "Check canRestart first. Only to intentionally stop and replace a stuck or active run. Pass its current runId. Omit after exit." },
        reveal: { type: "boolean", description: "Request selection of the task tab if Terminal is already visible." },
        command: { type: "string", minLength: 1, description: "New temporary task only. Runs in the project root. Prefer existing tasks." },
      },
      required: ["name"],
    },
  },
  ...["stop_task", "close_task"].map((name) => ({
    name,
    description: (name === "stop_task"
      ? "Stop this run and keep its terminal output."
      : "Stop this run if active, then dismiss its terminal. Also closes finished tabs.")
      + " Check task_status and task_log first. Use the exact name and runId. Leave shared or required services running.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, runId: { type: "integer", minimum: 1 } },
      required: ["name", "runId"],
      additionalProperties: false,
    },
  })),
  {
    name: "task_status",
    description: "Inspect canStop, canClose, canRestart and otherAgentCount before cleanup. A positive wait registers use for this turn. Omit name to inspect project task terminals, including terminalId, sourceTask for parallel copies, state, runId, exit code and error. With name and waitSeconds, wait for completion or background readiness. Pass runId to detect replacement. Continue waiting while running or starting, then read task_log.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Task name. Omit to return every task." },
        runId: { type: "integer", description: "Run identifier returned by run_task." },
        waitSeconds: { type: "integer", minimum: 0, maximum: 30, description: "Bounded wait, up to 30 seconds." },
      },
    },
  },
  {
    name: "task_log",
    description: "Read recent output. After exit, reading your own unshared run dismisses its terminal tab and keeps its log available.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Task name from tasks.yml." } },
      required: ["name"],
    },
  },
];

function bridge() {
  if (!bridgePath || !project) {
    throw new Error("ce-ade did not configure the tasks bridge.");
  }
  const file = JSON.parse(readFileSync(bridgePath, "utf8"));
  if (!file.port || !file.token) {
    throw new Error("The tasks bridge file is missing a port or token.");
  }
  return file;
}

async function call(path, body) {
  const file = bridge();
  const response = await fetch(`http://127.0.0.1:${file.port}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "x-ce-ade-session": process.env.CE_ADE_TASK_SESSION ?? "",
      authorization: `Bearer ${file.token}`,
      "x-ce-ade-mcp-pid": String(process.pid),
      "content-type": "application/json",
    },
    body: body ? JSON.stringify({ ...body, project }) : undefined,
  });
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : {};
  if (!response.ok) {
    throw new Error(parsed.error || `Tasks bridge returned ${response.status}.`);
  }
  return parsed;
}

async function runTool(name, args) {
  const task = typeof args?.name === "string" ? args.name : "";
  if (name === "tasks_schema") {
    return SCHEMA;
  }
  if (name === "list_tasks" || name === "task_status") {
    const query = new URLSearchParams({ project });
    if (name === "task_status" && task) {
      query.set("name", task);
      query.set("waitSeconds", String(Math.max(0, Math.min(30, Number(args?.waitSeconds) || 0))));
      if (Number.isSafeInteger(args?.runId)) query.set("runId", String(args.runId));
    }
    const listed = await call(`/tasks?${query}`);
    if (name === "task_status" && task) {
      const match = (listed.tasks ?? []).find((item) => item.name === task);
      if (!match) {
        throw new Error(`No task named "${task}" in .ce-ade/tasks.yml.`);
      }
      return match;
    }
    return listed;
  }
  if (name === "run_task") {
    if (args?.restartRunId !== undefined && (!Number.isSafeInteger(args.restartRunId) || args.restartRunId < 1)) {
      throw new Error("Pass a positive restartRunId from task_status.");
    }
    return call("/tasks/run", { name: task, reveal: args?.reveal === true, parallel: args?.parallel, command: args?.command, restartRunId: args?.restartRunId });
  }
  if (name === "stop_task" || name === "close_task") {
    if (!task.trim() || !Number.isSafeInteger(args.runId) || args.runId < 1) {
      throw new Error("Use task_status to get the current name and positive runId.");
    }
    return call(name === "stop_task" ? "/tasks/stop" : "/tasks/close", { name: task, runId: args.runId });
  }
  if (name === "task_log") {
    return call(`/tasks/log?project=${encodeURIComponent(project)}&name=${encodeURIComponent(task)}`);
  }
  throw new Error(`Unknown tool ${name}.`);
}

function resultFor(id, payload) {
  return { jsonrpc: "2.0", id, ...payload };
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === "notifications/initialized" || method?.startsWith("notifications/")) {
    return null;
  }
  if (method === "initialize") {
    return resultFor(id, {
      result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "tasks", version: "1.1.0" },
        instructions: INSTRUCTIONS,
      },
    });
  }
  if (method === "tools/list") {
    return resultFor(id, { result: { tools } });
  }
  if (method === "tools/call") {
    try {
      const data = await runTool(params?.name, params?.arguments ?? {});
      return resultFor(id, {
        result: { content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] },
      });
    } catch (error) {
      return resultFor(id, {
        result: {
          isError: true,
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        },
      });
    }
  }
  if (method === "ping") {
    return resultFor(id, { result: {} });
  }
  if (id !== undefined) {
    return resultFor(id, { error: { code: -32601, message: `Method not found: ${method}` } });
  }
  return null;
}

function write(message, framing) {
  const body = JSON.stringify(message);
  if (framing === "headers") {
    const bytes = Buffer.byteLength(body);
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${body}`);
    return;
  }
  process.stdout.write(`${body}\n`);
}

function contentLength(header) {
  const match = /content-length\s*:\s*(\d+)/i.exec(header);
  return match ? Number(match[1]) : null;
}

/** Codex writes one JSON-RPC message per line. A Content-Length header is still accepted. */
function takeFrame(buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const newline = buffer.indexOf(0x0a, offset);
    if (newline === -1) return null;
    const line = buffer.subarray(offset, newline).toString("utf8").replace(/\r$/, "");
    const trimmed = line.trim();
    if (!trimmed) {
      offset = newline + 1;
      continue;
    }
    if (/^content-length\s*:/i.test(trimmed)) {
      return takeHeaders(buffer, offset);
    }
    try {
      return { message: JSON.parse(trimmed), framing: "lines", rest: buffer.subarray(newline + 1) };
    } catch {
      offset = newline + 1;
    }
  }
  return { message: null, framing: "lines", rest: Buffer.alloc(0) };
}

function takeHeaders(buffer, offset) {
  const crlf = buffer.indexOf("\r\n\r\n", offset);
  const lf = buffer.indexOf("\n\n", offset);
  if (crlf === -1 && lf === -1) return null;
  const sep = crlf === -1 || (lf !== -1 && lf < crlf) ? lf : crlf;
  const sepLength = sep === lf && lf !== -1 && (crlf === -1 || lf < crlf) ? 2 : 4;
  const header = buffer.subarray(offset, sep).toString("utf8");
  const length = contentLength(header);
  if (length == null) return { message: null, framing: "headers", rest: buffer.subarray(sep + sepLength) };
  const start = sep + sepLength;
  if (buffer.length < start + length) return null;
  const raw = buffer.subarray(start, start + length).toString("utf8");
  try {
    return { message: JSON.parse(raw), framing: "headers", rest: buffer.subarray(start + length) };
  } catch {
    return { message: null, framing: "headers", rest: buffer.subarray(start + length) };
  }
}

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const frame = takeFrame(buffer);
    if (!frame) return;
    buffer = frame.rest;
    if (!frame.message) {
      if (buffer.length === 0) return;
      continue;
    }
    const framing = frame.framing;
    void handle(frame.message).then((response) => {
      if (response) write(response, framing);
    });
  }
});
