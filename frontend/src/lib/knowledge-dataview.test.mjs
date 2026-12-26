import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { runDataviewQuery } = await import("./knowledge-dataview.ts");
const { buildNote, linkNotes } = await import("./knowledge-index.ts");
hooks.deregister();

function notes() {
  return linkNotes([
    buildNote("Projects/Alpha.md", "/vault/Projects/Alpha.md", "---\nstatus: open\ntags: [work]\n---\n# Alpha\nSee [[Beta]]\n- [ ] Write draft\n", 2),
    buildNote("Projects/Beta.md", "/vault/Projects/Beta.md", "---\nstatus: done\ntags: [work]\n---\n# Beta\n- [x] Ship\n", 1),
    buildNote("Inbox.md", "/vault/Inbox.md", "# Inbox\n#home\n", 3),
  ]);
}

test("TABLE queries filter folder, tag and frontmatter", () => {
  const result = runDataviewQuery("TABLE status, file.mtime\nFROM \"Projects\"\nWHERE status = \"open\"\nSORT file.name ASC", notes());
  assert.equal(result.error, undefined);
  assert.deepEqual(result.rows.map(row => row.note.title), ["Alpha"]);
  assert.equal(result.rows[0].values.status, "open");
});

test("LIST, TASK and bad queries report useful results", () => {
  const listed = runDataviewQuery("LIST\nFROM #work\nLIMIT 1", notes());
  assert.equal(listed.rows.length, 1);
  const tasks = runDataviewQuery("TASK\nFROM \"Projects\"\nWHERE completed = \"false\"", notes());
  assert.deepEqual(tasks.rows.map(row => row.task?.text), ["Write draft"]);
  const bad = runDataviewQuery("SELECT *", notes());
  assert.match(bad.error ?? "", /LIST, TABLE, or TASK/);
});

test("OR, FLATTEN, GROUP BY and nested fields work", () => {
  const catalog = linkNotes([
    buildNote("Projects/Alpha.md", "/vault/Projects/Alpha.md", "---\nstatus: open\ntags: [work, home]\nmeta:\n  owner: Pat\n---\n# Alpha\n", 2),
    buildNote("Projects/Beta.md", "/vault/Projects/Beta.md", "---\nstatus: done\ntags: [work]\n---\n# Beta\n", 1),
    buildNote("Inbox.md", "/vault/Inbox.md", "# Inbox\n", 3),
  ]);
  const either = runDataviewQuery("LIST\nWHERE status = \"open\" OR status = \"done\"", catalog);
  assert.deepEqual(either.rows.map(row => row.note.title).sort(), ["Alpha", "Beta"]);
  const flat = runDataviewQuery("TABLE file.tags\nFROM \"Projects\"\nFLATTEN tags", catalog);
  assert.equal(flat.rows.length, 3);
  const grouped = runDataviewQuery("LIST\nFROM \"Projects\"\nGROUP BY status", catalog);
  assert.deepEqual(grouped.groups?.map(group => group.key), ["done", "open"]);
  const nested = runDataviewQuery("TABLE meta.owner\nWHERE meta.owner = \"Pat\"", catalog);
  assert.equal(nested.rows[0]?.values["meta.owner"], "Pat");
});
