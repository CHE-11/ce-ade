import { noteTitle, slashPath, type FrontmatterValue } from "./knowledge-wiki";
import type { VaultNote } from "./knowledge-index";

export type DataviewKind = "LIST" | "TABLE";

export type DataviewSource =
  | { type: "all" }
  | { type: "folder"; value: string }
  | { type: "tag"; value: string }
  | { type: "link"; value: string };

export type DataviewWhere = {
  field: string;
  op: "=" | "!=" | ">" | "<" | ">=" | "<=" | "contains";
  value: string;
};

export type DataviewQuery = {
  kind: DataviewKind;
  columns: string[];
  from: DataviewSource;
  where: DataviewWhere[][];
  flatten?: string;
  group?: string;
  sort?: { field: string; dir: "ASC" | "DESC" };
  limit?: number;
};

export type DataviewRow = {
  note: VaultNote;
  values: Record<string, string>;
};

export type DataviewGroup = {
  key: string;
  rows: DataviewRow[];
};

export type DataviewResult = {
  query: DataviewQuery;
  rows: DataviewRow[];
  groups?: DataviewGroup[];
  error?: string;
};

const KIND = /^(LIST|TABLE)\b(.*)$/i;

export function parseDataviewQuery(source: string): DataviewQuery {
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("//"));
  if (!lines.length) throw new Error("Dataview query is empty.");
  const head = KIND.exec(lines[0]);
  if (!head) throw new Error("Start a Dataview query with LIST or TABLE.");
  const kind = head[1].toUpperCase() as DataviewKind;
  const columns = kind === "TABLE"
    ? head[2].split(",").map(item => item.trim()).filter(Boolean)
    : [];
  if (kind === "TABLE" && !columns.length) throw new Error("TABLE needs at least one column.");
  const query: DataviewQuery = { kind, columns, from: { type: "all" }, where: [] };
  for (const line of lines.slice(1)) {
    if (/^FROM\b/i.test(line)) {
      query.from = parseFrom(line.slice(4).trim());
      continue;
    }
    if (/^WHERE\b/i.test(line)) {
      query.where.push(...parseWhere(line.slice(5).trim()));
      continue;
    }
    if (/^FLATTEN\b/i.test(line)) {
      const field = line.slice(7).trim();
      if (!field) throw new Error("FLATTEN needs a field.");
      query.flatten = field;
      continue;
    }
    if (/^GROUP BY\b/i.test(line)) {
      const field = line.slice(8).trim();
      if (!field) throw new Error("GROUP BY needs a field.");
      query.group = field;
      continue;
    }
    if (/^SORT\b/i.test(line)) {
      const sort = /^SORT\s+(\S+)(?:\s+(ASC|DESC))?$/i.exec(line);
      if (!sort) throw new Error("SORT needs a field, and optional ASC or DESC.");
      query.sort = { field: sort[1], dir: (sort[2] ?? "ASC").toUpperCase() as "ASC" | "DESC" };
      continue;
    }
    if (/^LIMIT\b/i.test(line)) {
      const limit = /^LIMIT\s+(\d+)$/i.exec(line);
      if (!limit) throw new Error("LIMIT needs a number.");
      query.limit = Number(limit[1]);
      continue;
    }
    throw new Error("Unknown Dataview line: " + line);
  }
  return query;
}

function parseFrom(source: string): DataviewSource {
  if (!source) return { type: "all" };
  const quoted = /^"([^"]+)"$/.exec(source) ?? /^'([^']+)'$/.exec(source);
  if (quoted) return { type: "folder", value: slashPath(quoted[1]).replace(/\/+$/, "") };
  if (source.startsWith("#")) return { type: "tag", value: source.slice(1) };
  const link = /^\[\[([^\]]+)\]\]$/.exec(source);
  if (link) return { type: "link", value: link[1].trim() };
  return { type: "folder", value: slashPath(source).replace(/\/+$/, "") };
}

