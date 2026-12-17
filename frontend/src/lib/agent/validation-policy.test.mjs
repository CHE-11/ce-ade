import assert from "node:assert/strict";
import test from "node:test";
import { diffDiagnosticsBaseline } from "./diagnostics.ts";
import {
  buildAdeJsonTemplate,
  computeVerificationOutcome,
  hasYamlTasks,
  recommendValidationChecks,
  selectValidationChecks,
  shouldAutoValidate,
  shouldTriggerAutoFix,
  validationFixMode,
  summarizeVerification,
} from "./validation-policy.ts";

const sampleProfile = {
  root: "/repo",
  packageManager: "pnpm",
  frameworks: ["Tauri", "React", "TypeScript", "Rust"],
  packages: [],
  tasks: [
    {
      id: "typecheck",
      name: "typecheck",
      command: "pnpm exec tsc --noEmit",
      cwd: "/repo/frontend",
      source: "ade.json",
      category: "validate",
      persistent: false,
      singleton: false,
      filePatterns: ["*.ts", "*.tsx"],
      inBeforeTurnComplete: true,
      detail: "TypeScript check",
    },
    {
      id: "rust-check",
      name: "rust-check",
      command: "cargo check",
      cwd: "/repo/src-tauri",
      source: "cargo",
      category: "validate",
      persistent: false,
      singleton: false,
      filePatterns: ["*.rs", "Cargo.toml"],
      inBeforeTurnComplete: true,
      detail: "Rust check",
    },
    {
      id: "package:ts-check",
      name: "TS Check",
      command: "pnpm exec tsc --noEmit",
      cwd: "/repo/frontend",
      source: "package.json",
      category: "validate",
      persistent: false,
      singleton: false,
      filePatterns: ["*.ts", "*.tsx"],
      inBeforeTurnComplete: false,
      detail: "Duplicate command",
    },
  ],
  hooks: {
    beforeTurnComplete: ["typecheck", "rust-check"],
    configured: true,
  },
  validation: { maxRetries: 2, timeoutSecs: 120, autoFix: false },
  ruleFiles: ["AGENTS.md"],
  configFile: ".ce-ade/ade.json",
  taskConfigFile: null,
  warnings: [],
};

const yamlProfile = {
  ...sampleProfile,
  taskConfigFile: ".ce-ade/tasks.yml",
  tasks: [
    { ...sampleProfile.tasks[0], id: "ce-ade:ts-check", name: "TS Check", source: "ce-ade", inBeforeTurnComplete: false },
    { ...sampleProfile.tasks[1], id: "ce-ade:rust-check", source: "ce-ade", inBeforeTurnComplete: false },
    { ...sampleProfile.tasks[0], id: "ce-ade:dev", name: "Run Dev", source: "ce-ade", command: "pnpm dev", persistent: true, inBeforeTurnComplete: false },
    { ...sampleProfile.tasks[0], id: "ce-ade:build", name: "Build", source: "ce-ade", category: "build", command: "pnpm build", inBeforeTurnComplete: false },
    sampleProfile.tasks[1],
  ],
};

test("selectValidationChecks filters by edited file patterns and deduplicates commands", () => {
  const tsOnly = selectValidationChecks(sampleProfile, ["frontend/src/App.tsx"]);
  assert.deepEqual(tsOnly.map((c) => c.id), ["typecheck"]);

  const rsOnly = selectValidationChecks(sampleProfile, ["src-tauri/src/lib.rs"]);
  assert.deepEqual(rsOnly.map((c) => c.id), ["rust-check"]);

  const fallback = selectValidationChecks(sampleProfile, ["README.md"]);
  assert.deepEqual(fallback.map((c) => c.id), ["typecheck", "rust-check"]);

  const deduped = selectValidationChecks(sampleProfile, [], ["typecheck", "package:ts-check"]);
  assert.deepEqual(deduped.map((c) => c.id), ["typecheck"]);
});

test("unmatched edits never expand inferred checks to the entire workspace", () => {
  const inferred = { ...sampleProfile, hooks: { configured: false, beforeTurnComplete: [] } };
  assert.deepEqual(selectValidationChecks(inferred, ["README.md"]), []);
  assert.deepEqual(selectValidationChecks(inferred, ["src/main.rs"]).map((c) => c.id), ["rust-check"]);
  assert.deepEqual(selectValidationChecks(inferred, []).map((c) => c.id), ["typecheck", "rust-check"]);
  assert.deepEqual(selectValidationChecks(inferred, ["README.md"], ["typecheck"]).map((c) => c.id), ["typecheck"]);
  assert.deepEqual(selectValidationChecks(inferred, [], []), []);
  assert.equal(shouldAutoValidate(inferred, false), false);
  assert.equal(shouldAutoValidate(inferred, true), true);
  assert.equal(shouldAutoValidate(sampleProfile, false), true);
});

