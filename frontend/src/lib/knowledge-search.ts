import type { SearchOptions } from "../../../types/workbench";
import { hiddenFileMatcher } from "./file-globs";
import type { VaultNote } from "./knowledge-index";

export type SearchNote = Pick<VaultNote, "path" | "title" | "tags" | "text">;

export type SearchHit<T extends SearchNote = VaultNote> = {
  note: T;
  snippet: string;
  line: number;
};

type Token =
  | { kind: "term"; value: string; exclude: boolean }
  | { kind: "phrase"; value: string; exclude: boolean }
  | { kind: "field"; field: SearchField; value: string; exclude: boolean };

type SearchField = "tag" | "path" | "file" | "line";

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  const source = query.trim();
  let index = 0;
  while (index < source.length) {
    while (source[index] === " ") index += 1;
    if (index >= source.length) break;
    let exclude = false;
    if (source[index] === "-" && index + 1 < source.length && source[index + 1] !== " ") {
      exclude = true;
      index += 1;
    }
    if (source[index] === "\"") {
      const end = source.indexOf("\"", index + 1);
      const value = source.slice(index + 1, end < 0 ? source.length : end);
      tokens.push({ kind: "phrase", value, exclude });
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    let end = index;
    while (end < source.length && source[end] !== " ") end += 1;
    const raw = source.slice(index, end);
    const field = /^(tag|path|file|line):(.+)$/i.exec(raw);
    if (field) tokens.push({ kind: "field", field: field[1].toLowerCase() as SearchField, value: field[2], exclude });
    else tokens.push({ kind: "term", value: raw, exclude });
    index = end;
  }
  return tokens;
}

function pathFilter(value = "") {
  return hiddenFileMatcher(value.split(/[,\n]/).map(glob => glob.trim().replace(/^\.[\\/]/, "")).join("\n"));
}

function compile(token: Token, options: Partial<SearchOptions>) {
  const field = token.kind === "field" ? token.field : undefined;
  const value = field === "tag" ? token.value.replace(/^#/, "") : token.value;
  const source = options.regex ? value : value.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  // Compile first so the word boundary cannot close an unfinished character class.
  const expression = new RegExp(source, options.caseSensitive ? "mu" : "imu");
  const regex = options.wholeWord
    ? new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])(?:${expression.source})(?![\p{L}\p{M}\p{N}_])`, expression.flags)
    : expression;
  return { field, exclude: token.exclude, regex };
}

function matchesMetadata(note: SearchNote, field: SearchField | undefined, regex: RegExp) {
  if (field === "line") return false;
  if (field === "tag") return note.tags.some(tag => regex.test(tag));
  if (field === "path") return regex.test(note.path);
  if (field === "file") return regex.test(note.title) || regex.test(note.path.split("/").pop() ?? "");
  return regex.test(note.title) || regex.test(note.path) || note.tags.some(tag => regex.test(tag));
}

export function parseSearchQuery(query: string, regex = false): Token[] {
  return regex && query ? [{ kind: "term", value: query, exclude: false }] : tokenize(query);
}

export type MatchRange = [start: number, end: number];
type ResultField = "title" | "heading" | "snippet" | "path";

export function searchHighlights(query: string, options: Partial<SearchOptions> = {}) {
  const patterns = parseSearchQuery(query, options.regex)
    .filter(token => !token.exclude && token.value)
    .map(token => {
      const { field, regex } = compile(token, options);
      return { field, regex: new RegExp(regex.source, regex.flags + "g") };
    });
  return (text: string, target: ResultField): MatchRange[] => {
    const ranges: MatchRange[] = [];
    for (const { field, regex } of patterns) {
      if (field === "file" && target !== "title" && target !== "path") continue;
      if (field === "path" && target !== "path") continue;
      if (field === "tag" && target !== "snippet") continue;
      if (field === "line" && target !== "snippet" && target !== "heading") continue;
      const from = field === "file" && target === "path" ? text.lastIndexOf("/") + 1 : 0;
      for (const match of text.slice(from).matchAll(regex)) {
        if (!match[0]) continue;
        const start = from + match.index;
        ranges.push([start, start + match[0].length]);
      }
    }
    if (patterns.length < 2 || ranges.length < 2) return ranges;
    // Different terms may cover the same characters. Render each character once.
    ranges.sort(([a], [b]) => a - b);
    const merged: MatchRange[] = [];
    for (const range of ranges) {
      const last = merged.at(-1);
      if (last && range[0] < last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push(range);
    }
    return merged;
  };
}

export function highlightSearchHit(highlight: ReturnType<typeof searchHighlights>, note: SearchNote, heading: string, snippet: string) {
  return {
    title: highlight(note.title, "title"),
    heading: highlight(heading, "heading"),
    snippet: highlight(snippet, snippet === note.path ? "path" : "snippet"),
  };
}

export function searchVault<T extends SearchNote>(notes: readonly T[], query: string, options: Partial<SearchOptions> = {}): SearchHit<T>[] {
  const include = pathFilter(options.include);
  const exclude = pathFilter(options.exclude);
  const tokens = parseSearchQuery(query, options.regex);
  const tests = tokens.map(token => compile(token, options));
  const hasTerms = tokens.some(token => !token.exclude);
  const hits: SearchHit<T>[] = [];
  for (const note of notes) {
    if ((include && !include(note.path)) || exclude?.(note.path)) continue;
    let first = hasTerms ? Infinity : 0;
    const matched = tests.every(({ field, regex, exclude }) => {
      const offset = !field || field === "line" ? note.text.search(regex) : -1;
      if (offset >= 0 && !exclude) first = Math.min(first, offset);
      return (offset >= 0 || matchesMetadata(note, field, regex)) !== exclude;
    });
    if (!matched) continue;
    if (first === Infinity) {
      hits.push({ note, line: 1, snippet: note.path });
      continue;
    }
    const start = first === 0 ? 0 : note.text.lastIndexOf("\n", first - 1) + 1;
    const end = note.text.indexOf("\n", first);
    const from = Math.max(start, first - 50);
    const snippet = note.text.slice(from, end < 0 ? undefined : end).trim().slice(0, 140);
    hits.push({ note, line: note.text.slice(0, start).split("\n").length, snippet: (from > start ? "…" : "") + (snippet || note.path) });
  }
  return hits;
}
