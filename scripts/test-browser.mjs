// The Windows lib test harness imports TaskDialogIndirect through Tauri.
// Only the application executable normally receives a Common Controls v6 manifest.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const cwd = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const filters = process.argv.includes("--smoke")
  ? ["--ignored", "--exact", "browser_devtools::smoke::native_inspector", "--nocapture"]
  : ["browser", "app_settings"];
function run(command, args, capture = false) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout;
}

if (process.platform === "win32") {
  const output = run("cargo", [
    "rustc", "--locked", "--lib", "--profile", "test", "--message-format=json-render-diagnostics",
    "--", "-C", "link-arg=/MANIFEST:EMBED",
    "-C", "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'",
  ], true);
  const harness = output.trim().split(/\r?\n/).map(line => JSON.parse(line))
    .find(entry => entry.reason === "compiler-artifact" && entry.target.name === "ce_ade_lib"
      && entry.profile.test && entry.executable);
  if (!harness) throw new Error("Cargo did not produce the ce-ade test harness.");
  if (process.argv.includes("--smoke")) {
    const { bundleControls } = await import("../frontend/tests/browser-controls.mjs");
    const fixture = join(cwd, "target", "browser-controls-" + process.pid + ".js");
    writeFileSync(fixture, await bundleControls(), { flag: "wx" });
    try {
      const test = spawnSync(harness.executable, filters, {
        cwd, stdio: "inherit", env: { ...process.env, CE_ADE_TEST_CONTROLS: fixture },
      });
      if (test.error) throw test.error;
      process.exitCode = test.status ?? 1;
    } finally {
      unlinkSync(fixture);
    }
  } else {
    run(harness.executable, filters);
  }
} else {
  run("cargo", ["test", "--locked", "--lib", "--", ...filters]);
}