test("YAML recommendations are separate from completion hooks and saved preferences", () => {
  for (const taskConfigFile of [".ce-ade/tasks.yml", ".ce-ade/tasks.yaml"]) {
    for (const configured of [true, false]) {
      const profile = {
        ...yamlProfile,
        taskConfigFile,
        hooks: { configured, beforeTurnComplete: ["ce-ade:ts-check", "rust-check"] },
      };
      assert.equal(hasYamlTasks(profile), true);
      assert.equal(shouldAutoValidate(profile, true), false);
      assert.equal(shouldAutoValidate(profile, false), false);
      assert.deepEqual(selectValidationChecks(profile, ["App.tsx"]), []);
      assert.deepEqual(selectValidationChecks(profile, [], null), []);
      assert.deepEqual(recommendValidationChecks(profile, ["App.tsx"]).map((c) => c.id), ["ce-ade:ts-check"]);
      assert.deepEqual(recommendValidationChecks(profile, ["README.md"]), []);
      assert.deepEqual(recommendValidationChecks(profile, []).map((c) => c.id), ["ce-ade:ts-check", "ce-ade:rust-check"]);
      assert.deepEqual(selectValidationChecks(profile, ["README.md"], ["TS Check"]).map((c) => c.id), ["ce-ade:ts-check"]);
      assert.deepEqual(selectValidationChecks(profile, [], ["ce-ade:rust-check"]).map((c) => c.command), ["cargo check"]);
      assert.deepEqual(selectValidationChecks(profile, [], []), []);
    }
  }
});

test("empty YAML files and older YAML snapshots cannot enable automatic checks", () => {
  const empty = { ...yamlProfile, tasks: [] };
  assert.equal(shouldAutoValidate(empty, true), false);
  assert.deepEqual(recommendValidationChecks(empty, []), []);
  assert.equal(shouldAutoValidate({ ...yamlProfile, taskConfigFile: null }, true), false);
  assert.equal(hasYamlTasks(sampleProfile), false);
});

test("empty commands are never scheduled", () => {
  const profile = { ...sampleProfile, tasks: [{ ...sampleProfile.tasks[0], command: "  " }] };
  assert.deepEqual(selectValidationChecks(profile, [], ["typecheck"]), []);
});

test("computeVerificationOutcome never marks failed, inconclusive, cancelled, or error-ridden runs as verified", () => {
  const passCheck = {
    id: "typecheck",
    name: "typecheck",
    command: "pnpm exec tsc --noEmit",
    cwd: "/repo",
    status: "passed",
    exitCode: 0,
    durationMs: 500,
    output: "",
    summary: "Passed",
    diagnosticCount: 0,
  };
  assert.equal(
    computeVerificationOutcome({ runId: "1", status: "passed", durationMs: 500, checks: [passCheck] }, []),
    "verified",
  );
  assert.equal(
    computeVerificationOutcome(
      { runId: "1", status: "passed", durationMs: 500, checks: [passCheck] },
      [{ path: "src/App.tsx", line: 10, column: 2, severity: "error", source: "ts", code: "2322", message: "bad type" }],
    ),
    "failed",
  );
  assert.equal(
    computeVerificationOutcome(
      { runId: "1", status: "failed", durationMs: 500, checks: [{ ...passCheck, status: "failed", exitCode: 2 }] },
      [],
    ),
    "failed",
  );
  assert.equal(
    computeVerificationOutcome(
      { runId: "1", status: "inconclusive", durationMs: 500, checks: [{ ...passCheck, status: "timedOut", exitCode: null }] },
      [],
    ),
    "inconclusive",
  );
  assert.equal(
    computeVerificationOutcome({ runId: "1", status: "cancelled", durationMs: 500, checks: [] }, []),
    "cancelled",
  );
  assert.equal(
    computeVerificationOutcome({ runId: "1", status: "passed", durationMs: 0, checks: [] }, []),
    "inconclusive",
  );
  for (const check of [
    { ...passCheck, status: "pending", exitCode: null },
    { ...passCheck, status: "running", exitCode: null },
    { ...passCheck, status: "error", exitCode: null },
    { ...passCheck, status: "skipped", exitCode: null },
    { ...passCheck, exitCode: null },
    { ...passCheck, exitCode: undefined },
    { ...passCheck, exitCode: 1 },
  ]) {
    const checks = [passCheck, check];
    assert.equal(computeVerificationOutcome({ runId: "1", status: "passed", durationMs: 500, checks }, []), "inconclusive");
    assert.doesNotMatch(summarizeVerification("verified", checks, []), /checks passed/);
  }
  assert.doesNotMatch(summarizeVerification("verified", [], []), /checks passed/);
  assert.match(summarizeVerification("verified", [passCheck], []), /1\/1 check passed/);
  assert.equal(
    computeVerificationOutcome({ runId: "1", status: "passed", durationMs: 500, checks: [passCheck, { ...passCheck, status: "cancelled", exitCode: null }] }, []),
    "cancelled",
  );
});

