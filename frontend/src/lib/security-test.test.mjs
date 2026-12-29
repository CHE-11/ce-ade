import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as modes from "./agent-modes.ts";
import { parseReport, copyText, totals, setSecurityRepository, securityRepository } from "./security-test.ts";

const marker = "<!-- ce-ade-security-report -->\n";
const list = { summary: "Review", findings: [], limitations: "Snapshot only" };
const report = { providers: ["codex", "claude", "pi"], reviews: [list, list], draft: list,
  repo: "/repo", focus: "Review", scope: { branch:"topic", base:"main", head:"abc", ancestor:"def", files:["a.ts"], omitted:1 },
  stale:false, errors:[], retry:null };
const replay = value => parseReport(marker + JSON.stringify(value));

// Use the same settings and history consumers as the app, with in-memory storage.
function loadModule(source, imports = {}) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const exports = {};
  runInNewContext(outputText, { exports, require: name => imports[name] });
  return exports;
}

test("Security Test inspector switches individual review tools and snapshot-only access", async () => {
  const react = await import("react");
  const jsx = await import("react/jsx-runtime");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const controls = new Map();
  const { ModeInspector } = loadModule(await readFile(new URL("../components/Modes/ModeInspector.tsx", import.meta.url), "utf8"), {
    react, "react/jsx-runtime": { ...jsx, jsx(type, props, key) {
      if (type === "input" || type === "button") controls.set(props.id, props);
      return jsx.jsx(type, props, key);
    } },
    "lucide-react": { RefreshCw: () => null },
    "../../lib/agent-modes": modes,
    "../../lib/agent-models": { THINKING_LEVELS: [], offeredThinking: () => null },
    "../../lib/cn": { cn: () => "" },
    "../../lib/stores/agent-catalog": { useAgentCatalog: select => select({ probing: [] }) },
    "../Combobox": { Combobox: () => null },
    "../Settings/ModelCombobox": { ModelCombobox: () => null },
  });
  let draft = modes.modeOf("security-test", []);
  const render = () => renderToStaticMarkup(react.createElement(ModeInspector, {
    sid: id => id, draft, node: null, providers: report.providers, defaultAgent: "codex",
    providerLabel: name => name, modelsForProvider: () => [], onPatchMode: patch => { draft = { ...draft, ...patch }; },
  }));
  assert.equal(render().match(/type="checkbox"/g).length, 5);
  controls.get("security-read_file").onChange({ target: { checked: false } });
  render();
  assert.equal(controls.get("security-read_file").checked, false);
  assert.equal(controls.get("security-search_code").checked, true);
  controls.get("security-tools-all").onClick();
  assert.match(render(), /Snapshot only/);
  assert.equal(draft.tools.length, 0);
  controls.get("security-tools-all").onClick();
  assert.deepEqual([...draft.tools], modes.securityToolIds);
});

test("saving and reopening the mode catalog keeps role settings separate from chat permissions", async () => {
  const source = await readFile(new URL("./mode-store.ts", import.meta.url), "utf8");
  const custom = modes.blankTurnMode("notes", "Notes");
  let saved = JSON.stringify({ permissionMode: "full-access", workModes: [custom] });
  const open = () => loadModule(source, {
    "./agent-modes": modes,
    "./stores/settings": {
      useSettings: { getState: () => ({ agents: JSON.parse(saved) }) },
      saveAgentDefaults: update => { saved = JSON.stringify(update(JSON.parse(saved))); },
    },
  });
  const first = open();
  const mode = first.currentCatalog().find(item => item.id === "security-test");
  modes.securityRoles(mode).forEach((role, i) => {
    role.provider = report.providers[i];
    role.model = "role-" + i;
    role.thinking = "high";
  });
  mode.tools = ["read_file", "list_directory"];
  await first.saveMode(mode);
  const reopened = open();
  const restored = reopened.currentCatalog().find(item => item.id === mode.id);
  assert.deepEqual(modes.modeSpecOf(restored), modes.modeSpecOf(mode));
  assert.equal(restored.permission, "read-project-strict");
  assert.equal(JSON.parse(saved).permissionMode, "full-access");
  assert.ok(reopened.currentCatalog().some(item => item.id === custom.id));
  await reopened.resetMode(mode.id);
  assert.deepEqual(JSON.parse(saved).workModes.map(item => item.id), [custom.id]);
});

