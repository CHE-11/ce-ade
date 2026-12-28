import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
async function load(path, mocks) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => mocks[id] ?? require(id) });
  return exports;
}

test("composer offers previews only for supported files and keeps removal available", async () => {
  const paths = await load("./paths.ts", { "./tree": {} });
  const mocks = {
    "../../lib/paths": paths,
    "../../lib/agent-media": await load("./agent-media.ts", {
      "./media-types": await load("./media-types.ts", { "./paths": paths }),
      "./paths": paths, "./agent-client": {}, "./stores/projects": {}, "@tauri-apps/plugin-dialog": {},
    }),
    "../../lib/tree": { domId: (prefix, id) => prefix + "-" + id },
    "../../lib/stores/projects": { workspaceProjects: () => null },
    "../../lib/git-client": {}, "../../lib/workbench-client": {},
    "../Editor/FileIcon": { FileIcon: () => null }, "../Editor/PdfPreview": {},
  };
  mocks["./AttachmentPreviewButton"] = await load("../components/Agent/AttachmentPreviewButton.tsx", mocks);
  const { AgentComposerAttachments } = await load("../components/Agent/AgentComposerAttachments.tsx", mocks);
  const html = renderToStaticMarkup(createElement(AgentComposerAttachments, {
    sid: id => id, project: "C:/repo",
    context: [
      { id: "pdf", path: "docs/guide.PDF" },
      { id: "image", path: "C:/external/logo.svg" },
      { id: "folder", path: "folder.png", folder: true },
      { id: "text", path: "notes.md" },
    ],
    media: [
      { id: "photo", path: "C:/temp/1.png", name: "paste.png", kind: "image", previewUrl: "blob:paste" },
      { id: "video", path: "C:/repo/demo.mp4", name: "demo.mp4", kind: "video" },
    ],
  }));
  assert.deepEqual([...html.matchAll(/aria-label="Preview ([^"]+)"/g)].map(match => match[1]),
    ["guide.PDF", "logo.svg", "paste.png", "demo.mp4"]);
  assert.equal(html.match(/aria-label="Remove /g).length, 6);
  assert.doesNotMatch(html, /<dialog/);
});
