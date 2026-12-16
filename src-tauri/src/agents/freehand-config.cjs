const fs = require("node:fs");
const dir = require("node:os").homedir() + "/.acpx";
const file = dir + "/config.json";
const argv = JSON.parse(process.argv[1]);
fs.mkdirSync(dir, { recursive: true });
let config = {};
try {
  if (fs.existsSync(file)) config = JSON.parse(fs.readFileSync(file, "utf8"));
} catch {
  throw Error("Cannot read ~/.acpx/config.json. Check file permissions and JSON syntax.");
}
const object = value => value && typeof value === "object" && !Array.isArray(value);
if (!object(config) || ("agents" in config && !object(config.agents))) {
  throw Error("Invalid ~/.acpx/config.json. Check agents before connecting.");
}
config.agents ??= {};
const old = config.agents.freehand;
if (old !== undefined && (!object(old) || !Array.isArray(old.argv) || old.argv.at(-1) !== "acp" || old.command)) {
  throw Error("Review existing agents.freehand in ~/.acpx/config.json before connecting.");
}
// Probe the actual server before committing configuration. No model prompt is sent.
const init = { jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: 1, clientCapabilities: {} } };
const result = require("node:child_process").spawnSync(argv[0], argv.slice(1), {
  input: JSON.stringify(init) + "\n", encoding: "utf8", timeout: 15000,
});
const response = result.stdout?.split("\n").map(line => {
  try { return JSON.parse(line); } catch { return null; }
}).find(message => message?.id === 1);
if (!response?.result?.agentCapabilities?.loadSession) {
  throw Error("FreeHand did not advertise ACP session loading. Check freehand acp and update freehand-ai.");
}
config.agents.freehand = { ...old, argv };
const temp = file + "." + process.pid;
fs.writeFileSync(temp, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
fs.renameSync(temp, file);
