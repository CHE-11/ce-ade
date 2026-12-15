import assert from "node:assert/strict";
import test from "node:test";
import { createDeepSearch } from "./deep-search.ts";
import { formatAgentContext, resolveAttachedPath } from "./agent-context.ts";

const project = (id) => ({ id, name: id, path: "/" + id, localPath: true });
const hit = (path, score) => ({ path, score, indices: [0] });
const watch = () => ({ ready: Promise.resolve(), release() {} });
const index = async () => ({ ready: true });
const signal = new AbortController().signal;

test("chat matches preserve folders and distinguish local and cross-project attachments", async () => {
  const session = createDeepSearch(["a", "b"].map(project), watch, index, async root => [
    { ...hit("src", 8), folder: true },
    { ...hit("src/index.ts", 5), folder: false },
  ]);
  const { hits } = await session.find("src", signal);
  const attachments = hits.map(match => {
    const { contextPath } = resolveAttachedPath("/a", false, match.owner.path, match.path);
    return formatAgentContext({ path: contextPath, folder: match.folder, startLine: null, endLine: null, language: "", text: null });
  });
  assert.deepEqual(attachments, ["@src/", "@/b/src/", "@src/index.ts", "@/b/src/index.ts"]);
  session.close();
});

test("keeps duplicate paths with distinct owners and ranks globally across local roots", async () => {
  const roots = [project("b"), project("a"), { ...project("remote"), localPath: false }];
  const session = createDeepSearch(roots, watch, index, async (root, query) => {
    assert.equal(query, "main");
    return [hit("src/main.ts", 5), ...(root === "/b" ? [hit("main.js", 9)] : [])];
  });
  const result = await session.find("main", signal);
  assert.equal(result.total, 2);
  assert.deepEqual(result.hits.map(h => [h.owner.path, h.path]), [
    ["/b", "main.js"], ["/a", "src/main.ts"], ["/b", "src/main.ts"],
  ]);
  session.close();
});

test("limits combined matches to the best 60", async () => {
  const session = createDeepSearch(["a", "b"].map(project), watch, index, async (root, query, limit) =>
    Array.from({ length: limit }, (_, i) => hit(String(i), i * 2 + Number(root === "/b"))));
  const { hits } = await session.find("", signal);
  assert.deepEqual(hits.map(h => h.score), Array.from({ length: 60 }, (_, i) => 119 - i));
  session.close();
});

test("isolates unavailable roots, distinguishes empty matches and total failure", async () => {
  const session = createDeepSearch(["a", "b"].map(project), watch,
    async root => ({ ready: root === "/a" }), async (_, query) => {
      if (query === "error") throw Error("offline");
      return query === "empty" ? [] : [hit(query, 1)];
    });
  const partial = await session.find("file", signal);
  assert.equal(partial.failed, 1);
  assert.equal(partial.hits[0].owner.id, "a");
  assert.deepEqual(await session.find("empty", signal), { hits: [], failed: 1, total: 2 });
  assert.deepEqual(await session.find("error", signal), { hits: [], failed: 2, total: 2 });
  session.close();
});

test("bounds overlapping searches, stops obsolete work and releases each watch once", async () => {
  let active = 0, peak = 0, released = 0;
  const first = new AbortController();
  const roots = Array.from({ length: 9 }, (_, i) => project(String(i)));
  const session = createDeepSearch(roots, () => ({ ...watch(), release() { released++; } }), index, async (_, query) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return [hit(query, 1)];
  });
  const old = session.find("old", first.signal);
  await new Promise(resolve => setImmediate(resolve));
  first.abort();
  const fresh = session.find("new", signal);
  assert.ok((await old).hits.length <= 4);
  assert.deepEqual((await fresh).hits.map(h => h.path), Array(9).fill("new"));
  assert.equal(peak, 4);
  session.close();
  assert.equal(released, 9);
});
