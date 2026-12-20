import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const files = new Map();
function scan(name) {
  const full = join("out", name),
    stat = lstatSync(full);
  if (stat.isSymbolicLink()) throw Error("Unexpected link " + full);
  if (stat.isDirectory()) {
    for (const child of readdirSync(full).sort())
      scan(name ? name + "/" + child : child);
  } else {
    if (!stat.isFile()) throw Error("Invalid export entry " + full);
    files.set(
      name,
      createHash("sha256").update(readFileSync(full)).digest("hex"),
    );
  }
}
scan("");
function required(path) {
  if (!files.has(path) || !lstatSync(join("out", path)).size)
    throw Error("Missing or empty " + path);
  return readFileSync(join("out", path), "utf8");
}
const html = required("index.html");
required("sw.js");
required("icons/apple.png");
for (const icon of JSON.parse(required("manifest.webmanifest")).icons)
  required(icon.src.replace(/^\//, ""));
const paths = Array.from(
  html.matchAll(/(?:href|src)="\/([^"?]+\.(?:js|css))(?=[?"])/g),
  (m) => m[1],
);
for (const suffix of [".css", ".js"])
  if (!paths.some((p) => p.endsWith(suffix))) throw Error("Missing " + suffix);
paths.forEach(required);
for (const path of files.keys()) {
  if (/\.(html|js)$/.test(path) && /Explore demo|Refine the command palette/.test(required(path))) {
    throw Error("Development entry point in production export " + path);
  }
}
writeFileSync(
  ".next/companion-assets.json",
  JSON.stringify({ version: 1, files: Object.fromEntries(files) }, null, 2),
);
console.log("Verified", files.size, "static assets");
