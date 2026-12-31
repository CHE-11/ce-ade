import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

async function loadTs(fileName, modules = {}) {
  const source = await readFile(new URL(fileName, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {} });
  return exports;
}

const providerUsage = await loadTs("./provider-usage.ts");
const { primaryQuotaWindow, summarizeProviderUsage, summarizeAllProviders } = await loadTs("./ai-usage-status.ts", {
  "./provider-usage": providerUsage,
});

function windowRow(overrides = {}) {
  return {
    id: "5h",
    label: "5-hour window",
    usedPercent: 42.4,
    used: null,
    limit: null,
    unlimited: false,
    unit: null,
    windowMinutes: 300,
    resetsAt: null,
    ...overrides,
  };
}

function readingOf(windows, overrides = {}) {
  return {
    loading: false,
    data: {
      status: "ok",
      plan: "pro",
      credits: null,
      measuredAt: Date.now(),
      source: "CLI",
      windows,
      todayTokens: null,
      recentTokens: null,
      ...overrides,
    },
  };
}

test("primaryQuotaWindow selects the highest usedPercent non-unlimited window", () => {
  const chosen = primaryQuotaWindow([
    windowRow({ id: "5h", usedPercent: 25 }),
    windowRow({ id: "7d", usedPercent: 83 }),
    windowRow({ id: "extra", unlimited: true, usedPercent: 99 }),
  ]);
  assert.equal(chosen.id, "7d");
});

test("summarizeProviderUsage formats used and remaining with severity thresholds", () => {
  const reading = readingOf([windowRow({ usedPercent: 82.4 })]);
  const used = summarizeProviderUsage(reading, false);
  assert.equal(used.compact, "82%");
  assert.equal(used.severity, "warning");
  assert.match(used.detail, /used/);

  const remaining = summarizeProviderUsage(reading, true);
  assert.equal(remaining.compact, "18%");
  assert.equal(remaining.severity, "warning");
  assert.match(remaining.detail, /remaining/);

  const critical = summarizeProviderUsage(readingOf([windowRow({ usedPercent: 96 })]), true);
  assert.equal(critical.compact, "4%");
  assert.equal(critical.severity, "critical");
});

test("summarizeProviderUsage handles unlimited, credits, loading, and unavailable states", () => {
  assert.equal(summarizeProviderUsage(readingOf([windowRow({ unlimited: true, usedPercent: null })]), false).compact, "∞");
  assert.equal(summarizeProviderUsage(readingOf([], { credits: "$12.50" }), false).compact, "$12.50");
  assert.equal(summarizeProviderUsage({ loading: true }, false).compact, "…");
  assert.equal(summarizeProviderUsage(readingOf([], { status: "unauthenticated" }), false).compact, "—");
});

test("summarizeAllProviders surfaces the most constrained provider for popover mode", () => {
  const readings = new Map([
    ["codex", readingOf([windowRow({ usedPercent: 18 })])],
    ["claude", readingOf([windowRow({ usedPercent: 64 })])],
  ]);
  const used = summarizeAllProviders(["codex", "claude"], readings, false);
  assert.equal(used.highlightProvider, "claude");
  assert.equal(used.text, "64% used");

  const remaining = summarizeAllProviders(["codex", "claude"], readings, true);
  assert.equal(remaining.highlightProvider, "claude");
  assert.equal(remaining.text, "36% left");

  const empty = summarizeAllProviders(["codex"], new Map(), false);
  assert.equal(empty.text, "AI Usage");
  assert.equal(empty.highlightProvider, null);
});
