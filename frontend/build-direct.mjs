import { build } from "vite";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
const root=fileURLToPath(new URL("../companion/",import.meta.url));
const outDir=process.argv[2];
await build({
  root,configFile:false,publicDir:false,envFile:false,plugins:[tailwind()],
  resolve:{dedupe:["react","react-dom"]},
  build:{outDir,emptyOutDir:false,cssCodeSplit:false,rollupOptions:{
    input:join(root,"src/direct.tsx"),
    output:{entryFileNames:"mobile.js",assetFileNames:"mobile.[ext]",inlineDynamicImports:true}
  }}
});
await writeFile(join(outDir,"index.html"),`<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="ce-ade">
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/apple.png">
<title>ce-ade Companion</title><link rel="stylesheet" href="/mobile.css"></head>
<body><div id="root"></div><script type="module" src="/mobile.js"></script></body></html>`);
