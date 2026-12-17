export function completionSkipReason(root: string, file: string, projects: string[]) {
  if (!root || !file.startsWith(root + "/")) return "Skipped file outside the active project";
  if (!projects.includes(root)) return "Skipped because inline completion is disabled for this project";
  const relative = file.slice(root.length + 1);
  if (/(^|\/)\.\.(\/|$)/.test(relative)) return "Skipped file outside the active project";
  return undefined;
}

export function completionContext(read: (start: number, end: number) => string, offset: number, length: number, manual = false) {
  if (manual) {
    const start = Math.max(0, Math.min(offset - 16_000, length - 32_000));
    return { before: read(start, offset), after: read(offset, Math.min(length, start + 32_000)) };
  }
  return {
    before: read(Math.max(0, offset - 2600), offset),
    after: read(offset, Math.min(offset + 900, length)),
  };
}

export function completionDelay(base: number, before: string, rapid: boolean) {
  const strong = /(?:[.({,=:]|->)\s*$/.test(before);
  return Math.round(rapid ? base : Math.max(75, base * (strong ? 0.3 : 0.6)));
}

// Only sample distant text after debounce and authorization. Never read another model.
export function completionHints(read: (start: number, end: number) => string, offset: number, code: Context) {
  const end = offset - code.before.length;
  if (end <= 0) return "";
  const head = read(0, Math.min(end, 4096));
  const near = end > 4096 ? read(Math.max(4096, end - 6000), end) : "";
  const words = new Set(code.before.slice(-400).match(/[\w$]{3,}/g));
  const lines = [...new Set((head + "\n" + near).split(/\r?\n/).reverse())];
  const enclosing = lines.find(line => /(?:\b(?:function|class|fn|def|impl)\s+|=>\s*\{)/.test(line));
  const ranked = lines.flatMap(line => {
    if (!line.trim() || line.length > 220 || code.before.includes(line) || code.after.includes(line)) return [];
    const matches = line.match(/[\w$]{3,}/g)?.filter(word => words.has(word)).length ?? 0;
    const declaration = /^\s*(?:pub |export |async )*(?:import|use|fn|function|class|interface|type|struct|const|let|def|impl|enum)\b/.test(line);
    return matches || declaration || line === enclosing ? [{ line, score: matches * 3 + Number(declaration) + (line === enclosing ? 4 : 0) }] : [];
  });
  return ranked.sort((a,b) => b.score - a.score).map(row => row.line).join("\n").slice(0, 1500);
}

export function cursorEdit(raw: string, code: Context, multiline: boolean, eol: string) {
  let value;
  try { value = JSON.parse(raw); } catch { return { reason: "Invalid JSON" }; }
  if (!value || typeof value.insert !== "string") return { reason: "No continuation" };
  if (Object.keys(value).some(key => key !== "insert")) return { reason: "Unexpected edit fields" };
  if (/^\s*(```|Here(?:'s| is) |Sure[,!]|Explanation:)/i.test(value.insert)) return { reason: "Commentary or fence" };
  if (value.insert.split(/\r\n?|\n/).length > 6) return { reason: "Block too long" };
  const text = normalizeInsertion(value.insert, code, multiline, eol);
  if (!text || code.after.startsWith(text)) return { reason: "Empty or repeated context" };
  return { text };
}

type Context = ReturnType<typeof completionContext>;

type Replacement = { startDelta: number; removed: string; insert: string };
type Suggestion = string | Replacement;

export function focusedContext({ before, after }: Context) {
  return { before: before.slice(-1200), after: after.split(/\r?\n/, 1)[0].slice(0, 300) };
}

// A blank manual reply can still offer a local fix for TS1434 on a line of stray words.
export function strayWordsDeletion(line: string, column: number, diagnosticCodes: string[]): Replacement | undefined {
  if (!diagnosticCodes.includes("1434") || !/^[ \t]*[A-Za-z]+(?:[ \t]+[A-Za-z]+)+[ \t]*$/.test(line)) return;
  return { startDelta: 1 - column, removed: line, insert: "" };
}

export function completionEdit(raw: string, context: Context, multiline: boolean, eol: string): Suggestion {
  let edit;
  try {
    edit = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*\n([\s\S]*?)\n\x60{3}$/i, "$1"));
  } catch {
    return "";
  }
  if (typeof edit?.insert !== "string") return "";
  const { removeBefore = "", removeAfter = "", insert } = edit;
  if (typeof removeBefore !== "string" || typeof removeAfter !== "string") return "";
  const normalize = (text: string) => text.replace(/\r\n?|\n/g, eol);
  const replacement = normalize(insert);
  if ("find" in edit) {
    if (typeof edit.find !== "string" || !edit.find.trim() || removeBefore || removeAfter) return "";
    const find = normalize(edit.find);
    if (find === replacement || (!multiline && /[\r\n]/.test(find + insert))) return "";
    const source = context.before + context.after;
    const index = source.indexOf(find);
    if (index < 0 || index !== source.lastIndexOf(find)) return "";
    return { startDelta: index - context.before.length, removed: find, insert: replacement };
  }
  if (!removeBefore && !removeAfter) return normalizeInsertion(insert, context, multiline, eol);

  const left = normalize(removeBefore);
  const right = normalize(removeAfter);
  if (!context.before.endsWith(left) || !context.after.startsWith(right)) return "";
  if (left + right === replacement || (!multiline && /[\r\n]/.test(left + right + insert))) return "";
  return { startDelta: -left.length, removed: left + right, insert: replacement };
}

function normalizeInsertion(value: string, { before, after }: Context, multiline: boolean, eol: string) {
  if (!value.trim()) return "";
  let text = value.replace(/\r\n?/g, "\n").replace(/^\x60{3}[\w+-]*\n([\s\S]*?)\n\x60{3}$/, "$1");
  const prefix = before.replace(/\r\n/g, "\n");
  const suffix = after.replace(/\r\n/g, "\n");
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  const word = line.match(/[\w$]+$/)?.[0];
  if (line.trim().length >= 2 && text.startsWith(line)) text = text.slice(line.length);
  else if (word && word.length >= 2 && text.startsWith(word) && /^\w/.test(text.slice(word.length))) text = text.slice(word.length);
  if (!multiline) text = text.split("\n")[0];
  // Models sometimes resume copying at a later section, past the immediate suffix.
  const block = text.trim();
  if (block.length >= 24 && (suffix.includes(block) || prefix.includes(block))) return "";
  const nextLine = text.indexOf("\n");
  if (nextLine >= 0) {
    const tail = text.slice(nextLine).trim();
    if (tail.length >= 24 && suffix.includes(tail)) text = text.slice(0, nextLine);
  }
  for (let n = Math.min(text.length, suffix.length); n > 0; n--) {
    const overlap = suffix.slice(0, n);
    if (text.endsWith(overlap) && (n >= 3 || /^[\s)\]}'";\x60,]+$/.test(overlap))) {
      text = text.slice(0, -n);
      break;
    }
  }
  return text.trim() ? text.replaceAll("\n", eol) : "";
}

/** Per-editor, latest request wins. Cache only validated automatic insertions. */
export function completionQueue(allowed?: () => Promise<boolean>) {
  let pending: { key: string; controller: AbortController; result: Promise<Suggestion> } | undefined;
  const cache: { context: Context; text: string; expires: number; offset: number; scope: string }[] = [];
  let failures = 0;
  let retryAt = 0;
  function cancel() {
    pending?.controller.abort();
    pending = undefined;
  }
  function request(key: string, context: Context, delay: number, generate: (signal: AbortSignal) => Promise<Suggestion>,
    report?: (event: "cache" | "backoff" | "failure", seconds: number, error?: unknown) => void, manual = false, offset = context.before.length, scope = "") {
    if (pending?.key === key) return pending.result;
    cancel();
    let cached: string | undefined;
    if (!manual) for (const last of cache) {
      const typed = offset - last.offset;
      if (last.scope !== scope || last.expires <= Date.now() || typed < 0 || typed >= last.text.length ||
          last.context.after !== context.after || typed > context.before.length) continue;
      const prefix = last.context.before + last.text.slice(0, typed);
      if (prefix.slice(-context.before.length) === context.before) {
        cached = last.text.slice(typed);
        break;
      }
    }
    if (cached === undefined && Date.now() < retryAt) {
      report?.("backoff", Math.ceil((retryAt - Date.now()) / 1000));
      return Promise.resolve("");
    }
    const controller = new AbortController();
    const { signal } = controller;
    const result = new Promise<Suggestion>(resolve => {
      const run = async () => {
        if (signal.aborted) return;
        try {
          // Check saved rules after debounce, before either returning code or contacting the model.
          if (allowed && (!(await allowed()) || signal.aborted)) {
            resolve("");
            return;
          }
          if (cached !== undefined) {
            report?.("cache", 0);
            resolve(cached);
            return;
          }
          const text = await generate(signal);
          if (signal.aborted) return;
          failures = 0;
          if (!manual && typeof text === "string" && text) {
            cache.unshift({ context, text, offset, scope, expires: Date.now() + 15_000 });
            if (cache.length > 8) cache.pop();
          }
          resolve(text);
        } catch (error) {
          if (!signal.aborted) {
            failures++;
            const limited = (error as { statusCode?: number } | null)?.statusCode === 429;
            const seconds = limited ? 60 : Math.min(30, 2 ** Math.min(failures, 5));
            retryAt = Date.now() + seconds * 1000;
            report?.("failure", seconds, error);
          }
          resolve("");
        }
      };
      const timer = cached === undefined && delay > 0 ? setTimeout(run, delay) : undefined;
      if (timer === undefined) queueMicrotask(run);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(""); }, { once: true });
    }).finally(() => {
      if (pending?.controller === controller) pending = undefined;
    });
    pending = { key, controller, result };
    return result;
  }
  return { request, cancel, clear() { cancel(); cache.length = 0; } };
}
