// Explicit opt-in only. This consumes live Codex usage and writes a disposable
// arithmetic fixture under desktop/src-tauri/target. No chat or workspace is opened.
import { run, windowsHarness } from "./native-test-harness.mjs";

if (process.platform !== "win32") throw new Error("The native Swarm test requires Windows.");
if (!process.argv.includes("--live")) throw new Error("Pass --live to use the configured Codex account.");

run(windowsHarness(), ["--ignored", "--exact", "agents::swarm::live::provider_round_trip", "--nocapture"],
  false, { ...process.env, CE_ADE_LIVE_SWARM: "1", CE_ADE_SWARM_MATRIX: process.argv.includes("--matrix") ? "1" : "0" });
