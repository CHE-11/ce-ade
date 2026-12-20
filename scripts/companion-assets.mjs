import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.env.CE_ADE_COMPANION_DIR || fileURLToPath(new URL("../companion", import.meta.url)));
if (!existsSync(join(root, "package.json"))) {
  throw new Error(`Missing companion package.json in ${root}. Restore companion/ or set CE_ADE_COMPANION_DIR to the companion checkout.`);
}
for (const path of ["src", "public", "scripts", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "next.config.ts", "tsconfig.json", "postcss.config.mjs"]) {
  console.log("cargo:rerun-if-changed=" + join(root, path));
}
const options = { cwd: root, stdio: ["ignore", process.stderr, process.stderr] };
execSync("pnpm install --frozen-lockfile", options);
execSync("pnpm build", options);
const manifest = join(root, ".next/companion-assets.json");
const { files } = JSON.parse(readFileSync(manifest, "utf8"));
const embed = path => "include_bytes!(" + JSON.stringify(path) + ")";
const entries = Object.keys(files).map(name => "(" + JSON.stringify(name) + ", " + embed(join(root, "out", name)) + ")");
writeFileSync(join(process.argv[2], "companion.rs"),
  "const INVENTORY: &[u8] = " + embed(manifest) + ";\n" +
  "const FILES: &[(&str, &[u8])] = &[" + entries.join(",\n") + "];\n");
