import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
// Load React before installing the extension resolver used by the shortcut imports.
import "react";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { applyKnowledgeEvent, composeKnowledgePrompt, parseSkillMarkdown, skillsCatalogPrompt } = await import("./knowledge-agent.ts");
hooks.deregister();

test("skill front matter supplies the catalog name and can disable a skill", () => {
  const skill = parseSkillMarkdown("---\nname: revision\ndescription: Tighten a draft.\nenabled: false\n---\n\n# Revision\n", "revision", "C:/vault/.ce-ade-vault/skills/revision/SKILL.md");
  assert.equal(skill.name, "revision");
  assert.equal(skill.description, "Tighten a draft.");
  assert.equal(skill.enabled, false);
  assert.equal(skillsCatalogPrompt([skill]), "");
});

test("writing prompt carries skills, the current note, and the user's words", () => {
  const skill = parseSkillMarkdown("---\nname: writing\ndescription: Draft notes.\n---\n", "writing", "C:/vault/.ce-ade-vault/skills/writing/SKILL.md");
  const prompt = composeKnowledgePrompt({
    text: "Summarize this note",
    skills: [skill],
    root: "C:/vault",
    context: "Current note: Daily/today.md",
    files: ["C:/vault/Daily/today.md"],
  });
  assert.match(prompt, /Skills from the user/);
  assert.match(prompt, /SKILL.md: C:\/vault\/.ce-ade-vault\/skills\/writing\/SKILL.md/);
  assert.match(prompt, /Current note: Daily\/today.md/);
  assert.match(prompt, /Summarize this note$/);
  assert.match(prompt, /write, read, and learn/);
});

test("stream chunks join into one reply and tool updates keep the title", () => {
  let items = applyKnowledgeEvent([], { turnId: "t1", message: { params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "Hello" } } } } });
  items = applyKnowledgeEvent(items, { turnId: "t1", message: { params: { update: { sessionUpdate: "agent_message_chunk", content: { text: " there" } } } } });
  items = applyKnowledgeEvent(items, { turnId: "t1", message: { params: { update: { sessionUpdate: "tool_call", toolCallId: "edit-1", title: "Edit note", status: "pending" } } } });
  items = applyKnowledgeEvent(items, { turnId: "t1", message: { params: { update: { sessionUpdate: "tool_call_update", toolCallId: "edit-1", status: "completed" } } } });
  assert.equal(items[0].kind, "message");
  assert.equal(items[0].kind === "message" ? items[0].text : "", "Hello there");
  assert.equal(items[1].kind === "tool" ? items[1].title : "", "Edit note");
  assert.equal(items[1].kind === "tool" ? items[1].status : "", "completed");
});
