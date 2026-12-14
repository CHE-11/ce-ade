import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hook = registerHooks({
  resolve(name, context, next) {
    return next(name === "./import-path" ? "./import-path.ts" : name, context);
  },
});
const { planImportUpdates } = await import("./move-imports.ts");
hook.deregister();

function move(tree, from, to) {
  const updates = planImportUpdates({ files: Object.keys(tree), sources: Object.entries(tree), from, to });
  return Object.fromEntries(updates.map(({ path, after }) => [path, after]));
}

test("moving a component updates both directions while preserving syntax and unrelated text", () => {
  const tree = {
    "src/components/Workbench/Rail.tsx": `import type { Task } from './stores/tasks';
import { Menu } from "../Menu";
import './rail.css';
// import './rail.css';
const note = "../Menu";`,
    "src/lib/tasks.ts": "",
    "src/components/Menu.tsx": "",
    "src/components/Workbench/rail.css": "",
    "src/app.ts": "export { Rail } from './components/Workbench/Rail';",
    "src/other/Rail.tsx": "",
    "src/other/app.ts": "import './Rail';",
  };
  assert.deepEqual(move(tree, "src/components/Workbench/Rail.tsx", "src/components/Rail.tsx"), {
    "src/components/Workbench/Rail.tsx": `import type { Task } from './stores/tasks';
import { Menu } from "./Menu";
import './Workbench/rail.css';
// import './rail.css';
const note = "../Menu";`,
    "src/app.ts": "export { Rail } from './components/Rail';",
  });
});

test("folder moves preserve internal links and directory shorthand", () => {
  const tree = {
    "ui/index.ts": "export * from './child';",
    "ui/child.ts": "import '../shared.js';",
    "shared.ts": "",
    "main.js": "const ui = require('./ui'); const child = import('./ui/child.js?raw');",
    "ui-kit/app.ts": "import './child';",
  };
  assert.deepEqual(move(tree, "ui", "src/widgets"), {
    "ui/child.ts": "import '../../shared.js';",
    "main.js": "const ui = require('./src/widgets'); const child = import('./src/widgets/child.js?raw');",
  });
});

test("file renames resolve aliases, type imports, and explicit extensions", () => {
  const tree = {
    "frontend/tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
    "frontend/src/item.ts": "",
    "frontend/src/main.ts": "type Item = import('@/item').Item; export * from './item.ts';",
  };
  assert.deepEqual(move(tree, "frontend/src/item.ts", "frontend/src/product.ts"), {
    "frontend/src/main.ts": "type Item = import('./product').Item; export * from './product.ts';",
  });
});

test("a sibling with the same name cannot shadow a moved index", () => {
  const tree = {
    "src/old/index.ts": "export const value = 1;",
    "src/new.ts": "",
    "src/main.ts": "import { value } from './old';",
  };
  assert.deepEqual(move(tree, "src/old", "src/new"), {
    "src/main.ts": "import { value } from './new/index';",
  });
});

test("literal asset imports preserve spaces and suffixes without changing computed paths", () => {
  const tree = {
    "src/old icon.svg": "",
    "src/main.ts": "import icon from './old icon.svg?raw'; const other = import('./' + name);",
  };
  assert.deepEqual(move(tree, "src/old icon.svg", "icons/new icon.svg"), {
    "src/main.ts": "import icon from '../icons/new icon.svg?raw'; const other = import('./' + name);",
  });
});