test("diffDiagnosticsBaseline separates pre-existing diagnostics from newly introduced errors", () => {
  const baseline = new Set(["src/existing.ts|4|1|preexisting error"]);
  const current = [
    { path: "src/existing.ts", line: 4, column: 1, severity: "error", source: "ts", code: "1", message: "preexisting error" },
    { path: "src/edited.ts", line: 12, column: 3, severity: "error", source: "ts", code: "2", message: "new error" },
    { path: "src/edited.ts", line: 15, column: 1, severity: "warning", source: "ts", code: "3", message: "warning only" },
  ];
  const { newErrors, preExistingCount } = diffDiagnosticsBaseline(baseline, current, ["src/edited.ts"]);
  assert.equal(preExistingCount, 1);
  assert.equal(newErrors.length, 1);
  assert.equal(newErrors[0].path, "src/edited.ts");
  assert.equal(newErrors[0].isNew, true);
});

test("automatic fixes keep the submitted Cheap ceiling and preserve regular Agent behavior", () => {
  const limits = { model: "selected", thinking: "low" };
  assert.deepEqual(validationFixMode(limits), { workMode: "cheap", cheap: limits });
  assert.deepEqual(validationFixMode(undefined), { workMode: "agent" });
});

test("shouldTriggerAutoFix enforces retry budget, user cancellation, and queued turns", () => {
  assert.equal(
    shouldTriggerAutoFix({ status: "failed", autoFix: true, attempt: 0, maxRetries: 2, hasQueuedUserTurns: false, userCancelled: false }),
    true,
  );
  assert.equal(
    shouldTriggerAutoFix({ status: "failed", autoFix: true, attempt: 2, maxRetries: 2, hasQueuedUserTurns: false, userCancelled: false }),
    false,
  );
  assert.equal(
    shouldTriggerAutoFix({ status: "failed", autoFix: true, attempt: 0, maxRetries: 2, hasQueuedUserTurns: true, userCancelled: false }),
    false,
  );
  assert.equal(
    shouldTriggerAutoFix({ status: "failed", autoFix: false, attempt: 0, maxRetries: 2, hasQueuedUserTurns: false, userCancelled: false }),
    false,
  );
  assert.equal(
    shouldTriggerAutoFix({ status: "inconclusive", autoFix: true, attempt: 0, maxRetries: 2, hasQueuedUserTurns: false, userCancelled: false }),
    false,
  );
});

test("templates preserve preferences without copying discovered tasks", () => {
  assert.deepEqual(JSON.parse(buildAdeJsonTemplate(sampleProfile)), { validation: sampleProfile.validation });
  assert.deepEqual(selectValidationChecks(sampleProfile, ["x.rs"], ["typecheck", "rust-check"], false).map(c => c.id), ["rust-check"]);
});

test("generated JSON never copies YAML commands or promotes recommendations to hooks", () => {
  for (const profile of [yamlProfile, { ...yamlProfile, tasks: [] }, { ...yamlProfile, taskConfigFile: null }]) {
    const parsed = JSON.parse(buildAdeJsonTemplate(profile));
    assert.deepEqual(parsed, { validation: profile.validation });
    assert.equal(Object.hasOwn(parsed, "tasks"), false);
    assert.equal(Object.hasOwn(parsed, "hooks"), false);
  }
});
