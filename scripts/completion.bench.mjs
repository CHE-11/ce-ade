// Offline scheduler replay. Excludes Monaco rendering, native IPC and model latency.
import * as api from "../desktop/frontend/src/lib/inline-completion.ts";
const prompts = ["return user.", "<Button onClick={", "let result = ", '{"name": "', "## Intro"];
const median = a => a.sort((a,b) => a-b)[Math.floor(a.length/2)];
const cold = [], warm = [], build = [], sizes = [];
let calls = 0;
await Promise.all(Array.from({length:30}, async (_, i) => {
  const source = ("// context\n".repeat(800)) + prompts[i%5] + i + (i%2 ? "." : "x");
  const read = (a,b) => source.slice(a,b);
  const queue = api.completionQueue(async () => true);
  const start = performance.now();
  const code = api.completionContext(read, source.length, source.length);
  const hints = api.completionHints?.(read, source.length, code) ?? "";
  build.push(performance.now()-start);
  sizes.push(code.before.length + hints.length);
  const generate = async () => { calls++; return "value"; };
  const delay = api.completionDelay?.(350, code.before, false) ?? 350;
  await queue.request("1", code, delay, generate);
  cold.push(performance.now()-start);
  const again = performance.now();
  await queue.request("2", code, delay, generate);
  warm.push(performance.now()-again);
}));
console.log(JSON.stringify({samples:cold.length, calls, cold:median(cold), warm:median(warm), build:median(build), chars:median(sizes)}));
