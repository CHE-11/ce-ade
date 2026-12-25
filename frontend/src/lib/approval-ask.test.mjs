import assert from "node:assert/strict";
import test from "node:test";

function separatorOf(path) {
  return path.includes("\\") ? "\\" : "/";
}

function joinPath(root, relative) {
  if (!relative) return root;
  const separator = separatorOf(root);
  const tail = relative.replaceAll("/", separator).replaceAll("\\", separator);
  return root.endsWith(separator) ? `${root}${tail}` : `${root}${separator}${tail}`;
}

function isAbsolutePath(path) {
  return path.startsWith("\\\\") || path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

function filePath(root, path) {
  return isAbsolutePath(path) ? path : joinPath(root, path);
}

async function loadApprovalAsk() {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const source = await readFile(new URL("./approval-ask.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const api = {};
  const modules = {
    "./completion-log": { redactLogText: (text) => text },
    "./paths": { filePath, isAbsolutePath, joinPath },
  };
  new Function("require", "exports", outputText)((id) => modules[id] ?? {}, api);
  return api;
}

const ask = await loadApprovalAsk();

test("approvalCommand uses the tool command, cwd, and full request", () => {
  const extracted = ask.approvalCommand({
    prompt: "Can I run this command?",
    toolCall: {
      title: "Shell",
      rawInput: {
        command: "powershell -File scripts/setup.ps1",
        cwd: "C:\\Repo\\App",
        justification: "Install tools",
      },
    },
  });
  assert.equal(extracted.command, "powershell -File scripts/setup.ps1");
  assert.equal(extracted.cwd, "C:\\Repo\\App");
  assert.match(extracted.full, /scripts\/setup\.ps1/);
  assert.match(extracted.full, /Install tools/);
});

test("scriptCandidates finds interpreter, -File, and quoted script paths", () => {
  assert.deepEqual(
    ask.scriptCandidates('powershell -File "C:\\Tools\\setup.ps1"'),
    ["C:\\Tools\\setup.ps1"],
  );
  assert.deepEqual(ask.scriptCandidates("python scripts/run.py --fast"), ["scripts/run.py"]);
  assert.deepEqual(ask.scriptCandidates("cmd /c build.bat"), ["build.bat"]);
  assert.deepEqual(ask.scriptCandidates("node ./index.js"), ["./index.js"]);
  assert.deepEqual(ask.scriptCandidates("pnpm test"), []);
});

test("scriptCandidates finds nested scripts named inside another script", () => {
  const nested = ask.scriptCandidates([
    ". .\\lib.ps1",
    "python helper.py",
    "& \"$PSScriptRoot\\more.ps1\"",
  ].join("\n"));
  assert.equal(nested.includes(".\\lib.ps1") || nested.includes("lib.ps1"), true);
  assert.equal(nested.includes("helper.py"), true);
  assert.equal(nested.includes("$PSScriptRoot\\more.ps1"), true);
});

test("resolveScriptPath keeps absolute paths and joins relative ones", () => {
  assert.equal(
    ask.resolveScriptPath("C:\\Tools\\setup.ps1", "C:\\Repo\\App", "C:\\Repo"),
    "C:\\Tools\\setup.ps1",
  );
  assert.equal(
    ask.resolveScriptPath("scripts/setup.ps1", "C:\\Repo\\App", "C:\\Repo"),
    "C:\\Repo\\App\\scripts\\setup.ps1",
  );
  assert.equal(
    ask.resolveScriptPath("scripts/setup.ps1", undefined, "C:\\Repo"),
    "C:\\Repo\\scripts\\setup.ps1",
  );
});

test("approvalAskPrompt includes the command, full request, and script text", () => {
  const prompt = ask.approvalAskPrompt({
    command: "powershell -File C:\\Tools\\setup.ps1",
    cwd: "C:\\Repo\\App",
    full: "{\n  \"command\": \"powershell -File C:\\\\Tools\\\\setup.ps1\"\n}",
    question: "Can I run this command?",
    scripts: [
      { path: "C:\\Tools\\setup.ps1", text: "python helper.py\n" },
      { path: "C:\\Tools\\helper.py", text: "", note: "Could not open helper.py" },
    ],
  });
  assert.match(prompt, /Can I run this command\?/);
  assert.match(prompt, /powershell -File C:\\Tools\\setup\.ps1/);
  assert.match(prompt, /Working directory: C:\\Repo\\App/);
  assert.match(prompt, /python helper\.py/);
  assert.match(prompt, /Could not open helper\.py/);
});
