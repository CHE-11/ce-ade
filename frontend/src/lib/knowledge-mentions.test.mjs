import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
// Load React before installing the extension resolver used by the shortcut imports.
import "react";
import ts from "../../node_modules/typescript/lib/typescript.js";

const hooks = registerHooks({
  resolve(name, context, next) {
    // Attachments reach the desktop bridge, which these pure helpers never call.
    if (name === "./agent-media") return { url: "data:text/javascript,export const mediaInfo = () => null;", shortCircuit: true };
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { knowledgePathToken, knowledgeSkillCommands, matchesSpacedQuery, mentionedKnowledgePaths, mentionedKnowledgeSkills, parseKnowledgeMention, pathsNamed } = await import("./knowledge-mentions.ts");
const paths = await import("./paths.ts");
const { noteContextPrompt } = await import("./knowledge-context.ts");
const { composeKnowledgePrompt } = await import("./knowledge-agent.ts");
const { transcriptPrompt } = await import("./transcript-prompt.ts");
hooks.deregister();

const skill = (folder, name, enabled = true) => ({ folder, name, description: "Draft notes.", path: `C:/vault/.ce-ade-vault/skills/${folder}/SKILL.md`, enabled });

test("@skill:name and /name select vault skills, including ones that are turned off", () => {
  const skills = [skill("writing", "Writing Notes"), skill("research", "research", false), skill("other", "other")];
  assert.deepEqual(knowledgeSkillCommands(skills).map(command => command.id), ["writing-notes", "research", "other"]);
  assert.deepEqual(mentionedKnowledgeSkills("@skill:writing-notes then /research", skills).map(item => item.folder), ["writing", "research"]);
  assert.deepEqual(mentionedKnowledgeSkills("writing-notes and @skill:missing", skills), []);
});

test("dropped paths survive the trip through a mention token", () => {
  const items = [
    { path: "C:\\vault\\Daily\\today.md", folder: false },
    { path: "C:\\vault\\My notes\\plan one.md", folder: false },
    { path: "C:\\vault\\Projects", folder: true },
    { path: "C:\\vault\\Data\\cost @ 2026.csv", folder: false },
    { path: "C:\\vault\\LICENSE", folder: false },
    { path: "C:\\vault\\Empty folder", folder: true },
    { path: "D:\\Other files\\brief.pdf", folder: false },
  ];
  const text = items.map(item => "@" + knowledgePathToken("C:\\vault", item)).join(" ") + " @skill:writing";
  assert.deepEqual(mentionedKnowledgePaths(text), [
    { path: "Daily/today.md", folder: false },
    { path: "My notes/plan one.md", folder: false },
    { path: "Projects", folder: true },
    { path: "Data/cost @ 2026.csv", folder: false },
    { path: "LICENSE", folder: false },
    { path: "Empty folder", folder: true },
    { path: "D:\\Other files\\brief.pdf", folder: false },
  ]);
});

test("typed path filters resolve to files and folders even without picking a suggestion", () => {
  assert.deepEqual(mentionedKnowledgePaths("@file:raw/data.csv @folder:plans @dir:plans/ @open:LICENSE @skill:writing"), [
    { path: "raw/data.csv", folder: false }, { path: "plans", folder: true }, { path: "LICENSE", folder: false },
  ]);
});

test("non-Markdown context uses file tools and keeps folder paths distinct", () => {
  const current = { path: "logs/app.txt", text: "first\nsecond", selection: { start: 6, end: 12 }, caret: null };
  const context = noteContextPrompt(current, "", 100);
  assert.match(context, /Current file: logs\/app.txt\nSelected text, lines 2-2/);
  assert.doesNotMatch(context, /read_note/);
  assert.match(noteContextPrompt({ ...current, path: "note.mdx" }, "", 100), /read_note/);
  const prompt = composeKnowledgePrompt({ text: "check these", skills: [], root: "C:/vault", context,
    files: ["C:/vault/logs/app.txt", "C:/vault/Empty folder/", "C:/vault/data.pdf"] });
  assert.match(prompt, /Attached files:\n- logs\/app.txt\n- Empty folder\/\n- data.pdf/);
});

test("vault suggestions find unindexed files and empty folders and respect agent ignores", async () => {
  const source = await readFile(new URL("./knowledge-path-search.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const entries = [
    { name: "Empty", relativePath: "Data/Empty", kind: "folder" },
    { name: "prices.csv", relativePath: "Data/prices.csv", kind: "file" },
    { name: "private.csv", relativePath: "Data/private.csv", kind: "file" },
  ];
  const bridge = {
    mentionSearch: async () => [],
    listDirectory: async (_, parent) => parent === "Data" ? entries : [],
    searchDirectory: async () => ({ entries }),
    agentPathBlocked: async (_, path) => path.includes("private") ? "blocked" : null,
    fileName: path => path.split("/").pop(),
  };
  const api = {};
  vm.runInNewContext(outputText, { exports: api, require: () => bridge });
  const find = async (query, kind) => Array.from(await api.vaultMentionSearch("C:/vault", query, kind, 12, []), hit => [hit.path, hit.folder]);
  assert.deepEqual(await find("Empty", "folders"), [["Data/Empty", true]]);
  assert.deepEqual(await find("Data/", "all"), [["Data/Empty", true], ["Data/prices.csv", false]]);
  assert.deepEqual(await find("csv", "files"), [["Data/prices.csv", false]]);
});

test("Knowledge chat resolves mixed Explorer drops by path and keeps media separate", async () => {
  const source = await readFile(new URL("../components/KnowledgeMode/KnowledgeChatPanel.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { resolveMentions };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const dropped = [
    { path: "Data/report.csv", folder: false }, { path: "Data/report.csv", folder: false },
    { path: "Empty folder", folder: true }, { path: "LICENSE", folder: false },
    { path: "pic.png", folder: false }, { path: "private.txt", folder: false },
  ];
  const bridge = {
    ...paths, mentionedKnowledgePaths, mentionedKnowledgeSkills,
    statPath: async (_, path) => ({ exists: true, folder: path === "Empty folder" }),
    agentPathBlocked: async (_, path) => path === "private.txt" ? "blocked" : null,
    mediaInfo: path => path.endsWith(".png") ? { kind: "image" } : null,
    mediaFromPath: async (_, path) => ({ media: { path, name: "pic.png", kind: "image", mime: "image/png" } }),
  };
  const panel = {};
  vm.runInNewContext(outputText, { exports: panel, require: () => bridge });
  const text = dropped.map(item => "@" + knowledgePathToken("/vault", item)).join(" ");
  const result = await panel.resolveMentions("/vault", text, []);
  assert.deepEqual(Array.from(result.files), ["/vault/Data/report.csv", "/vault/LICENSE"]);
  assert.deepEqual(Array.from(result.folders), ["/vault/Empty folder"]);
  assert.deepEqual(Array.from(result.attachments, item => item.path), ["/vault/pic.png"]);
  assert.match(result.errors.join(), /private.txt.*blocked/);
});

test("the @ search keeps going through spaces in a note name", () => {
  assert.deepEqual(parseKnowledgeMention("see @meeting no"), { start: 4, query: "meeting no", filter: null });
  assert.deepEqual(parseKnowledgeMention("@dir:My no"), { start: 0, query: "My no", filter: "dir" });
  assert.equal(parseKnowledgeMention("mail me@example.com about it"), null);
  assert.equal(parseKnowledgeMention("@today\nnext line"), null);
  assert.equal(matchesSpacedQuery("Work/Meeting notes.md", "meeting no"), true);
  assert.equal(matchesSpacedQuery("Work/Meeting notes.md", "meeting is late"), false);
});

test("a bare file or folder name finds its path", () => {
  const hits = [["Daily/today.md", false], ["Old/today.md.bak", false], ["Work/Plans", true], ["Work/plans.md", false]]
    .map(([path, folder]) => ({ path, folder, score: 0, indices: [] }));
  const find = (path, folder = false) => pathsNamed({ path, folder }, hits).map(item => item.path);
  assert.deepEqual(find("today.md"), ["Daily/today.md"]);
  assert.deepEqual(find("Today"), ["Daily/today.md"]);
  assert.deepEqual(find("daily/today"), ["Daily/today.md"]);
  assert.deepEqual(find("plans", true), ["Work/Plans"]);
  assert.deepEqual(find("plans"), ["Work/Plans"]);
  assert.deepEqual(find("toda"), []);
});

test("a named skill is sent in full and stays out of the saved message", () => {
  const writing = skill("writing", "writing");
  const input = { text: "@skill:writing polish @Daily/today.md", skills: [writing], root: "C:/vault", notePath: null, noteText: null, files: ["C:/vault/Daily/today.md"] };
  const prompt = composeKnowledgePrompt({ ...input, invoked: [{ skill: writing, body: "# Writing\n\nUse short sentences." }] });
  assert.match(prompt, /The user invoked these skills[^\n]*\n\n### writing\nFolder: C:\/vault\/\.ce-ade-vault\/skills\/writing\n# Writing/);
  assert.match(prompt, /Attached files:\n- Daily\/today\.md/);
  assert.equal(transcriptPrompt(prompt).text, input.text);
  const unread = composeKnowledgePrompt({ ...input, invoked: [{ skill: writing, body: null }] });
  assert.match(unread, /### writing\nRead C:\/vault\/.*SKILL\.md and follow it\./);
});

test("a vault tab dropped on the chat is attached without moving the tab", async () => {
  const window = Object.assign(new EventTarget(), { setTimeout });
  class Element extends EventTarget {
    closest(selector) {
      return selector === this.match ? this : null;
    }
    setPointerCapture() {}
  }
  const composer = Object.assign(new Element(), { id: "chat", match: "[data-agent-composer]" });
  const strip = Object.assign(new Element(), { match: "[data-knowledge-strip]", dataset: { knowledgeStrip: "p1" }, querySelectorAll: () => [] });
  let under = composer;
  const document = {
    body: { classList: { add() {}, remove() {} } },
    elementFromPoint: () => under,
    getElementById: id => id === "chat" ? composer : null,
  };
  const source = await readFile(new URL("./knowledge-tab-drag.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const drag = {};
  vm.runInNewContext(outputText, { exports: drag, require: () => ({}), window, document, Element, HTMLElement: Element, CustomEvent });
  const attached = [];
  const moved = [];
  composer.addEventListener("ce-ade-attach-path", event => attached.push(event.detail.path));
  drag.setKnowledgeTabDropHandler(drop => moved.push(drop.stripPaneId));
  function dragTab() {
    const point = { pointerId: 1, clientX: 0, clientY: 0 };
    drag.startKnowledgeTabGesture({ ...point, button: 0, currentTarget: new Element(), target: new Element() }, "C:/vault/a.pdf", "p1", "a.pdf");
    window.dispatchEvent(Object.assign(new Event("pointermove"), point, { clientX: 40 }));
    window.dispatchEvent(Object.assign(new Event("pointerup"), point, { clientX: 40 }));
  }
  dragTab();
  assert.deepEqual([attached, moved], [["C:/vault/a.pdf"], []]);
  under = strip;
  dragTab();
  assert.deepEqual([attached, moved], [["C:/vault/a.pdf"], ["p1"]]);
});
