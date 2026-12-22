import assert from "node:assert/strict";
import { test } from "node:test";
import { allFolderKeys, displayRows, endpointRows, groupRows, searchRows, sortedRows } from "./rows.ts";
import { annotations, frontendLinkAt } from "../../../lib/endpointer-annotations.ts";

const route = label => ({ root: "project", path: "routes.ts", line: 1, side: "backend", label });
const calls = (label, count) => Array.from({ length: count }, (_, line) => ({
  ...route(label), side: "frontend", path: "client.ts", line: line + 1,
}));
const items = endpointRows([
  route("POST /items/2"), route("GET /items/10"), route("GET /items/2"),
  ...calls("GET /items/2", 10), ...calls("POST /items/2", 2), ...calls("GET /missing", 1),
]);
const routes = items.filter(row => row.side === "backend");

test("current file highlights only local occurrences and retains cross-file counts", () => {
  const items = [route("GET /api/users"), ...calls("GET /api/users", 2), { ...calls("GET /api/users", 1)[0], root: "other" }];
  const rows = endpointRows(items, item => item.root === "project" && item.path === "client.ts");
  assert.deepEqual(rows.map(row => row.current), [false, true, true, false]);
  const filtered = groupRows(rows, true);
  assert.equal(filtered.preferred, "frontend");
  assert.equal(filtered.backend.length, 0);
  assert.deepEqual(filtered.frontend.map(row => row.matches), [1, 1]);
  assert.equal(groupRows(rows, false).backend[0].matches, 3);
  assert.equal(groupRows(endpointRows(items), true).frontend.length, 0);
});

test("frontend route text links to the matching method and path, excluding the quotes", () => {
  const path = "/api/v1/accounting/accounts-receivable";
  const text = '  // ENDPOINTER <frontend> method: "GET", endpoint: "' + path + '"';
  const [link] = annotations(text);
  assert.equal(text.slice(link.startColumn - 1, link.endColumn - 1), path);
  assert.equal(frontendLinkAt(text, link.startColumn, false), "GET " + path);
  assert.equal(frontendLinkAt(text, link.endColumn - 1, false), "GET " + path);
  assert.equal(frontendLinkAt(text, 4, false), undefined);
  assert.equal(frontendLinkAt(text, 4, true), "GET " + path);
  assert.equal(frontendLinkAt(text.replace("frontend", "backend"), link.startColumn, false), undefined);
});

test("search combines method, route and source terms without changing match counts", () => {
  assert.deepEqual(searchRows(items, "  /ITEMS/2  get routes.ts "), [routes[2]]);
  assert.equal(searchRows(items, "client.ts GET /items/2").length, 10);
  assert.equal(searchRows(routes, "post /items/10").length, 0);
  assert.equal(searchRows(routes, "   "), routes);
  assert.equal(routes[2].matches, 10);
});

test("collapse all includes hidden descendants and expand all restores every route", () => {
  const rows = endpointRows(["GET /a/b/c", "POST /d/e", "GET /"].map(route));
  const closed = allFolderKeys(rows);
  assert.deepEqual([...closed], ["/a", "/a/b", "/d"]);
  assert.deepEqual(displayRows(rows, true, closed).map(entry => entry.name), ["a", "d", "/"]);
  closed.delete("/a");
  assert.deepEqual(displayRows(rows, true, closed).map(entry => entry.name), ["a", "b", "d", "/"]);
  assert.deepEqual(displayRows(rows, true, new Set()).filter(entry => entry.row).map(entry => entry.row), rows);
});

test("tree keeps parent routes, duplicate paths and original navigation targets", () => {
  const rows = endpointRows([
    route("GET /"), route("GET /api/users"), route("POST /api/users/:id"),
    { ...route("GET /api/users/:id"), line: 42 }, route("GET /api/tools/?next=/a/b"),
  ]);
  const tree = displayRows(rows, true, new Set());
  assert.deepEqual(tree.map(item => [item.name, item.depth]), [
    ["/", 0], ["api", 0], ["users", 1], ["users", 1], [":id", 2], [":id", 2], ["tools/?next=/a/b", 1],
  ]);
  assert.equal(tree[1].count, 4);
  assert.equal(tree[3].key, "/api/users");
  assert.equal(tree[3].count, 2);
  assert.equal(tree[5].row, rows[3]);
  assert.equal(tree[5].row.line, 42);
});

test("collapsing a folder only hides its descendants and leaves the list intact", () => {
  const rows = endpointRows(["GET /a/users/1", "POST /b/users/1", "GET /a/users/2"].map(route));
  const closed = new Set(["/a/users"]);
  const tree = displayRows(rows, true, closed);
  assert.deepEqual(tree.filter(item => item.row).map(item => item.row), [rows[1]]);
  assert.deepEqual(displayRows(rows, false, closed).map(item => item.name), rows.map(row => row.endpoint));
});

test("matches require the same method and endpoint in the opposite view", () => {
  assert.deepEqual(routes.map(row => row.matches), [2, 0, 10]);
  assert.equal(items[3].matches, 1);
  assert.equal(items.at(-1).matches, 0);
});

test("all three headers sort in both directions without changing the index", () => {
  for (const [column, expected] of Object.entries({
    method: ["GET", "GET", "POST"],
    endpoint: ["/items/2", "/items/2", "/items/10"],
    matches: [0, 2, 10],
  })) {
    const values = descending => sortedRows(routes, { column, descending }).map(row => row[column]);
    assert.deepEqual(values(false), expected);
    assert.deepEqual(values(true), [...expected].reverse());
  }
  assert.deepEqual(routes.map(row => row.matches), [2, 0, 10]);
});
