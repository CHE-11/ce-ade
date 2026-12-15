import assert from "node:assert/strict";
import test from "node:test";
import { diffDiagnosticsBaseline } from "./diagnostics.ts";
import {
  buildAdeJsonTemplate,
  computeVerificationOutcome,
  selectValidationChecks,
  shouldTriggerAutoFix,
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
      id: "ce-ade:ts-check",
      name: "TS Check",
      command: "pnpm exec tsc --noEmit",
      cwd: "/repo/frontend",
      source: "ce-ade",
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
  warnings: [],
};

test("selectValidationChecks filters by edited file patterns and deduplicates commands", () => {
  const tsOnly = selectValidationChecks(sampleProfile, ["frontend/src/App.tsx"]);
  assert.deepEqual(tsOnly.map((c) => c.id), ["typecheck"]);

  const rsOnly = selectValidationChecks(sampleProfile, ["src-tauri/src/lib.rs"]);
  assert.deepEqual(rsOnly.map((c) => c.id), ["rust-check"]);

  const fallback = selectValidationChecks(sampleProfile, ["README.md"]);
  assert.deepEqual(fallback.map((c) => c.id), ["typecheck", "rust-check"]);

  const deduped = selectValidationChecks(sampleProfile, [], ["typecheck", "ce-ade:ts-check"]);
  assert.deepEqual(deduped.map((c) => c.id), ["typecheck"]);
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

test("buildAdeJsonTemplate generates valid JSON with hooks", () => {
  const parsed = JSON.parse(buildAdeJsonTemplate(sampleProfile));
  assert.deepEqual(parsed.hooks.beforeTurnComplete, ["typecheck", "rust-check"]);
  assert.equal(parsed.tasks.typecheck.command, "pnpm exec tsc --noEmit");
});
