// Stdio MCP generated from a project's .ce-ade/tasks.yml.
// The running ce-ade process owns the tasks. This process only forwards tool calls.

import { readFileSync } from "node:fs";

const bridgePath = process.env.CE_ADE_TASKS_BRIDGE ?? "";
const project = process.env.CE_ADE_PROJECT ?? "";

const tools = [
  {
    name: "list_tasks",
    description: "Tasks declared in this project's .ce-ade/tasks.yml, including whether each one is running.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "run_task",
    description: "Start a task from .ce-ade/tasks.yml in ce-ade. A task that is already running is left running.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Task name from tasks.yml." } },
      required: ["name"],
    },
  },
  {
    name: "stop_task",
    description: "Stop a task that ce-ade is running.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Task name from tasks.yml." } },
      required: ["name"],
    },
  },
  {
    name: "task_status",
    description: "Running state, exit code, and error for one task, or for every task when name is omitted.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Task name. Omit to return every task." } },
    },
  },
  {
    name: "task_log",
    description: "Recent output lines from a task ce-ade has run in this session.",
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
      authorization: `Bearer ${file.token}`,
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
  if (name === "list_tasks" || name === "task_status") {
    const listed = await call(`/tasks?project=${encodeURIComponent(project)}`);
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
    return call("/tasks/run", { name: task });
  }
  if (name === "stop_task") {
    return call("/tasks/stop", { name: task });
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
        serverInfo: { name: "tasks", version: "1.0.0" },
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
        result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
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
