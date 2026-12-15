import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hook = registerHooks({
  resolve(name, context, next) {
    return next(name === "./import-path" ? "./import-path.ts" : name, context);
  },
});
const {
  extractMissingSymbol,
  formatImportSpecifier,
  parseTsconfigAliases,
  planBatchImportEdits,
  planImportEdit,
} = await import("./import-edits.ts");
hook.deregister();

function applyPlans(text, plans) {
  const lines = text.split("\n");
  const sorted = [...plans].sort((a, b) => b.startLine - a.startLine || b.startColumn - a.startColumn);
  let result = text;
  const lineOffsets = () => {
    const out = [0];
    for (let i = 0; i < result.length; i++) {
      if (result[i] === "\n") out.push(i + 1);
    }
    return out;
  };
  void lines;
  for (const plan of sorted) {
    const offs = lineOffsets();
    const start = offs[plan.startLine - 1] + (plan.startColumn - 1);
    const end = offs[plan.endLine - 1] + (plan.endColumn - 1);
    result = result.slice(0, start) + plan.text + result.slice(end);
  }
  return result;
}

test("extractMissingSymbol detects symbols across languages", () => {
  assert.equal(
    extractMissingSymbol("typescript", "2304", "Cannot find name 'IOrderAuditTrailItem'."),
    "IOrderAuditTrailItem",
  );
  assert.equal(
    extractMissingSymbol("typescript", "2552", "Cannot find name 'OrderRow'. Did you mean 'Order'?", "OrderRow"),
    "OrderRow",
  );
  assert.equal(
    extractMissingSymbol("python", undefined, '"OrderItem" is not defined'),
    "OrderItem",
  );
  assert.equal(
    extractMissingSymbol("rust", "E0412", "cannot find type `AuditEntry` in this scope"),
    "AuditEntry",
  );
  assert.equal(
    extractMissingSymbol("go", undefined, "undefined: OrderRecord"),
    "OrderRecord",
  );
  assert.equal(
    extractMissingSymbol("java", undefined, "OrderService cannot be resolved to a type"),
    "OrderService",
  );
  assert.equal(
    extractMissingSymbol("kotlin", undefined, "Unresolved reference: OrderService"),
    "OrderService",
  );
  assert.equal(
    extractMissingSymbol("csharp", "CS0246", "The type or namespace name 'OrderDto' could not be found"),
    "OrderDto",
  );
  assert.equal(
    extractMissingSymbol("cpp", undefined, "unknown type name 'AuditLog'"),
    "AuditLog",
  );
  assert.equal(
    extractMissingSymbol("php", undefined, "Undefined type 'OrderController'"),
    "OrderController",
  );
});

test("plans TypeScript type-only and value imports with style preservation", () => {
  const src = [
    "'use client';",
    "import { useState } from 'react'",
    "",
    "const x: IOrderAuditTrailItem = null as any",
  ].join("\n");

  const edit = planImportEdit("typescript", src, {
    symbol: "IOrderAuditTrailItem",
    specifier: "./types/order",
    exportKind: "named",
    typeOnly: true,
  });
  assert.ok(edit);
  const updated = applyPlans(src, [edit]);
  assert.equal(
    updated,
    [
      "'use client';",
      "import { useState } from 'react'",
      "import type { IOrderAuditTrailItem } from './types/order'",
      "",
      "const x: IOrderAuditTrailItem = null as any",
    ].join("\n"),
  );
});

test("merges into existing single-line and multi-line TS imports and avoids duplicates", () => {
  const single = `import { Foo } from "./mod";\nconst a: Bar = Foo;\n`;
  const singleEdit = planImportEdit("typescript", single, {
    symbol: "Bar",
    specifier: "./mod",
    exportKind: "named",
    typeOnly: true,
  });
  assert.ok(singleEdit);
  assert.equal(singleEdit.isUpdate, true);
  assert.equal(applyPlans(single, [singleEdit]), `import { Foo, type Bar } from "./mod";\nconst a: Bar = Foo;\n`);

  const multi = `import {\n  Foo,\n  Baz,\n} from "./mod";\n`;
  const multiEdit = planImportEdit("typescript", multi, {
    symbol: "Bar",
    specifier: "./mod",
    exportKind: "named",
    typeOnly: false,
  });
  assert.ok(multiEdit);
  assert.equal(applyPlans(multi, [multiEdit]), `import {\n  Foo,\n  Baz,\n  Bar,\n} from "./mod";\n`);

  assert.equal(
    planImportEdit("typescript", single, { symbol: "Foo", specifier: "./mod", exportKind: "named", typeOnly: false }),
    null,
  );
});

