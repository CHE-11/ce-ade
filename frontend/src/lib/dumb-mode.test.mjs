import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { FOLDER_FILE_LIMIT, FOLDER_TEXT_LIMIT, temporaryQuestion } from "./temporary-attachments.ts";

const reader = {
  name: path => path.split("/").at(-1),
  media: path => path.endsWith(".png"),
  binary: async (parent, name) => {
    assert.equal(parent + name, "/project/test.png");
    return { mime: "image/png", base64: "YWJj" };
  },
  document: async () => ({ file: { text: "saved" }, draft: "unsaved" }),
};

test("temporary questions include selected drafts and image bytes without absolute paths", async () => {
  const items = ["a.txt", "test.png"].map(name => ({ path: "/project/" + name }));
  const message = await temporaryQuestion("Explain", items, reader, new AbortController().signal);
  assert.match(message.text, /unsaved/);
  assert.doesNotMatch(message.text, /project/);
  assert.equal(message.question, "Explain");
  assert.deepEqual(message.names, ["a.txt", "test.png"]);
  assert.deepEqual(message.images, [{ mime: "image/png", data: "YWJj" }]);
});

test("empty drafts stay empty and binary files or cancellation prevent sending", async () => {
  const items = [{ path: "a.txt" }];
  const controller = new AbortController();
  const prepare = document => temporaryQuestion("Explain", items, { ...reader, document }, controller.signal);
  const message = await prepare(async () => ({ file: { text: "saved" }, draft: "" }));
  assert.doesNotMatch(message.text, /saved/);
  await assert.rejects(prepare(async () => ({ file: { binary: true } })), /binary/);
  controller.abort();
  await assert.rejects(prepare(reader.document), { name: "AbortError" });
});

const file = label => ({ label, path: "/project/" + label });
const ask = (mentions, document = reader.document) =>
  temporaryQuestion("Explain", [], { ...reader, document }, new AbortController().signal, mentions);

test("mentioned files and folders send relative paths and read each file once", async () => {
  const message = await ask([{ ...file("src"), folder: { files: [file("src/a.ts"), file("src/b.ts"), file("src/c.png")], more: false } }, file("src/a.ts")]);
  assert.equal(message.text.match(/"name":"src\/a\.ts"/g).length, 1);
  assert.match(message.text, /"name":"src\/b\.ts"/);
  assert.match(message.text, /"files":\["src\/a\.ts","src\/b\.ts","src\/c\.png"\]/);
  assert.doesNotMatch(message.text, /project/);
  assert.deepEqual(message.notes, ["src/: read 2 of 3 files"]);
});

test("a large folder is cut off and says so, and unreadable files do not block it", async () => {
  const files = Array.from({ length: FOLDER_FILE_LIMIT + 5 }, (_, i) => file(`src/${i}.ts`));
  const folder = [{ ...file("src"), folder: { files, more: true } }];
  assert.deepEqual((await ask(folder)).notes, [`src/: read ${FOLDER_FILE_LIMIT} of ${files.length}+ files`]);
  const big = await ask(folder, async path => {
    if (path.endsWith("/0.ts")) throw Error("locked");
    return { file: { text: "x".repeat(FOLDER_TEXT_LIMIT / 2) } };
  });
  assert.deepEqual(big.notes, [`src/: read 2 of ${files.length}+ files`]);
  await assert.rejects(ask([file("a.bin")], async () => ({ file: { binary: true } })), /binary/);
});

test("batch rename gives local tabs one swap without temporary names", async () => {
  const source = await readFile(new URL("../components/Panels/ExplorerPanel/BatchRename.ts", import.meta.url), "utf8");
  const moves = [];
  const imports = {
    paths: { fileName: path => path, projectKey: path => path, joinPath: (root, path) => root + "/" + path },
    editor: { useEditor: { getState: () => ({ project: null }) } },
    "workbench-client": {
      statPath: async () => ({ exists: true, folder: false }),
      renameProjectPath: async (_, from, to) => moves.push([from, to]),
    },
  };
  const exports = {};
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, crypto, require: id => imports[id.split("/").at(-1)] });
  const files = ["a", "b"].map(relativePath => ({ rootProject: "root", relativePath, isFolder: false }));
  await assert.rejects(exports.batchRename(files, "b\na", async () => {
    throw Error("Still saving");
  }), /Still saving/);
  assert.deepEqual(moves, []);
  await exports.batchRename(files, "b\na", async (changes, apply) => {
    assert.deepEqual(Array.from(changes, ({ from, to }) => [from, to]), [["a", "b"], ["b", "a"]]);
    assert.equal(moves.length, 0);
    await apply();
  });
  assert.equal(moves.length, 4);
  assert.deepEqual(moves.slice(2), [[moves[0][1], "b"], [moves[1][1], "a"]]);
});
