import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, dirname } from "node:path";

const destination = process.argv[2];
if (
  !destination ||
  !isAbsolute(destination) ||
  !lstatSync(destination).isDirectory()
)
  throw Error("Provide the absolute CE-ADE application data directory.");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const manifest = readFileSync(".next/companion-assets.json");
const { version, files } = JSON.parse(manifest);
if (version !== 1 || !files?.["index.html"])
  throw Error("Incompatible inventory");
const folder = join(destination, "companion-ui-" + sha(manifest));
function check(base, name, digest) {
  if (
    !/^[a-zA-Z0-9_.@/-]+$/.test(name) ||
    name.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw Error("Invalid export path");
  let path = base;
  for (const part of name.split("/")) {
    if (!lstatSync(path).isDirectory()) throw Error("Linked export path");
    path = join(path, part);
  }
  if (!lstatSync(path).isFile() || sha(readFileSync(path)) !== digest)
    throw Error("Invalid export asset " + name);
}
for (const [name, digest] of Object.entries(files)) check("out", name, digest);
let create = true;
try {
  mkdirSync(folder);
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  create = false;
}
for (const [name, digest] of Object.entries(files)) {
  const path = join(folder, name);
  if (create) {
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join("out", name), path, constants.COPYFILE_EXCL);
  }
  check(folder, name, digest);
}
const pending = join(destination, ".companion-" + randomUUID());
writeFileSync(pending, manifest, { flag: "wx" });
renameSync(pending, join(destination, "companion-assets.json"));
console.log("Staged", Object.keys(files).length, "verified assets in", folder);