test("groups batch imports by specifier without overlapping edits", () => {
  const src = `import { Alpha } from "./a";\n\nconst x = [Alpha, Beta, Gamma, Delta];\n`;
  const plans = planBatchImportEdits("typescript", src, [
    { symbol: "Beta", specifier: "./a", exportKind: "named", typeOnly: false },
    { symbol: "Gamma", specifier: "./b", exportKind: "named", typeOnly: false },
    { symbol: "Delta", specifier: "./b", exportKind: "named", typeOnly: true },
  ]);
  const updated = applyPlans(src, plans);
  assert.equal(
    updated,
    `import { Alpha, Beta } from "./a";\nimport { Gamma, type Delta } from "./b";\n\nconst x = [Alpha, Beta, Gamma, Delta];\n`,
  );
});

test("parses tsconfig aliases and formats multi-language specifiers", () => {
  const aliases = parseTsconfigAliases("frontend", `{\n  // comment\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], }, }\n}`);
  assert.deepEqual(aliases, [{ prefix: "@/", targetDir: "frontend/src/" }]);

  const spec = formatImportSpecifier(
    "typescript",
    "frontend/src/components/Editor/CodeEditor.tsx",
    { symbol: "IOrderAuditTrailItem", path: "frontend/src/types/order.ts", packageSpecifier: null, exportKind: "named", typeOnly: true, container: null },
    `import { cn } from "@/lib/cn";\n`,
    aliases,
  );
  assert.equal(spec, "@/types/order");

  assert.equal(
    formatImportSpecifier(
      "python",
      "src/app/main.py",
      { symbol: "OrderItem", path: "src/app/models.py", packageSpecifier: null, exportKind: "named", typeOnly: false, container: null },
      "",
    ),
    "app.models",
  );
  assert.equal(
    formatImportSpecifier(
      "rust",
      "src-tauri/src/lib.rs",
      { symbol: "AuditEntry", path: "src-tauri/src/audit.rs", packageSpecifier: null, exportKind: "named", typeOnly: false, container: null },
      "",
    ),
    "crate::audit::AuditEntry",
  );
});

test("plans Python, Rust, Go, Java, C#, C++, and PHP imports", () => {
  const py = `from app.models import User\n\nprint(OrderItem)\n`;
  assert.equal(
    applyPlans(py, planBatchImportEdits("python", py, [{ symbol: "OrderItem", specifier: "app.models", exportKind: "named", typeOnly: false }])),
    `from app.models import User, OrderItem\n\nprint(OrderItem)\n`,
  );

  const rs = `use std::fs;\n\nfn main() {}\n`;
  assert.equal(
    applyPlans(rs, planBatchImportEdits("rust", rs, [{ symbol: "AuditEntry", specifier: "crate::audit::AuditEntry", exportKind: "named", typeOnly: false }])),
    `use std::fs;\nuse crate::audit::AuditEntry;\n\nfn main() {}\n`,
  );

  const go = `package main\n\nimport (\n\t"fmt"\n)\n`;
  assert.equal(
    applyPlans(go, planBatchImportEdits("go", go, [{ symbol: "Order", specifier: "acme/orders", exportKind: "named", typeOnly: false }])),
    `package main\n\nimport (\n\t"fmt"\n\t"acme/orders"\n)\n`,
  );

  const java = `package com.acme;\n\nclass Main {}\n`;
  assert.equal(
    applyPlans(java, planBatchImportEdits("java", java, [{ symbol: "OrderService", specifier: "com.acme.orders.OrderService", exportKind: "named", typeOnly: false }])),
    `package com.acme;\nimport com.acme.orders.OrderService;\n\nclass Main {}\n`,
  );

  const cs = `using System;\n\nclass Program {}\n`;
  assert.equal(
    applyPlans(cs, planBatchImportEdits("csharp", cs, [{ symbol: "OrderDto", specifier: "Acme.Orders", exportKind: "named", typeOnly: false }])),
    `using System;\nusing Acme.Orders;\n\nclass Program {}\n`,
  );
});
