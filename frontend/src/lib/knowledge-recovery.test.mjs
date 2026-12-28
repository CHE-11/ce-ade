import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const { outputText } = ts.transpileModule(readFileSync(new URL("./knowledge-vault-io.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function vault() {
  const files = new Map();
  const dependencies = {
    "./knowledge-vault": { VAULT_DIR: ".ce-ade-vault" },
    "./knowledge-wiki": { slashPath: path => path.replaceAll("\\", "/") },
    "./git-client": {
      listDirectory: async (_, folder) => [...files.keys()]
        .filter(path => path.slice(0, path.lastIndexOf("/")) === folder)
        .map(path => ({ kind: "file", name: path.slice(folder.length + 1) })),
    },
    "./workbench-client": {
      statPath: async (_, folder) => ({ exists: [...files.keys()].some(path => path.startsWith(folder + "/")) }),
      writeTextFile: async ({ path, text }) => {
        assert.ok(!files.has(path), "Never overwrite a version");
        files.set(path, text);
        return { conflict: false };
      },
      readTextFile: async (_, path) => ({ text: files.get(path) }),
      deleteProjectPath: async (_, path) => files.delete(path),
    },
  };
  const io = {};
  new Function("exports", "require", outputText)(io, name => dependencies[name] ?? {});
  return { ...io, files, dependencies };
}

test("saving and restoring a nested note preserves its last contents, including empty text", async () => {
  const { files, saveWithRecovery, listNoteSnapshots, readVaultText } = vault();
  const note = "Ideas/First.md";
  let disk = "";
  const save = text => saveWithRecovery("root", note, disk, { limit: 1, restoring: true, warn: assert.fail }, async () => disk = text);
  assert.deepEqual(await listNoteSnapshots("root", note), []);
  await save("first edit");
  const [empty] = await listNoteSnapshots("root", "Ideas\\First.md");
  assert.equal(await save(await readVaultText("root", empty.path)), "");
  assert.equal(disk, "");
  const [previous] = await listNoteSnapshots("root", note);
  assert.equal(await readVaultText("root", previous.path), "first edit");
  assert.equal(files.size, 1);
  assert.deepEqual(await listNoteSnapshots("root", "Ideas__First.md"), []);
});

test("legacy snapshots survive a conflict and retention only prunes snapshot files", async () => {
  const { files, saveWithRecovery, listNoteSnapshots } = vault();
  const old = ".ce-ade-vault/history/Ideas__First.md/";
  files.set(old + "100.md", "older");
  files.set(old + "200.md", "newer");
  files.set(old + "README.md", "unrelated");
  const list = () => listNoteSnapshots("root", "Ideas/First.md");
  assert.deepEqual((await list()).map(item => item.stamp), [200, 100]);
  const save = write => saveWithRecovery("root", "Ideas/First.md", "now", { limit: 1, restoring: true, warn: assert.fail }, write);
  await assert.rejects(save(async () => { throw new Error("Conflict"); }), /Conflict/);
  assert.equal(files.get(old + "100.md"), "older");
  assert.equal(files.get(old + "200.md"), "newer");
  await save(async () => "saved");
  assert.equal((await list()).length, 1);
  assert.equal(files.get(old + "README.md"), "unrelated");
});

test("Recovery distinguishes inaccessible folders and unreadable versions from empty notes", async () => {
  const { files, dependencies, listNoteSnapshots, readVaultText } = vault();
  const path = ".ce-ade-vault/recovery/Test.md/100.md";
  files.set(path, "test");
  dependencies["./git-client"].listDirectory = async () => { throw new Error("Access denied"); };
  await assert.rejects(listNoteSnapshots("root", "Test.md"), /Access denied/);
  dependencies["./workbench-client"].readTextFile = async () => ({ tooLarge: true, text: "" });
  await assert.rejects(readVaultText("root", path), /cannot be read/);
});

test("snapshot failures warn on normal saves and stop a restore before replacing the note", async () => {
  const { dependencies, saveWithRecovery } = vault();
  dependencies["./workbench-client"].writeTextFile = async () => { throw new Error("Read only"); };
  const warnings = [];
  let writes = 0;
  const save = restoring => saveWithRecovery("root", "Test.md", "previous", {
    limit: 20, restoring, warn: message => warnings.push(message),
  }, async () => ++writes);
  assert.equal(await save(false), 1);
  assert.match(warnings[0], /Test.md.*Read only/);
  await assert.rejects(save(true), /Read only/);
  assert.equal(writes, 1);
});
