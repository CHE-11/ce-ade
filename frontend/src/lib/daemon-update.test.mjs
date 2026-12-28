import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../components/Dialogs/DaemonUpdateDialog.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});

function dialog(updateAgentService, turns = 2) {
  const elements = {};
  const closed = [];
  const slots = [];
  let index;
  const element = (_, props) => (elements[props.id] = props);
  const modules = {
    "react/jsx-runtime": { jsx: element, jsxs: element },
    react: {
      useLayoutEffect() {},
      useRef: current => slots[index++] ??= { current },
      useState(initial) {
        const i = index++;
        return [slots[i] ?? initial, next => { slots[i] = next; }];
      },
    },
    "../../lib/agent-client": { updateAgentService },
    "../../lib/tree": { messageOf: error => error.message },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => modules[id] ?? {} });
  function render() {
    index = 0;
    exports.DaemonUpdateDialog({ service: { epoch: "old", turns }, onClose: value => closed.push(value) });
    return elements;
  }
  return { render, closed };
}

test("Not now and dismissal both leave the daemon running", () => {
  for (const dismiss of [ui => ui["daemon-update-later"].onClick(), ui => ui["daemon-update-dialog"].onClose()]) {
    const { render, closed } = dialog(() => assert.fail("unexpected update"));
    const ui = render();
    assert.match(ui["daemon-update-turns"].children, /2 active turns/);
    dismiss(ui);
    assert.deepEqual(closed, [undefined]);
  }
});

test("confirmation updates only the displayed daemon, once, and permits retry after failure", async () => {
  const calls = [];
  const updated = { epoch: "new", running: true, outdated: false };
  const { render, closed } = dialog(async epoch => {
    calls.push(epoch);
    if (calls.length === 1) throw new Error("Stop timed out");
    return updated;
  }, 0);
  const ui = render();
  ui["daemon-update-confirm"].onClick();
  ui["daemon-update-confirm"].onClick();
  ui["daemon-update-dialog"].onClose();
  assert.equal(render()["daemon-update-confirm"].disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["old"]);
  assert.deepEqual(closed, []);
  assert.equal(render()["daemon-update-error"].children, "Stop timed out");
  ui["daemon-update-confirm"].onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["old", "old"]);
  assert.deepEqual(closed, [updated]);
});
