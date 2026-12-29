import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../components/Panels/ExplorerPanel/BatchRename.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function fixture(failAt) {
  const disk = new Map([["a", true], ["a/x.txt", false], ["b", true], ["v.1", true]]);
  const initial = new Map(disk);
  const history = [];
  let moves = 0;
  const stubs = {
    useEditor: { getState: () => ({ project: null }) },
    fileName: path => path.split("/").at(-1),
    joinPath: (root, path) => root + "/" + path,
    projectKey: path => path,
    statPath: async (_, path) => ({ exists: disk.has(path), folder: disk.get(path) }),
    renameProjectPath: async (_, from, to) => {
      if (++moves === failAt) throw new Error("move failed");
      history.push([from, to]);
      assert.ok(disk.has(from) && !disk.has(to));
      for (const [path, folder] of [...disk]) {
        if (path !== from && !path.startsWith(from + "/")) continue;
        disk.delete(path);
        disk.set(to + path.slice(from.length), folder);
      }
    },
  };
  const exports = {};
  new Function("exports", "require", outputText)(exports, () => stubs);
  const rename = (paths, names) => exports.batchRename(paths.map(relativePath => ({
    rootProject: "root", relativePath, isFolder: disk.get(relativePath),
  })), names);
  return { disk, initial, rename, history };
}

test("folder swaps carry nested files with them", async () => {
  const { disk, rename } = fixture();
  await rename(["a", "b"], "b\na");
  assert.deepEqual([...disk.keys()].sort(), ["a", "b", "b/x.txt", "v.1"]);
});

test("two files can swap names without leaving temporary paths", async () => {
  const { disk, rename, history } = fixture();
  disk.set("a/y.txt", false);
  await rename(["a/x.txt", "a/y.txt"], "y.txt\nx.txt");
  assert.equal(history.length, 4);
  assert.deepEqual(history.slice(2), [[history[0][1], "a/y.txt"], [history[1][1], "a/x.txt"]]);
  assert.deepEqual([...disk.keys()].sort(), ["a", "a/x.txt", "a/y.txt", "b", "v.1"]);
});

test("nested selections preserve line order and suffix dotted folders at the end", async () => {
  const { disk, rename } = fixture();
  await rename(["a", "a/x.txt"], "v.1\ny.txt");
  assert.deepEqual([...disk.keys()].sort(), ["b", "v.1", "v.1_1", "v.1_1/y.txt"]);
});

test("failed parent rename restores the original child name", async () => {
  const { disk, initial, rename } = fixture(4);
  await assert.rejects(rename(["a", "a/x.txt"], "c\ny.txt"), /move failed/);
  assert.deepEqual(disk, initial);
});
