import assert from "node:assert/strict";
import test from "node:test";
import { fileAttachment } from "./standalone-context.ts";

test("standalone chat rejects siblings and folder attachments", () => {
  assert.throws(() => fileAttachment("/a/x", "", [{path:"/a/y", folder:false}]));
  assert.throws(() => fileAttachment("/a/x", "", [{path:"/a", folder:true}]));
});
import { companionApprovalDetail, isTaskRunTool, permissionForSession, watchingPermissionTurn } from "./agent-permissions.ts";

test("isTaskRunTool matches built-in tasks run_task variants", () => {
  assert.equal(isTaskRunTool({ kind: "tool", title: "run_task", status: "in_progress" }), true);
  assert.equal(isTaskRunTool({ kind: "tool", title: "tasks:run_task", status: "in_progress" }), true);
  assert.equal(isTaskRunTool({ kind: "tool", title: "mcp__tasks__run_task", status: "pending" }), true);
  assert.equal(
    isTaskRunTool({ kind: "tool", title: "Tool call", status: "pending", rawInput: { server: "tasks" } }),
    true,
  );
  assert.equal(isTaskRunTool({ kind: "tool", title: "read_file", status: "completed" }), false);
});

test("permissionForSession routes by turnId, owner tuple, and unrouted task fallback", () => {
  const acpReq = {
    requestId: "perm-1",
    turnId: "turn-1",
    source: "acp",
    toolCall: { title: "Edit file", kind: "edit" },
    prompt: "Allow edit?",
  };
  const taskReq = {
    requestId: "task-perm-2",
    turnId: null,
    project: "C:\\Repo\\App",
    agent: null,
    session: null,
    source: "task",
    toolCall: { title: "Run terminal task: test", kind: "execute", rawInput: { command: "pnpm test" } },
    prompt: "Run this agent command in the built-in terminal?",
  };
  const routedTaskReq = {
    ...taskReq,
    requestId: "task-perm-3",
    turnId: "turn-3",
    agent: "claude",
    session: "side",
  };

  assert.equal(
    permissionForSession({ "perm-1": acpReq }, {
      project: "C:\\Repo\\App",
      agent: "codex",
      sessionName: "main",
      turnId: "turn-1",
      active: { agent: "claude", name: "other" },
    }),
    acpReq,
  );

  assert.equal(
    permissionForSession({ "task-perm-3": routedTaskReq }, {
      project: "c:/Repo/App",
      agent: "claude",
      sessionName: "side",
      turnId: null,
      active: { agent: "codex", name: "main" },
    }),
    routedTaskReq,
  );

  // A task with an explicit owner and no turn ID must not follow focus.
  const owned = { ...routedTaskReq, turnId: null };
  const active = { agent: "codex", name: "main" };
  const context = { project: taskReq.project, active, turnId: null };
  assert.equal(permissionForSession({ owned }, { ...context, agent: "codex", sessionName: "main" }), null);
  assert.equal(permissionForSession({ owned }, { ...context, agent: "claude", sessionName: "side" }), owned);

  // Unrouted task request falls back to session with pending run_task tool or active session in same project.
  assert.equal(
    permissionForSession({ "task-perm-2": taskReq }, {
      project: "c:/repo/app/",
      agent: "claude",
      sessionName: "side",
      turnId: "turn-2",
      active: { agent: "codex", name: "main" },
      items: [{ kind: "tool", title: "tasks:run_task", status: "in_progress" }],
    }),
    taskReq,
  );

  assert.equal(
    permissionForSession({ "task-perm-2": taskReq }, {
      project: "C:\\Repo\\Other",
      agent: "codex",
      sessionName: "main",
      turnId: "turn-2",
      active: { agent: "codex", name: "main" },
    }),
    null,
  );
});

test("terminal task approvals notify companion and treat a hidden transcript as unwatched", async () => {
  assert.deepEqual(
    companionApprovalDetail("C:\\Repo\\App", "claude", "main"),
    { project: "C:\\Repo\\App", agent: "claude", session: "main", event: "approval" },
  );
  assert.equal(companionApprovalDetail(null, "claude", "main"), null);
  assert.equal(companionApprovalDetail("C:\\Repo\\App", "", "main"), null);

  const visible = new Set(['[data-visible-agent-turn="turn-3"]']);
  const query = (selector) => visible.has(selector) ? {} : null;
  assert.equal(watchingPermissionTurn("turn-3", query), true);
  assert.equal(watchingPermissionTurn("turn-other", query), false);
  assert.equal(watchingPermissionTurn(null, query), false);

  const { readFile } = await import("node:fs/promises");
  const store = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
  const apply = store.slice(store.indexOf("applyPermissionRequest: (request) => {"), store.indexOf("clearPermissionRequest: (requestId)"));
  assert.match(apply, /companionApprovalDetail\(project, agent, session\)/);
  assert.match(apply, /watchingPermissionTurn\(request\.turnId\)/);
  assert.doesNotMatch(apply, /project && request\.source !== "task"/);
});