function parseClause(part: string): DataviewWhere {
  const contains = /^contains\(\s*([^,]+)\s*,\s*(.+)\)$/i.exec(part.trim());
  if (contains) return { field: contains[1].trim(), op: "contains" as const, value: unquote(contains[2].trim()) };
  const match = /^(\S+)\s*(=|!=|>=|<=|>|<)\s*(.+)$/.exec(part.trim());
  if (!match) throw new Error("WHERE needs field = value, or contains(field, value).");
  return { field: match[1], op: match[2] as DataviewWhere["op"], value: unquote(match[3].trim()) };
}

function parseWhere(source: string): DataviewWhere[][] {
  if (!source) return [];
  return source.split(/\s+OR\s+/i).map(group => group.split(/\s+AND\s+/i).map(parseClause));
}

function unquote(value: string) {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

type DataviewColumn = {
  name: string;
  description: string;
  read: (note: VaultNote, current?: VaultNote | null) => string;
};

export const DATAVIEW_COLUMNS: readonly DataviewColumn[] = [
  { name: "file.name", description: "Note title", read: note => note.title },
  { name: "file.title", description: "Same as file.name", read: note => note.title },
  { name: "file.link", description: "Wiki link", read: note => "[[" + note.title + "]]" },
  { name: "file.path", description: "Path in vault", read: note => note.path },
  { name: "file.folder", description: "Parent folder", read: note => note.path.split("/").slice(0, -1).join("/") },
  { name: "file.mtime", description: "Modified time (ms)", read: note => String(note.mtimeMs) },
  { name: "file.tags", description: "All tags", read: note => note.tags.join(", ") },
  { name: "file.aliases", description: "Other names", read: note => note.aliases.join(", ") },
  { name: "file.outlinks", description: "Links from this note", read: note => note.links.map(link => link.target).join(", ") },
  { name: "file.inlinks", description: "Paths linking here", read: note => note.inlinks.join(", ") },
  { name: "this.file.name", description: "Open note title", read: (_, current) => current?.title ?? "" },
  { name: "this.file.path", description: "Open note path", read: (_, current) => current?.path ?? "" },
];

const builtins = new Map(DATAVIEW_COLUMNS.map(column => [column.name, column.read]));

export function dataviewProperties(notes: readonly VaultNote[]): string[] {
  const fields = new Set<string>();
  for (const note of notes) {
    for (const [key, value] of Object.entries(note.frontmatter)) {
      fields.add(builtins.has(key) ? "file.frontmatter." + key : key);
      if (Array.isArray(value) && !key.includes(".")) fields.add(key + ".length");
    }
  }
  return [...fields].sort();
}

export function fieldValue(note: VaultNote, field: string, current?: VaultNote | null): string {
  const key = field.trim();
  const read = builtins.get(key);
  if (read) return read(note, current);
  if (key.startsWith("file.frontmatter.")) return formatValue(note.frontmatter[key.slice("file.frontmatter.".length)]);
  const raw = note.frontmatter[key] ?? note.frontmatter[key.replace(/^file\./, "")];
  if (raw != null) return formatValue(raw);
  const nested = key.split(".");
  if (nested.length > 1) {
    const parent = note.frontmatter[nested[0]];
    if (Array.isArray(parent) && nested[1] === "length") return String(parent.length);
  }
  return "";
}

function rawField(note: VaultNote, field: string): FrontmatterValue | undefined {
  return note.frontmatter[field] ?? note.frontmatter[field.replace(/^file\./, "")];
}

function formatValue(value: FrontmatterValue | undefined) {
  if (value == null) return "";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function compare(left: string, right: string) {
  const leftNum = Number(left);
  const rightNum = Number(right);
  if (left && right && Number.isFinite(leftNum) && Number.isFinite(rightNum)) return leftNum - rightNum;
  return left.localeCompare(right, undefined, { sensitivity: "base" });
}

function matchesWhere(note: VaultNote, clause: DataviewWhere, current?: VaultNote | null) {
  const value = fieldValue(note, clause.field, current);
  if (clause.op === "contains") return value.toLowerCase().includes(clause.value.toLowerCase());
  const order = compare(value, clause.value);
  if (clause.op === "=") return value.toLowerCase() === clause.value.toLowerCase();
  if (clause.op === "!=") return value.toLowerCase() !== clause.value.toLowerCase();
  if (clause.op === ">") return order > 0;
  if (clause.op === "<") return order < 0;
  if (clause.op === ">=") return order >= 0;
  return order <= 0;
}

function matchesQuery(note: VaultNote, query: DataviewQuery, current?: VaultNote | null) {
  if (!query.where.length) return true;
  return query.where.some(group => group.every(clause => matchesWhere(note, clause, current)));
}

function inSource(note: VaultNote, from: DataviewSource) {
  if (from.type === "all") return true;
  if (from.type === "folder") {
    const folder = from.value.toLowerCase();
    return note.path.toLowerCase() === folder || note.path.toLowerCase().startsWith(folder + "/");
  }
  if (from.type === "tag") return note.tags.some(tag => tag.toLowerCase() === from.value.toLowerCase());
  const target = from.value.toLowerCase();
  const title = noteTitle(from.value).toLowerCase();
  return note.links.some(link => link.target.toLowerCase() === target || noteTitle(link.target).toLowerCase() === title)
    || note.resolved.some(path => path.toLowerCase() === target || noteTitle(path).toLowerCase() === title);
}

export function runDataviewQuery(source: string, notes: readonly VaultNote[], current?: VaultNote | null): DataviewResult {
  try {
    const query = parseDataviewQuery(source);
    const selected = notes.filter(note => inSource(note, query.from) && matchesQuery(note, query, current));
    const rows: DataviewRow[] = [];
    for (const note of selected) {
      if (query.flatten) {
        const raw = rawField(note, query.flatten);
        const items = Array.isArray(raw) ? raw : fieldValue(note, query.flatten, current).split(",").map(item => item.trim()).filter(Boolean);
        if (!items.length) rows.push({ note, values: { ...rowValues(note, query, current), [query.flatten]: "" } });
        else for (const item of items) rows.push({ note, values: { ...rowValues(note, query, current), [query.flatten]: String(item) } });
      } else {
        rows.push({ note, values: rowValues(note, query, current) });
      }
    }
    if (query.sort) {
      const dir = query.sort.dir === "DESC" ? -1 : 1;
      rows.sort((left, right) => dir * compare(
        fieldValue(left.note, query.sort!.field, current),
        fieldValue(right.note, query.sort!.field, current),
      ));
    } else {
      rows.sort((left, right) => left.note.title.localeCompare(right.note.title));
    }
    const limited = query.limit != null ? rows.slice(0, query.limit) : rows;
    if (!query.group) return { query, rows: limited };
    const grouped = new Map<string, DataviewRow[]>();
    for (const row of limited) {
      const key = fieldValue(row.note, query.group, current) || "(none)";
      const list = grouped.get(key) ?? [];
      list.push(row);
      grouped.set(key, list);
    }
    const groups = [...grouped.entries()].sort((left, right) => left[0].localeCompare(right[0])).map(([key, groupRows]) => ({ key, rows: groupRows }));
    return { query, rows: groups.flatMap(group => group.rows), groups };
  } catch (caught) {
    return {
      query: { kind: "LIST", columns: [], from: { type: "all" }, where: [] },
      rows: [],
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

function rowValues(note: VaultNote, query: DataviewQuery, current?: VaultNote | null) {
  const columns = query.kind === "TABLE" ? query.columns : ["file.link"];
  return Object.fromEntries(columns.map(column => [column, fieldValue(note, column, current)]));
}
