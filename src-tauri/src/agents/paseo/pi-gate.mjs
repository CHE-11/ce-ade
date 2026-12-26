// Pi runs every tool without asking. This file makes it ask ce-ade first. It has two roles:
//
//   node pi-gate.mjs <pi program> [arguments]   starts Pi with this file as an extension
//   the default export                          is that extension
//
// Pi stops when an extension does not load, so it never runs without the gate.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The title `bridge.mjs` knows these requests by. */
export const GATE_TITLE = "ce-ade-tool-call";
const PATH_TOOLS = ["read", "edit", "write", "grep", "find", "ls"];
const FOLDER_TOOLS = ["grep", "find", "ls"];
const REFUSED = "The user or the access mode refused this.";

/** The file Pi would open for this path. Pi reads `@.env`, `~/x` and `/c/x` in its own way. */
export function piPath(path, cwd, windows = process.platform === "win32") {
  let given = path.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (given.startsWith("@")) given = given.slice(1);
  if (windows) given = given.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?=\/|$)/i, (_, drive) => `${drive.toUpperCase()}:`).replace(/^([A-Z]:)$/, "$1/");
  if (given === "~") return homedir();
  if (given.startsWith("~/") || windows && given.startsWith("~\\")) return join(homedir(), given.slice(2));
  if (given.startsWith("file://")) return fileURLToPath(given);
  return isAbsolute(given) ? resolve(given) : resolve(cwd, given);
}

/** The chat's MCP servers, from a file because they can contain keys. Paseo passes its own another way. */
function addServers(pi, file = process.env.CE_ADE_PI_SERVERS) {
  if (!file) return;
  for (const [name, config] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) {
    pi.registerMcpServer(name.replace(/[^A-Za-z0-9_-]/g, "_"), config);
  }
}

export default function gate(pi) {
  addServers(pi);
  pi.on("tool_call", async (event, ctx) => {
    // This only looks up which tools exist. The tools it finds ask for themselves.
    if (event.toolName === "tool_search") return;
    const { input } = event;
    // Pi runs the call with this same object, so the path that was checked is the path it opens.
    if (PATH_TOOLS.includes(event.toolName) && (typeof input.path === "string" || input.path === undefined && FOLDER_TOOLS.includes(event.toolName))) {
      input.path = piPath(input.path || ".", ctx.cwd);
    }
    const call = JSON.stringify({ toolCallId: event.toolCallId, toolName: event.toolName, input, cwd: ctx.cwd });
    if (await ctx.ui.confirm(GATE_TITLE, call, { signal: ctx.signal }) !== true) return { block: true, reason: REFUSED };
  });
}

/** Marks a chat that may use only its MCP servers. */
export const NO_TOOLS = "--ce-ade-no-tools";

/** The given arguments, without trust in the project's own Pi extensions and MCP servers. They run before any approval. */
export function piArgs(args, self) {
  return [
    ...args.filter((arg) => !["--approve", "-a", NO_TOOLS].includes(arg)), "--no-approve",
    "-e", self, "-e", "builtin:mcp", "-e", "builtin:tool-search",
    "--tools", "+grep,+find,+ls,+tool_search",
    // Its scripts can also call other models.
    "--exclude-tools", ["codemode", ...(args.includes(NO_TOOLS) ? ["bash", ...PATH_TOOLS] : [])].join(","),
  ];
}

/** The script a Windows `.cmd` file starts. cmd.exe itself cannot pass on every argument unchanged. */
export function cmdScript(file, text = readFileSync(file, "utf8")) {
  const script = text.match(/"%(?:~dp0|dp0%)[\\/]*([^"%]+\.[cm]?js)"/i)?.[1];
  if (!script) throw Error(`ce-ade could not read how ${file} starts Pi. Reinstall Pi.`);
  return resolve(dirname(file), script);
}

async function launch([program, ...given]) {
  const args = piArgs(given, fileURLToPath(import.meta.url));
  const script = /\.(cmd|bat)$/i.test(program) ? cmdScript(program) : /\.[cm]?js$/i.test(program) ? program : null;
  if (script) {
    process.argv = [process.argv[0], script, ...args];
    await import(pathToFileURL(script));
    return;
  }
  const child = spawn(program, args, { stdio: "inherit", windowsHide: true });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.once("error", (error) => { console.error(`Could not start Pi: ${error.message}`); process.exit(1); });
  child.once("exit", (code) => process.exit(code ?? 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await launch(process.argv.slice(2));
