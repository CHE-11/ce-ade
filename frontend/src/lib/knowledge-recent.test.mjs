import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { readRecentVaults, rememberVault, vaultName } = await import("./knowledge-recent.ts");
hooks.deregister();

const KEY = "ce-ade.knowledge-vaults";
let store;
beforeEach(() => {
  store = new Map();
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => void store.set(key, value),
  };
});

test("the last opened vault comes first and is listed once", () => {
  assert.deepEqual(readRecentVaults(), []);
  rememberVault("/notes/a");
  rememberVault("/notes/b");
  assert.deepEqual(rememberVault("/notes/a/"), ["/notes/a/", "/notes/b"]);
  assert.deepEqual(readRecentVaults(), ["/notes/a/", "/notes/b"]);
});

test("the list keeps the ten most recent vaults", () => {
  for (let index = 0; index < 12; index++) rememberVault("/notes/" + index);
  const saved = readRecentVaults();
  assert.equal(saved.length, 10);
  assert.equal(saved[0], "/notes/11");
  assert.equal(saved.at(-1), "/notes/2");
});

test("damaged storage reads as usable entries only", () => {
  for (const damaged of ["{", "null", "{}", "\"text\""]) {
    store.set(KEY, damaged);
    assert.deepEqual(readRecentVaults(), []);
  }
  store.set(KEY, JSON.stringify([null, "", 4, "/notes/a"]));
  assert.deepEqual(readRecentVaults(), ["/notes/a"]);
});

test("a full or blocked store does not stop a vault from opening", () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  assert.deepEqual(rememberVault("/notes/a"), ["/notes/a"]);
});

test("a vault at a drive root still has a name", () => {
  assert.equal(vaultName("C:\\Notes\\Work"), "Work");
  assert.equal(vaultName("/"), "/");
});
