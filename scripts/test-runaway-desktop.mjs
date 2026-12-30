// Run only the scripted providers, in two separate instances of the native test host.
import { existsSync, mkdtempSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { cwd, run, windowsHarness } from "./native-test-harness.mjs";

if (process.platform !== "win32") throw Error("Requires the Windows desktop test host.");
const exe = join(cwd, "target", "debug", "ce-ade.exe");
if (!existsSync(exe)) throw Error("Build the debug app first.");
const harness = windowsHarness();
const home = realpathSync(mkdtempSync(join(cwd, "target", "runaway-desktop-")));
const profile = join(home, "profile");
mkdirSync(profile);
for (const phase of ["exit", "resume"]) {
  run(harness, ["--ignored", "--exact", "agents::runaway::desktop::scripted_desktop", "--nocapture"], false,
    { ...process.env, USERPROFILE: profile, HOME: profile,
      APPDATA: join(profile, "AppData", "Roaming"), LOCALAPPDATA: join(profile, "AppData", "Local"),
      CE_ADE_RUNAWAY_FIXTURE: home, CE_ADE_RUNAWAY_PHASE: phase, CE_ADE_DAEMON_FAKE: "15000" });
}
