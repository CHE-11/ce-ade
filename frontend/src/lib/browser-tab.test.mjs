import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import * as address from "./browser-address.ts";

test("Enter in the address bar reloads the current URL or navigates once using the input value", async () => {
  const source = await readFile(new URL("../components/Editor/BrowserTab.tsx", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { fileName: "BrowserTab.tsx", compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const actions = [];
  let input;
  const noop = () => {};
  const jsx = (_, props) => { if (props.id === "browser-url-test") input = props; };
  const imports = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useState: value => [value, noop], useRef: current => ({ current }),
      useEffect: noop, useLayoutEffect: noop, useSyncExternalStore: (_, read) => read(),
    },
    "../../lib/browser-address": address,
    "../../lib/browser-client": { isDetached: () => false, browserReload: async label => actions.push(label) },
    "../../lib/performance/resource-tracker": { useViewMetrics: noop },
    "../../lib/tab-drag": { useTabDragging: noop },
    "../../lib/terminal-drag": { useTerminalDragActive: noop },
    "@/lib/browser-devtools": { getDock: () => ({ status: "closed" }) },
  };
  const exports = {};
  new Function("require", "exports", js)(key => imports[key] ?? {}, exports);
  const tab = { key: "test", id: "tab", url: "https://example.com/" };
  exports.BrowserTab({ active: true, tab, updateTab: (_, patch) => actions.push(patch) });

  function enter(value, isComposing = false) {
    let prevented = false;
    input.onKeyDown({
      key: "Enter", currentTarget: { value }, nativeEvent: { isComposing },
      preventDefault() { prevented = true; }, stopPropagation: noop,
    });
    assert.equal(prevented, !isComposing);
  }
  enter(input.value);
  enter("example.com");
  enter("example.com/docs", true);
  enter("example.com/docs");
  assert.deepEqual(actions, ["browser-test", "browser-test", { url: "https://example.com/docs" }]);
});
