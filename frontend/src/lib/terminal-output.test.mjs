import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import xterm from "@xterm/xterm";
import ts from "typescript";

test("hidden tasks answer split cursor queries without mounting a screen or waiting for a frame", async () => {
  const source = await readFile(new URL("./terminal-output.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const events = {};
  const exports = {};
  const listen = async (name, callback) => { events[name] = callback; };
  vm.runInNewContext(outputText, { exports, require: () => ({ listen }), window: {}, atob, Uint8Array });
  await exports.startTerminalOutput();
  const term = new xterm.Terminal();
  const replies = [];
  term.onData(data => replies.push(data));
  const stop = exports.subscribeTerminalOutput(1, bytes => term.write(bytes), { visible: false, processHidden: true });
  for (const part of ["abc\x1b[", "6n"]) {
    events["terminal-data"]({ payload: { id: 1, data: Buffer.from(part).toString("base64") } });
  }
  await new Promise(resolve => term.write("", resolve));
  assert.deepEqual(replies, ["\x1b[1;4R"]);
  stop();
  term.dispose();
});
