import { rolldown } from "rolldown";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Collect the packages included in the emitted code, including the injected
// Rolldown runtime. Never include local installation paths in the notices.
function notices(output) {
  const packages = new Map();
  for (const chunk of output) {
    if (chunk.type !== "chunk") continue;
    for (const id of Object.keys(chunk.modules)) {
      let directory;
      if (id === "\0rolldown/runtime.js") directory = resolve("node_modules/rolldown");
      else {
        const path = id.replaceAll("\\","/");
        const prefix = path.lastIndexOf("/node_modules/");
        if (prefix < 0) continue;
        const start = prefix + "/node_modules/".length;
        const name = path.slice(start).match(/^(?:@[^/]+\/)?[^/]+/)?.[0];
        if (!name) throw Error("Unrecognized Paseo dependency");
        directory = path.slice(0,start)+name;
      }
      if (packages.has(directory)) continue;
      const metadata = JSON.parse(readFileSync(join(directory,"package.json"),"utf8"));
      const files = readdirSync(directory).filter(file=>/^(license|licence|notice)(\..+)?$/i.test(file)).sort();
      if (!files.some(file=>/^licen[cs]e/i.test(file))) throw Error("Missing license for "+metadata.name);
      packages.set(directory,[
        metadata.name+"@"+metadata.version,
        ...files.map(file=>readFileSync(join(directory,file),"utf8").trim()),
      ].join("\n\n"));
    }
  }
  const entries = [...packages.values()].sort();
  if (!entries.some(text=>text.startsWith("@getpaseo/client@0.22.3\n")))
    throw Error("Missing or incompatible Paseo client attribution");
  return ["ce-ade Paseo diagnostics\nBundled and minified third-party components", ...entries].join("\n\n--------\n\n")+"\n";
}

const bundle = await rolldown({
  input: "scripts/paseo-diagnostics.mjs",
  platform: "node",
  external: ["bufferutil", "utf-8-validate"],
});
try {
  const {output} = await bundle.write({
    file: "src-tauri/paseo-resources/diagnostics.mjs",
    format: "esm",
    codeSplitting: false,
    minify: true,
  });
  writeFileSync("src-tauri/paseo-resources/THIRD-PARTY-NOTICES.txt",notices(output),"utf8");
} finally {
  await bundle.close();
}
