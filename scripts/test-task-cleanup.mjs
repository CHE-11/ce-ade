// Run the desktop test in a separate profile so it cannot replace the dev MCP bridge.
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { cwd, windowsHarness } from "./native-test-harness.mjs";
import { taskBundle } from "../frontend/tests/task-cleanup.mjs";

if (process.platform !== "win32") throw Error("The desktop task test requires Windows.");
// --live consumes Codex usage for a fresh chat. Keep the app and acpx
// profile disposable while allowing the provider to use its normal login.
const live = process.argv.includes("--live");
const provider = live ? {
  CE_ADE_TASK_LIVE: "1",
  CODEX_HOME: process.env.CODEX_HOME || join(process.env.USERPROFILE, ".codex"),
} : { CE_ADE_TASK_LIVE: "0" };
const bundle = await taskBundle();
const executable = windowsHarness();
const profile = mkdtempSync(join(cwd, "target", "task-cleanup-"));
try {
  writeFileSync(join(profile, "fixture.js"), bundle);
  const result = spawnSync(executable, ["--ignored", "--exact", "agents::task_desktop::cleanup", "--nocapture"], {
    cwd, stdio: "inherit", env: { ...process.env, ...provider, USERPROFILE: profile, CE_ADE_TASK_TEST: profile },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
