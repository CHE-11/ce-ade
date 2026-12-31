// Resolve the host and its shared relay modules from the executable. Never
// search the caller's workspace for code when running a daemon command.
import { once } from "node:events";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

// Keep the pipe open for the launcher's lifetime. Losing the launcher must
// also end remote access, even if the shell only terminated the parent PID.
const input = createInterface({ input: process.stdin });
input.once("close", () => {
  if (!process.emit("SIGTERM")) process.exit(1);
});
const [line] = await once(input, "line");
process.stdin.unref();
const { sources, management } = JSON.parse(line);
if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error("ce-ade daemon requires Node.js 24 or newer on PATH.");
  process.exit(1);
}

const { registerHooks } = await import("node:module");
const exe = process.argv[1];
const base = pathToFileURL(exe);
const files = new Map(Object.entries(sources).map(([path, source]) => [new URL(path, base).href, source]));
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith("node:")) return next(name, context);
    const url = new URL(name, context.parentURL).href;
    if (!files.has(url)) throw Error("Missing embedded daemon module: " + name);
    return { shortCircuit: true, url };
  },
  load(url, context, next) {
    if (!files.has(url)) return next(url, context);
    const format = url.endsWith(".ts") ? "module-typescript" : "module";
    return { shortCircuit: true, format, source: files.get(url) };
  },
});
const { runCli, manageHost } = await import(new URL("scripts/ce-ade-daemon.mjs", base));
hooks.deregister();
if (!management) await runCli(process.argv.slice(2), exe);
else {
  // The only stdout frame on this private pipe is the typed admin result.
  console.log = () => {};
  try {
    const result = await manageHost(management.directory, exe, management.command);
    process.stdout.write(JSON.stringify(result ?? null));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
