import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

// Ask the existing debug process before starting a second Vite server.
async function revealDev() {
  const file = new URL("../src-tauri/target/ce-ade-dev.json", import.meta.url);
  let response;
  try {
    const { port, token } = JSON.parse(await readFile(file, "utf8"));
    if (!Number.isInteger(port) || port < 47321 || port >= 47331 || !token) return false;
    response = await fetch(`http://127.0.0.1:${port}/reveal`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
  } catch (error) {
    if (error.code === "ENOENT" || error.cause?.code === "ECONNREFUSED") return false;
    throw error;
  }
  if (!response.ok || await response.text() !== "true") {
    throw new Error("Could not show the existing debug window. Check the active dev task log.");
  }
  return true;
}

if (await revealDev()) {
  console.log("Showing the existing debug window. Its original task is still running.");
} else {
  const result = spawnSync(process.argv.includes("--companion") ? "pnpm tauri dev --features companion" : "pnpm tauri dev", {
    shell: true,
    stdio: "inherit",
    env: { ...process.env, CE_ADE_DEV_HIDDEN: "0" },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
