import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import release from "./src/release.json" with { type: "json" };

const relay = process.env.NEXT_PUBLIC_RELAY_ORIGIN;
if (!relay || !relay.startsWith("https://") || new URL(relay).origin !== relay) {
  throw Error("Set NEXT_PUBLIC_RELAY_ORIGIN to the relay HTTPS origin without a trailing slash.");
}

// The launch document and update manifest come from the same static release.
const build = randomUUID();
const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
const result = spawnSync(process.execPath, [next, "build"], {
  stdio: "inherit", env: { ...process.env, COMPANION_BUILD_ID: build },
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
await writeFile("out/build.json", JSON.stringify({ build, version: release.version }), "utf8");