test("local and synced history restore complete and retryable reports independently", async () => {
  const store = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
  const local = store.slice(store.indexOf("function settleTools("), store.indexOf("export function composePrompt("));
  const synced = store.slice(store.indexOf("function syncedItems("), store.indexOf("export function continueTranscript("));
  const { historyItems, syncedItems } = loadModule(local + "\nexport " + synced);
  const partial = { ...report, draft: null, reviews: [list, null], errors: ["Timeout"], retry: "retry-id" };
  const entries = [report, partial].map((item, i) => ({
    kind: "message", id: "reply-" + i, text: marker + JSON.stringify(item),
  }));
  const messages = entries.map(({ text }) => ({ role: "assistant", text }));
  for (const items of [historyItems({ entries }), syncedItems("saved", { messages })]) {
    assert.equal(items.length, 2);
    assert.equal(items[0].kind, "message");
    assert.deepEqual(parseReport(items[0].text), report);
    assert.deepEqual(parseReport(items[1].text), partial);
  }
});

test("saved report preserves both independent lists and coverage", () => {
  const restored = replay(report);
  assert.deepEqual(restored, report);
  assert.match(copyText(restored), /No security concerns identified/);
  assert.match(copyText(restored), /Snapshot only/);
  assert.equal(parseReport(marker + "{"), null);
  assert.equal(replay({...report, reviews:[null,list]}), null);
  assert.equal(replay({...report, providers:["pi","pi","codex"]}), null);
});

test("partial results stay incomplete and severity totals follow priority order", () => {
  const partial = replay({...report, reviews:[null,list], draft:null, errors:["Timeout"],retry:"id"});
  assert.equal(partial.reviews[1].summary, "Review");
  assert.doesNotMatch(copyText(partial), /No security concerns/);
  assert.deepEqual(totals({...list, findings:[{severity:"Low"},{severity:"Critical"}]}),
    [["Critical",1],["High",0],["Medium",0],["Low",1]]);
});

test("late cleanup cannot reset another project selection", () => {
  const clear = setSecurityRepository("first", "/first/repo");
  const next = setSecurityRepository("second", "/second/repo");
  clear();
  assert.equal(securityRepository("first"), null);
  assert.equal(securityRepository("second"), "/second/repo");
  next();
  assert.equal(securityRepository("second"), null);
});

test("rendered draft, collapsed originals and failure recovery", async () => {
  const react = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const imports = {
    react, "react/jsx-runtime": await import("react/jsx-runtime"),
    "react-markdown": { __esModule: true, default: (await import("react-markdown")).default },
    "../../lib/security-test": await import("./security-test.ts"),
    "../../lib/paths": { relativeTo: () => "a.ts" },
    "../../lib/stores/editor": {},
  };
  const source = await readFile(new URL("../components/Agent/SecurityTestReport.tsx", import.meta.url), "utf8");
  const exports = loadModule(source, imports);
  const render = data => renderToStaticMarkup(react.createElement(exports.SecurityTestReport, {
    id:"review", report:data, project:"/repo", retry:data.retry ? () => {} : undefined,
  }));
  const html = render({...report, draft:{ ...list, summary:"**Result** ![ignored](file:///private)" }});
  assert.match(html, /<strong>Result<\/strong>/);
  assert.doesNotMatch(html, /<img|<details open/);
  assert.equal(html.match(/Original concern list/g).length, 2);
  assert.match(html, /Copy report/);
  assert.match(html, /No security concerns identified/);
  const failed = render({...report, draft:null, reviews:[list,null], errors:["Timeout"],retry:"id"});
  assert.match(failed, /Incomplete/);
  assert.match(failed, /Retry failed steps/);
  assert.doesNotMatch(failed, /Copy report/);
});
