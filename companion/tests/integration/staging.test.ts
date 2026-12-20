import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";

it("activates only a verified export and preserves the active inventory on failure", () => {
  const base = resolve(".next", "staging-tests");
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(join(base, "case-"));
  const root = join(cwd, "desktop");
  for (const dir of ["out", ".next", "desktop"]) mkdirSync(join(cwd, dir));
  const manifest = JSON.stringify({
    version: 1,
    files: { "index.html": createHash("sha256").update("test").digest("hex") },
  });
  writeFileSync(join(cwd, ".next/companion-assets.json"), manifest);
  const stage = () =>
    execFileSync(
      process.execPath,
      [resolve("scripts/stage-export.mjs"), root],
      { cwd, stdio: "pipe" },
    );
  expect(stage).toThrow();
  writeFileSync(join(cwd, "out/index.html"), "test");
  stage();
  const digest=createHash("sha256").update(manifest).digest("hex");
  expect(readFileSync(join(root,"companion-ui-"+digest,"index.html"),"utf8")).toBe("test");
  stage();
  writeFileSync(join(cwd, "out/index.html"), "different");
  expect(stage).toThrow();
  expect(readFileSync(join(root, "companion-assets.json"), "utf8")).toBe(
    manifest,
  );
});
