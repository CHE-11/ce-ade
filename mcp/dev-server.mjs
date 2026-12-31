// Read-only stdio MCP server for the running ce-ade debug window.
// Uses only Node.js built-ins so it works even in worktrees without mcp/node_modules.

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NOT_RUNNING =
  'Check task_status for both "Run Dev Hidden" and "Run Dev". Reuse either active run. If neither is active, start "Run Dev Hidden". Wait via task_status and task_log until the dev profile finishes, then retry app_status.';
const NOT_PUBLISHED = "The window has not published a snapshot yet. Wait a moment and call app_status again.";
const target = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "target");
const profiles = new Map([
  ["dev", { file: "ce-ade-dev.json", port: 1422 }],
  ["controller", { file: "ce-ade-dev-controller.json", port: 1424 }],
  ["agent", { file: "ce-ade-dev-agent.json", port: 1423 }],
]);

const INSTRUCTIONS = `Read-only dev feedback for the ce-ade debug window ("ce-ade (dev)").
Use profile "controller" or "agent" to inspect Run Dev Pair. Omit profile for ordinary development.
Use app_status, workspace, ui_tree, and console to verify app changes. Inspect screenshot alongside ui_tree for visual changes on Windows.
If app_status reports running: false, use the tasks MCP. ${NOT_RUNNING}`;

const tools = [
  {
    name: "app_status",
    title: "App status",
    description:
      "Reports whether the ce-ade debug window is running, its process id, and snapshot age. Prefer Run Dev Hidden when starting a new run.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "workspace",
    title: "Workspace",
    description:
      "Roots, selection, active repository, dialogs, changed file names, and the recent activity log from the running ce-ade window.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ui_tree",
    title: "UI tree",
    description:
      "Visible elements in the ce-ade window that have an id, with tag, role, trimmed text, and disabled state.",
    inputSchema: {
      type: "object",
      properties: {
        idPrefix: {
          type: "string",
          description: "Only include elements whose id starts with this string.",
        },
      },
    },
  },
  {
    name: "screenshot",
    title: "Debug app screenshot",
    description: "Capture the main ce-ade webview viewport as a PNG on Windows, including in Run Dev Hidden. Excludes native dialogs and separate webviews.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "console",
    title: "Console",
    description: "Recent console warnings, console errors, and unhandled exceptions from the ce-ade window.",
    inputSchema: { type: "object", properties: {} },
  },
];

for (const tool of tools) {
  tool.inputSchema.properties.profile = {
    type: "string", enum: [...profiles.keys()], default: "dev",
    description: "Select the ordinary dev window or a Run Dev Pair desktop.",
  };
}

async function runTool(name, args) {
  const profile = args?.profile ?? "dev";
  if (!profiles.has(profile)) return fail("Unknown debug profile.");
  const load = path => loadFeedback(profile, path);
  if (name === "screenshot") {
    const loaded = await load("screenshot");
    if (!loaded.ok) return fail(loaded.message);
    const { data } = loaded.body;
    if (typeof data !== "string" || !data.startsWith("iVBORw0KGgo")) {
      return fail("The debug app did not return a PNG.");
    }
    return { content: [{ type: "image", mimeType: "image/png", data }] };
  }
  if (name === "app_status") {
    const loaded = await load();
    if (!loaded.ok) {
      return ok({ running: false, ready: false, message: loaded.message });
    }
    return ok({ profile, ...statusOf(loaded) });
  }
  if (name === "workspace") {
    const loaded = await load();
    if (!loaded.ok) {
      return fail(loaded.message);
    }
    if (!loaded.body.workspace) {
      return fail(NOT_PUBLISHED);
    }
    return ok(loaded.body.workspace);
  }
  if (name === "ui_tree") {
    const loaded = await load();
    if (!loaded.ok) {
      return fail(loaded.message);
    }
    const ui = Array.isArray(loaded.body.ui) ? loaded.body.ui : [];
    const prefix = typeof args?.idPrefix === "string" ? args.idPrefix : "";
    const nodes = prefix ? ui.filter((node) => typeof node?.id === "string" && node.id.startsWith(prefix)) : ui;
    return ok({ count: nodes.length, nodes });
  }
  if (name === "console") {
    const loaded = await load();
    if (!loaded.ok) {
      return fail(loaded.message);
    }
    return ok(Array.isArray(loaded.body.console) ? loaded.body.console : []);
  }
  return fail(`Unknown tool ${name}.`);
}

async function loadFeedback(profile, path = "feedback") {
  const endpoint = await readEndpoint(profiles.get(profile));
  const missing = profile === "dev" ? NOT_RUNNING : "Check Run Dev Pair and the " + profile + " window.";
  if (!endpoint) {
    return { ok: false, message: missing };
  }
  try {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/${path}`, {
      headers: { Authorization: `Bearer ${endpoint.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(path === "screenshot" ? 15000 : 2000),
    });
    if (response.status === 401) {
      return {
        ok: false,
        message: "ce-ade rejected the dev feedback token. Check the active debug task.",
      };
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      return { ok: false, message: body?.error ?? `ce-ade dev bridge returned HTTP ${response.status}.` };
    }
    const body = await response.json();
    if (!body || typeof body !== "object") {
      return { ok: false, message: NOT_PUBLISHED };
    }
    return { ok: true, body, pid: endpoint.pid };
  } catch (error) {
    if (error.name === "TimeoutError") return { ok: false, message: `Timed out requesting ${path}.` };
    return { ok: false, message: missing };
  }
}

async function readEndpoint({ file, port }) {
  let raw;
  try {
    raw = await readFile(join(target, file), "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.port !== "number" || !Number.isInteger(parsed.port) || typeof parsed.token !== "string") {
    return null;
  }
  if (parsed.port !== port || parsed.token.length === 0) {
    return null;
  }
  return {
    port: parsed.port,
    token: parsed.token,
    pid: typeof parsed.pid === "number" ? parsed.pid : null,
  };
}

function statusOf(loaded) {
  const updatedAt = typeof loaded.body.updatedAt === "string" ? loaded.body.updatedAt : null;
  const parsed = updatedAt ? Date.parse(updatedAt) : Number.NaN;
  const ready = loaded.body.ready === true && loaded.body.workspace != null;
  const status = {
    running: true,
    pid: loaded.pid,
    title: typeof loaded.body.title === "string" ? loaded.body.title : null,
    ready,
    updatedAt,
    snapshotAgeMs: Number.isFinite(parsed) ? Math.max(0, Date.now() - parsed) : null,
  };
  if (!ready) {
    status.message = NOT_PUBLISHED;
  }
  return status;
}

function ok(value) {
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
  };
}

function fail(message) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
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
        serverInfo: { name: "ce-ade", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      },
    });
  }
  if (method === "tools/list") {
    return resultFor(id, { result: { tools } });
  }
  if (method === "tools/call") {
    return resultFor(id, { result: await runTool(params?.name, params?.arguments ?? {}) });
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
let queue = Promise.resolve();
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
    const message = frame.message;
    const framing = frame.framing;
    queue = queue.then(() =>
      handle(message).then((response) => {
        if (response) write(response, framing);
      }),
    );
  }
});
