import type { VaultNote } from "./knowledge-index";

export type SearchHit = {
  note: VaultNote;
  snippet: string;
  line: number;
};

type Token =
  | { kind: "term"; value: string; exclude: boolean }
  | { kind: "phrase"; value: string; exclude: boolean }
  | { kind: "field"; field: SearchField; value: string; exclude: boolean };

type SearchField = "tag" | "path" | "file" | "task" | "line";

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
    const field = /^(tag|path|file|task|line):(.+)$/i.exec(raw);
    if (field) tokens.push({ kind: "field", field: field[1].toLowerCase() as SearchField, value: field[2], exclude });
    else tokens.push({ kind: "term", value: raw, exclude });
    index = end;
  }
  return tokens;
}

function includes(haystack: string, needle: string) {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function taskText(note: VaultNote) {
  return note.tasks.map(task => (task.done ? "[x] " : "[ ] ") + task.text).join("\n");
}

function matchesToken(note: VaultNote, token: Token) {
  if (token.kind === "field") {
    if (token.field === "tag") return note.tags.some(tag => includes(tag, token.value.replace(/^#/, "")));
    if (token.field === "path") return includes(note.path, token.value);
    if (token.field === "file") return includes(note.title, token.value) || includes(note.path.split("/").pop() ?? "", token.value);
    if (token.field === "task") {
      if (/^(done|complete|completed|true|x)$/i.test(token.value)) return note.tasks.some(task => task.done);
      if (/^(open|todo|false|incomplete)$/i.test(token.value)) return note.tasks.some(task => !task.done);
      return note.tasks.some(task => includes(task.text, token.value));
    }
    return includes(note.text, token.value);
  }
  const haystack = [note.title, note.path, note.tags.join(" "), note.text, taskText(note)].join("\n");
  return includes(haystack, token.value);
}

function firstHit(note: VaultNote, tokens: Token[]) {
  const lines = note.text.split(/\n/);
  const needles = tokens.filter(token => !token.exclude).map(token => token.value).filter(Boolean);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!needles.length || needles.some(needle => includes(line, needle))) {
      return { line: index + 1, snippet: line.trim().slice(0, 140) || note.path };
    }
  }
  return { line: 1, snippet: note.path };
}

export function parseSearchQuery(query: string) {
  return tokenize(query);
}

export function searchVault(notes: readonly VaultNote[], query: string): SearchHit[] {
  const tokens = tokenize(query);
  const pool = tokens.length
    ? notes.filter(note => tokens.every(token => matchesToken(note, token) !== token.exclude))
    : [...notes];
  return pool.map(note => {
    const hit = firstHit(note, tokens);
    return { note, snippet: hit.snippet, line: hit.line };
  });
}
