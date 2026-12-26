// Isolate provider sessions and the question endpoint from both running apps.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cwd, windowsHarness } from "./native-test-harness.mjs";

if (process.platform !== "win32") throw Error("The native routing fixture requires Windows.");
const harness = windowsHarness();
const home = realpathSync(mkdtempSync(join(cwd, "target", "chat-routing-")));
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
try {
  const result = spawnSync(harness, ["--ignored", "--exact", "agents::cheap::desktop::concurrent_chat_routing", "--nocapture"], {
    cwd, stdio: "inherit", env: { ...process.env, USERPROFILE: home, HOME: home,
      LOCALAPPDATA: join(home,"AppData","Local"), APPDATA: join(home,"AppData","Roaming"), CE_ADE_ROUTING_FIXTURE: home },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  const errors = join(home, "fixture-errors.log");
  if (existsSync(errors)) console.error(readFileSync(errors, "utf8"));
  const folder = JSON.stringify(home.split(/[/\\]/).at(-1));
  const stopLeftovers = () => spawnSync("powershell.exe", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process | Where-Object { $cmd = [string]$_.CommandLine; $exe = [string]$_.ExecutablePath; ($cmd -and ($cmd.Contains(${folder}) -or $cmd.Contains('routing-agent.mjs'))) -or ($exe -and $exe.Contains(${folder})) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ], { stdio: "ignore" });
  let lastError;
  for (let attempt = 0; attempt < 12; attempt++) {
    stopLeftovers();
    sleep(400);
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError && existsSync(home)) {
    console.error("Could not remove", home, "remaining:", readdirSync(home).join(", "));
    throw lastError;
  }
}
