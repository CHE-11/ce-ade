import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { searchVault, searchHighlights } = await import("./knowledge-search.ts");
const { setNoteProperty, parsePropertyInput } = await import("./knowledge-properties.ts");
const { applyTemplate, uniqueNoteName } = await import("./knowledge-templates.ts");
const { insertKnowledgeBlock, registerKnowledgeEditor } = await import("./knowledge-editors.ts");
const { forceLayout, localGraphIds } = await import("./knowledge-graph-layout.ts");
const { bindKnowledgeMouseNav, emptyNav, moveNav, pushNav } = await import("./knowledge-nav.ts");
const { extractSelection, formatMarkdownTable, mergeNotes, rewriteTag, rewriteWikiTargets, splitNoteByHeadings } = await import("./knowledge-refactor.ts");
const { buildNote, brokenLinks, linkNotes, orphanNotes, otherVaultFiles } = await import("./knowledge-index.ts");
hooks.deregister();

test("note components replace the selection in their own pane and append in Reading view", t => {
  const edits = [];
  const change = text => edits.push(text);
  const path = "/vault/A.mdx";
  const draft = "one\ntext\ntwo";
  t.after(registerKnowledgeEditor("left", {
    path, focused: () => false, selection: () => ({ start: 4, end: 8 }), caret: () => 8,
    replaceRange: (range, text) => edits.push({ ...range, text }),
  }));
  insertKnowledgeBlock("left", path, draft, "<Card />", change);
  insertKnowledgeBlock("right", path, draft, "- [ ] Task", change);
  assert.deepEqual(edits, [
    { start: 4, end: 8, text: "\n<Card />\n" },
    draft + "\n\n- [ ] Task\n",
  ]);
});

test("the initial Source caret inserts a block after frontmatter and keeps CRLF", t => {
  const path = "/vault/A.md";
  const properties = "---\r\ntitle: A\r\n---\r\n";
  t.after(registerKnowledgeEditor("source", {
    path, focused: () => false, selection: () => null, caret: () => 0,
    replaceRange: (range, text) => {
      assert.deepEqual(range, { start: properties.length, end: properties.length });
      assert.equal(text, "\r\n> [!note]\r\n>\r\n\r\n");
    },
  }));
  insertKnowledgeBlock("source", path, properties + "Body", "> [!note]\n> ", assert.fail);
});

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

test("vault search includes folders and comma-separated globs, with exclusions taking priority", () => {
  const catalog = [...notes(), buildNote("Projects/Old/Backup.mdx", "/vault/Backup.mdx", "# Backup", 1)];
  const paths = (include, exclude = "") => searchVault(catalog, "", { include, exclude }).map(hit => hit.note.path);
  assert.deepEqual(paths("./Projects/**/*.md, Inbox.md", "**/B?ta.md"), ["Projects/Alpha.md", "Inbox.md"]);
  assert.deepEqual(paths("Projects", "Old, **/Alpha.md"), ["Projects/Beta.md"]);
  assert.deepEqual(paths("*.mdx"), ["Projects/Old/Backup.mdx"]);
  assert.deepEqual(paths("", "Projects\\"), ["Inbox.md"]);
});

test("case and whole word apply to vault operators, exclusions and the matching snippet", () => {
  const catalog = [buildNote("Work/Plan.md", "/vault/Work/Plan.md", "#Work\nDRAFT\ndrafts\nédraft\ndraft_2\ndraft!", 1)];
  const options = { caseSensitive: true, wholeWord: true };
  assert.equal(searchVault(catalog, "draft", { wholeWord: true })[0].line, 2);
  assert.equal(searchVault(catalog, "tag:Work path:Work draft -Draft", options)[0].snippet, "draft!");
  assert.equal(searchVault(catalog, "tag:work", options).length, 0);
  assert.equal(searchVault(catalog, "file:Pla", options).length, 0);
  assert.equal(searchVault(catalog, "draft.", options).length, 0);
});

