// Run two isolated WebView2 processes against the same disposable workspace.
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cwd, run, windowsHarness } from "./native-test-harness.mjs";
import { windowBundle } from "../desktop/frontend/tests/windows.mjs";

if (process.platform !== "win32") throw Error("This test requires Windows.");
const executable = windowsHarness();
const profile = mkdtempSync(join(cwd, "target", "windows-"));
writeFileSync(join(profile, "shared.txt"), "original");
writeFileSync(join(profile, "fixture.js"), await windowBundle(profile));
const env = { ...process.env, USERPROFILE: profile, CE_ADE_WINDOW_TEST: profile };
const args = ["--ignored", "--exact", "windows::desktop::multi_window", "--nocapture"];
run(executable, args, false, env);
run(executable, args, false, { ...env, CE_ADE_WINDOW_RESTART: "1" });
