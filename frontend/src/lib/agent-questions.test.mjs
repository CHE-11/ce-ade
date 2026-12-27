import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    const file = name.split("/").pop() ?? "";
    return next(name.startsWith("./") && !file.includes(".") ? name + ".ts" : name, context);
  },
});
const { cleanOptionLabel, isAskQuestionTool, questionForSession, questionSummaryFrom } = await import("./agent-questions.ts");
const { toolLabel } = await import("./agent-transcript-rows.ts");
hooks.deregister();

test("isAskQuestionTool matches built-in question tool variants", () => {
  assert.equal(isAskQuestionTool({ title: "ask_question" }), true);
  assert.equal(isAskQuestionTool({ title: "ce-ade-questions:ask_question" }), true);
  assert.equal(isAskQuestionTool({ title: "mcp__ce-ade-questions__ask_question" }), true);
  assert.equal(isAskQuestionTool({ title: "Tool call", rawInput: { server: "ce-ade-questions" } }), true);
  assert.equal(
    isAskQuestionTool({ title: "Tool call", rawInput: { questions: [{ question: "Which DB?" }] } }),
    true,
  );
  assert.equal(isAskQuestionTool({ title: "read_file", rawInput: { path: "a.ts" } }), false);
});

test("questionForSession requires a verified owner even while another chat is selected", () => {
  const req1 = {
    requestId: "q-1",
    turnId: "turn-1",
    project: "/repo/app",
    agent: "codex",
    session: "main",
    questions: [{ id: "q1", question: "Pick one", options: [], multiSelect: false }],
  };
  const req2 = {
    requestId: "q-2",
    turnId: null,
    project: "/repo/app",
    agent: null,
    session: null,
    questions: [{ id: "q1", question: "Fallback", options: [], multiSelect: false }],
  };

  assert.equal(
    questionForSession({ "q-1": req1 }, {
      project: "/repo/app",
      agent: "codex",
      sessionName: "main",
      turnId: "turn-1",
      active: { agent: "claude", name: "other" },
    }),
    req1,
  );

  assert.equal(
    questionForSession({ "q-1": req1 }, {
      project: "/repo/app",
      agent: "codex",
      sessionName: "main",
      turnId: null,
      active: { agent: "codex", name: "main" },
    }),
    req1,
  );

  assert.equal(
    questionForSession({ "q-1": req1 }, {
      project: "/repo/other",
      agent: "claude",
      sessionName: "side",
      turnId: "turn-99",
      active: { agent: "claude", name: "side" },
    }),
    null,
  );

  assert.equal(
    questionForSession({ "q-2": req2 }, {
      project: "/repo/app",
      agent: "claude",
      sessionName: "side",
      turnId: "turn-2",
      active: { agent: "codex", name: "main" },
      items: [{ kind: "tool", title: "ask_question", status: "in_progress" }],
    }),
    null,
  );

  assert.equal(
    questionForSession({ "q-2": req2 }, {
      project: "/repo/other",
      agent: "codex",
      sessionName: "main",
      turnId: "turn-2",
      active: { agent: "codex", name: "main" },
    }),
    null,
  );
});

test("concurrent questions stay with their own project, session and live turn in any order", () => {
  const a = { project: "/repo/app", agent: "codex", session: "main", turnId: "a", requestId: "1" };
  const b = { ...a, session: "side", turnId: "b", requestId: "2" };
  const view = { project: a.project, agent: a.agent, sessionName: a.session, turnId: "a",
    active: { agent: "codex", name: "side" } };
  for (const pending of [{ a, b }, { b, a }]) {
    assert.equal(questionForSession(pending, view), a);
    assert.equal(questionForSession(pending, { ...view, sessionName: "side", turnId: "b" }), b);
    for (const conflict of [{ project: "/other" }, { agent: "claude" }, { sessionName: "side" }, { turnId: "next" }]) {
      assert.equal(questionForSession(pending, { ...view, ...conflict }), null);
    }
  }
  assert.equal(questionForSession({ b }, view), null);
  assert.equal(questionForSession({ a: { ...a, turnId: null, session: null } },
    { ...view, active: { agent: "codex", name: "main" } }), null);
});

test("questionSummaryFrom parses waiting, answered, and skipped payloads", () => {
  const waiting = questionSummaryFrom({
    title: "ce-ade-questions:ask_question",
    status: "in_progress",
    rawInput: {
      title: "Auth options",
      questions: [{ question: "Which provider?", options: ["Clerk", "Auth0"] }],
    },
  });
  assert.deepEqual(waiting, {
    title: "Auth options",
    status: "waiting",
    items: [{ question: "Which provider?", answers: [] }],
  });

  const answered = questionSummaryFrom(
    {
      title: "ask_question",
      status: "completed",
      rawInput: { title: "Auth options", questions: [{ question: "Which provider?" }] },
    },
    JSON.stringify({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "answered",
            answers: [
              { id: "q1", question: "Which provider?", selected: ["Clerk", "SSO"], other: "Custom domain" },
            ],
            note: "Ship this week",
          }),
        },
      ],
    }),
  );
  assert.deepEqual(answered, {
    title: "Auth options",
    status: "answered",
    items: [{ question: "Which provider?", answers: ["Clerk", "SSO", "Other: Custom domain"] }],
    note: "Ship this week",
  });

  const skipped = questionSummaryFrom({
    title: "ask_question",
    status: "completed",
    rawInput: { questions: [{ question: "Which provider?" }] },
    rawOutput: { status: "skipped" },
  });
  assert.deepEqual(skipped, {
    title: null,
    status: "skipped",
    items: [{ question: "Which provider?", answers: [] }],
  });
});

test("cleanOptionLabel and toolLabel format question labels cleanly", () => {
  assert.deepEqual(cleanOptionLabel("(Recommended) SQLite"), { label: "SQLite", recommended: true });
  assert.deepEqual(cleanOptionLabel("Postgres (Recommended)"), { label: "Postgres", recommended: true });
  assert.deepEqual(cleanOptionLabel("MySQL"), { label: "MySQL", recommended: false });

  assert.equal(
    toolLabel({
      kind: "tool",
      id: "t1",
      turnId: "turn-1",
      title: "ce-ade-questions:ask_question",
      toolKind: "other",
      status: "completed",
      locations: [],
      content: [],
      rawInput: { title: "Clarify auth setup", questions: [{ question: "Provider?" }] },
      rawOutput: undefined,
    }),
    "Clarify auth setup",
  );

  assert.equal(
    toolLabel({
      kind: "tool",
      id: "t2",
      turnId: "turn-1",
      title: "ask_question",
      toolKind: "other",
      status: "in_progress",
      locations: [],
      content: [],
      rawInput: { questions: [{ question: "One?" }, { question: "Two?" }] },
      rawOutput: undefined,
    }),
    "Clarifying questions",
  );
});