test("regex searches the complete expression, respects filters and reports invalid patterns", () => {
  const options = { regex: true, caseSensitive: true, wholeWord: true, include: "Projects" };
  assert.equal(searchVault(notes(), "Write (draft|report)$", options)[0].line, 6);
  assert.equal(searchVault(notes(), "write dra", options).length, 0);
  assert.equal(searchVault(notes(), "^# Inbox", options).length, 0);
  assert.throws(() => searchVault(notes(), "[", options), SyntaxError);
});

test("search highlights repeated text, phrases and overlapping terms without marking filters", () => {
  const highlight = searchHighlights('te "test case" -skip file:Plan path:Work tag:team');
  assert.deepEqual(highlight("Test case te skip Work Plan", "snippet"), [[0, 9], [10, 12]]);
  assert.deepEqual(highlight("Team Plan", "title"), [[0, 2], [5, 9]]);
  assert.deepEqual(highlight("Work/Plan.md", "path"), [[0, 4], [5, 9]]);
  assert.deepEqual(searchHighlights("line:a.b")("a.b axb a.b", "snippet"), [[0, 3], [8, 11]]);
  assert.deepEqual(searchHighlights("")("anything", "title"), []);
});

test("search highlights follow case, Unicode word boundaries and nonempty regex matches", () => {
  const words = searchHighlights("te", { wholeWord: true, caseSensitive: true });
  assert.deepEqual(words("Te éte te_2 te!", "heading"), [[12, 14]]);
  const pattern = searchHighlights("t(e|o)|(?=!)", { regex: true });
  assert.deepEqual(pattern("😀TE to!", "snippet"), [[2, 4], [5, 7]]);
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

test("mouse navigation retraces headings and previously visited tabs in visit order", () => {
  const editor = new EventTarget();
  const send = (type, props) => {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, props);
    return editor.dispatchEvent(event);
  };
  let nav = pushNav(emptyNav(), { paneId: "a", path: "A.md" });
  nav = pushNav(nav, { paneId: "a", path: "A.md", heading: "Details" }, 240);
  nav = pushNav(nav, { paneId: "b", path: "C.md" });
  nav = pushNav(nav, { paneId: "b", path: "B.md" });
  const unbind = bindKnowledgeMouseNav(editor, delta => {
    nav = moveNav(nav, delta)?.nav ?? nav;
  });
  const wheel = (deltaX, extra) => send("wheel", { deltaX, deltaY: 0, deltaMode: 0, ...extra });
  assert.equal(wheel(0, { deltaY: 100 }), true);
  assert.equal(wheel(-100, { ctrlKey: true }), true);
  assert.equal(wheel(-100, { shiftKey: true }), true);
  assert.equal(wheel(-2), true);
  assert.equal(send("mousedown", { button: 1 }), true);
  assert.equal(nav.index, 3);
  assert.equal(wheel(-100), false);
  wheel(-75); // Momentum from the same tilt.
  assert.equal(nav.stack[nav.index].path, "C.md");
  assert.equal(send("mousedown", { button: 3 }), false);
  assert.equal(send("mouseup", { button: 3 }), false);
  assert.equal(nav.stack[nav.index].heading, "Details");
  wheel(-1, { deltaMode: 1 });
  assert.equal(nav.stack[nav.index].scrollTop, 240);
  assert.equal(moveNav(nav, -1), null);
  wheel(100);
  assert.equal(nav.stack[nav.index].heading, "Details");
  send("mousedown", { button: 4 });
  assert.deepEqual(nav.stack[nav.index], { paneId: "b", path: "C.md" });
  unbind();
  assert.equal(wheel(1, { deltaMode: 1 }), true);
  assert.equal(send("mousedown", { button: 4 }), true);
  assert.equal(nav.index, 2);
  nav = pushNav(nav, { paneId: "b", path: "D.md" });
  assert.equal(moveNav(nav, 1), null);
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
