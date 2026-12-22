import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_PERMISSIONS, normalizePermissionMode } from "./agent-security.ts";

test("composer protection modes are ordered and stable on reload", () => {
  assert.deepEqual(AGENT_PERMISSIONS.map(item => item.label), [
    "Read Only", "Read and Edit", "Full Access", "Custom Policy",
  ]);
  for (const {mode} of AGENT_PERMISSIONS) assert.equal(normalizePermissionMode(mode), mode);
});

test("legacy protection settings migrate without increasing access", () => {
  for (const value of ["deny-all", "approve-reads", "read-project-ask", null, undefined, "unknown"]) {
    assert.equal(normalizePermissionMode(value), "read-project-strict");
  }
  assert.equal(normalizePermissionMode("read-anywhere-edit-project"), "edit-project-ask");
  assert.equal(normalizePermissionMode("approve-all"), "full-access");
});
