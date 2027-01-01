import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

test("UI source is free of garbled punctuation", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  // UTF-8 punctuation read as Windows-1252, including double-encoded separators.
  const garbled = /\u00e2(?:\u20ac|\u2020)|\u00c3\u201a|\u00c2\u00b7|\u00a6|\ufffd/u;
  const failures = [];
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue;
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (garbled.test(line)) failures.push(file + ":" + (index + 1));
    });
  }
  if (failures.length) {
    assert.fail("Possible UTF-8 corruption in desktop/frontend/src. Check the punctuation at:\n" + failures.join("\n"));
  }
});
