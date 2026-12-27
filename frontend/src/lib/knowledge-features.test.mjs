import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { searchVault } = await import("./knowledge-search.ts");
const { setNoteProperty, parsePropertyInput } = await import("./knowledge-properties.ts");
const { applyTemplate, uniqueNoteName } = await import("./knowledge-templates.ts");
const { forceLayout, localGraphIds } = await import("./knowledge-graph-layout.ts");
const { emptyNav, moveNav, pushNav } = await import("./knowledge-nav.ts");
const { extractSelection, formatMarkdownTable, mergeNotes, rewriteTag, rewriteWikiTargets, splitNoteByHeadings } = await import("./knowledge-refactor.ts");
const { buildNote, brokenLinks, linkNotes, orphanNotes, otherVaultFiles } = await import("./knowledge-index.ts");
hooks.deregister();

function notes() {
  return linkNotes([
    buildNote("Projects/Alpha.md", "/vault/Projects/Alpha.md", "---\ntags: [work]\n---\n# Alpha\nSee [[Beta]]\n- [ ] Write draft\nline hit\n", 2),
    buildNote("Projects/Beta.md", "/vault/Projects/Beta.md", "---\naliases: [Bee]\n---\n# Beta\n#home\n", 1),
    buildNote("Inbox.md", "/vault/Inbox.md", "# Inbox\n", 3),
  ]);
}

test("the file switcher adds attachments without duplicating notes or showing vault metadata and trash", () => {
  const paths = ["Notes/Plan.md", "Images\\map.png", "Draft.txt", ".ce-ade-vault/settings.json", ".trash/a.pdf", "Bin/a.pdf", "Binder/a.pdf"];
  assert.deepEqual(otherVaultFiles(paths, "Bin/"), ["Images/map.png", "Draft.txt", "Binder/a.pdf"]);
});

test("search operators filter tags, paths, phrases and exclusions", () => {
  const catalog = notes();
  assert.deepEqual(searchVault(catalog, "tag:work").map(hit => hit.note.title), ["Alpha"]);
  assert.deepEqual(searchVault(catalog, "path:Projects file:Beta").map(hit => hit.note.title), ["Beta"]);
  assert.deepEqual(searchVault(catalog, "\"Write draft\"").map(hit => hit.note.title), ["Alpha"]);
  assert.equal(searchVault(catalog, "line:hit")[0]?.line, 7);
  assert.equal(searchVault(catalog, "Alpha -draft").length, 0);
});

test("properties, templates and unique names stay markdown", () => {
  const next = setNoteProperty("# Title\n", "status", parsePropertyInput("text", "open"));
  assert.match(next, /status: open/);
  assert.equal(applyTemplate("{{title}} {{date}} {{yesterday}} {{tomorrow}} {{time}}", "Daily", new Date(2026, 11, 26, 9, 5, 0)), "Daily 2026-12-26 2026-12-25 2026-12-27 09:05");
  assert.match(uniqueNoteName("Note", new Date(2026, 11, 26, 9, 5, 6)), /^20261226090506 Note$/);
});

test("graph layout keeps every note and local neighbors", () => {
  const ids = Array.from({ length: 90 }, (_, index) => "n" + index);
  const points = forceLayout(ids, [{ from: "n0", to: "n1" }], 320, 280, 8);
  assert.equal(points.length, 90);
  const local = localGraphIds("A.md", [{ from: "A.md", to: "B.md" }, { from: "C.md", to: "D.md" }], 1);
  assert.deepEqual([...local].sort(), ["A.md", "B.md"]);
});

test("navigation history moves back and forward", () => {
  let nav = pushNav(emptyNav(), { paneId: "a", path: "A.md" });
  nav = pushNav(nav, { paneId: "a", path: "B.md" });
  const back = moveNav(nav, -1);
  assert.equal(back?.entry.path, "A.md");
  const forward = moveNav(back.nav, 1);
  assert.equal(forward?.entry.path, "B.md");
});

test("refactor helpers rewrite links, tags and notes", () => {
  assert.equal(rewriteWikiTargets("See [[Alpha]] and ![[Alpha#Head]]", target => target === "Alpha" ? "Projects/Alpha" : null), "See [[Projects/Alpha]] and ![[Projects/Alpha#Head]]");
  assert.match(rewriteTag("---\ntags: [work]\n---\n#work\n", "work", "job"), /#job/);
  const extracted = extractSelection("Hello world", 6, 11, "World");
  assert.equal(extracted.source, "Hello [[World]]");
  assert.match(mergeNotes("# A\n", "# B\nBody\n", "B"), /## B/);
  assert.equal(splitNoteByHeadings("# One\nA\n## Two\nB\n").length, 2);
  assert.match(formatMarkdownTable("|a|b|\n|---|---|\n|1|2|\n", 1), /\| a/);
});

test("broken links and orphans come from the vault index", () => {
  const catalog = notes();
  assert.equal(brokenLinks(catalog).length, 0);
  assert.deepEqual(orphanNotes(catalog).map(note => note.title), ["Inbox"]);
  const missing = linkNotes([buildNote("A.md", "/vault/A.md", "See [[Missing]]\n", 1)]);
  assert.equal(brokenLinks(missing)[0]?.target, "Missing");
});
