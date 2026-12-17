// Isolate provider sessions and the question endpoint from both running apps.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cwd, windowsHarness } from "./native-test-harness.mjs";

if (process.platform !== "win32") throw Error("The native routing fixture requires Windows.");
const harness = windowsHarness();
const home = mkdtempSync(join(cwd, "target", "chat-routing-"));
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
  rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
