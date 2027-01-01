import { spawnSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { cwd, run, windowsHarness } from "./native-test-harness.mjs";

const filters = process.argv.includes("--smoke")
  ? ["--ignored", "--exact", "browser_devtools::smoke::native_inspector", "--nocapture"]
  : ["browser", "app_settings"];

if (process.platform === "win32") {
  const executable = windowsHarness();
  if (process.argv.includes("--smoke")) {
    const { bundleControls } = await import("../desktop/frontend/tests/browser-controls.mjs");
    const fixture = join(cwd, "target", "browser-controls-" + process.pid + ".js");
    writeFileSync(fixture, await bundleControls(), { flag: "wx" });
    try {
      const test = spawnSync(executable, filters, {
        cwd, stdio: "inherit", env: { ...process.env, CE_ADE_TEST_CONTROLS: fixture },
      });
      if (test.error) throw test.error;
      process.exitCode = test.status ?? 1;
    } finally {
      unlinkSync(fixture);
    }
  } else {
    run(executable, filters);
  }
} else {
  run("cargo", ["test", "--locked", "--lib", "--", ...filters]);
}
