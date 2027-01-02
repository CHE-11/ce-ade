import assert from "node:assert/strict";
import test from "node:test";
import { pickedLibrarySkills, remoteMentionHits, remotePrompt, remainingSkills } from "./remote-mentions.ts";

test("a bare @ and a folder click browse only the chat workspace, files first", async () => {
  const calls = [];
  const client = { call: async (op, args) => {
    calls.push([op, args]);
    return args.path ? [{ path: "src/main.ts" }] : [{ path: "src", directory: true }, { path: "README.md" }];
  } };
  const root = await remoteMentionHits(client, "worktree", "", 12);
  assert.deepEqual(root.map(hit => [hit.path, hit.folder, hit.indices]), [
    ["README.md", false, []], ["src", true, []],
  ]);
  const inside = await remoteMentionHits(client, "worktree", "src/", 12);
  assert.equal(inside[0].path, "src/main.ts");
  assert.deepEqual(calls, [
    ["entries", { workspace: "worktree", path: "" }],
    ["entries", { workspace: "worktree", path: "src" }],
  ]);
});

test("remote matches highlight the filename using character offsets and respect the picker limit", async () => {
  const client = { call: async (op, args) => {
    assert.equal(op, "search");
    assert.deepEqual(args, { workspace: "other", query: "tree", content: false });
    return { matches: [{ path: "🌲/Tree/TreeSettings.tsx" }, { path: "tree/folder.ts" }, { path: "tree.txt" }] };
  } };
  const hits = await remoteMentionHits(client, "other", "tree", 2);
  assert.deepEqual(hits.map(hit => hit.indices), [[7, 8, 9, 10], [0, 1, 2, 3]]);
});

const commands = [
  { id: "react", label: "React", skillScope: "library", skillFolder: "web/react" },
  { id: "review", label: "Review", skillScope: "library", skillFolder: "web/review" },
  { id: "private", label: "Private", skillScope: "project", skillFolder: "private" },
];

test("only explicitly picked Every project skills with remaining chips are shared", async () => {
  const text = "Check @skill:react @skill:review @skill:private /review";
  const reads = [];
  const read = async (project, scope, folder) => {
    reads.push([project, scope, folder]);
    return { name: "React", description: "For UI", body: "Check hooks.", path: "C:/private/library" };
  };
  assert.equal(await remotePrompt({ text, skills: [] }, read), text);
  const skills = pickedLibrarySkills(commands, ["@skill:react", "@skill:private"]);
  const prompt = await remotePrompt({ text, skills }, read);
  assert.deepEqual(reads, [[null, "library", "web/react"]]);
  assert.ok(prompt.includes("Check hooks.") && prompt.endsWith("<!-- end of skills -->\n\n" + text));
  assert.ok(!prompt.includes("C:/private"));
  assert.deepEqual(remainingSkills(skills, []), []);
});

test("folder selections are deduplicated, removable and bound to the original library folder", async () => {
  const picks = pickedLibrarySkills(commands, ["@skill:react", "@skill:review"]);
  assert.equal(picks.length, 2);
  const skills = remainingSkills([...picks, ...picks], [{ token: "skill:review" }]);
  assert.deepEqual(skills.map(s => s.folder), ["web/review"]);
  const draft = { text: "@skill:review", skills };
  await assert.rejects(remotePrompt(draft, async () => { throw Error("private path"); }), /Review.*select/i);
  await assert.rejects(remotePrompt(draft, async () => ({ name: "Other", body: "Unrelated" })), /Review.*select/i);
  await assert.rejects(remotePrompt(draft, async () => ({ name: "Review", body: "🌲".repeat(17000) })), /64 KiB/);
});
