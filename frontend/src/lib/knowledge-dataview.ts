import { noteTitle, slashPath, type FrontmatterValue } from "./knowledge-wiki";
import type { VaultNote } from "./knowledge-index";

export type DataviewKind = "LIST" | "TABLE" | "TASK";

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
  task?: { text: string; done: boolean; line: number };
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

const KIND = /^(LIST|TABLE|TASK)\b(.*)$/i;

export function parseDataviewQuery(source: string): DataviewQuery {
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("//"));
  if (!lines.length) throw new Error("Dataview query is empty.");
  const head = KIND.exec(lines[0]);
  if (!head) throw new Error("Start a Dataview query with LIST, TABLE, or TASK.");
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

export function fieldValue(note: VaultNote, field: string, current?: VaultNote | null, task?: DataviewRow["task"]): string {
  const key = field.trim();
  if (key === "file.name" || key === "file.title") return note.title;
  if (key === "file.path") return note.path;
  if (key === "file.folder") return note.path.split("/").slice(0, -1).join("/");
  if (key === "file.link") return "[[" + note.title + "]]";
  if (key === "file.mtime") return String(note.mtimeMs);
  if (key === "file.tags") return note.tags.join(", ");
  if (key === "file.outlinks") return note.links.map(link => link.target).join(", ");
  if (key === "file.inlinks") return note.inlinks.join(", ");
  if (key === "this.file.name") return current?.title ?? "";
  if (key === "this.file.path") return current?.path ?? "";
  if (key === "file.aliases") return note.aliases.join(", ");
  if (key.startsWith("file.frontmatter.")) return formatValue(note.frontmatter[key.slice("file.frontmatter.".length)]);
  if (key === "task.text") return task?.text ?? "";
  if (key === "task.done" || key === "completed") return task ? String(task.done) : "";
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

function matchesWhere(note: VaultNote, clause: DataviewWhere, current?: VaultNote | null, task?: DataviewRow["task"]) {
  const value = fieldValue(note, clause.field, current, task);
  if (clause.op === "contains") return value.toLowerCase().includes(clause.value.toLowerCase());
  const order = compare(value, clause.value);
  if (clause.op === "=") return value.toLowerCase() === clause.value.toLowerCase();
  if (clause.op === "!=") return value.toLowerCase() !== clause.value.toLowerCase();
  if (clause.op === ">") return order > 0;
  if (clause.op === "<") return order < 0;
  if (clause.op === ">=") return order >= 0;
  return order <= 0;
}

function matchesQuery(note: VaultNote, query: DataviewQuery, current?: VaultNote | null, task?: DataviewRow["task"]) {
  if (!query.where.length) return true;
  return query.where.some(group => group.every(clause => matchesWhere(note, clause, current, task)));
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
    let selected = notes.filter(note => inSource(note, query.from));
    const rows: DataviewRow[] = [];
    if (query.kind === "TASK") {
      for (const note of selected) {
        for (const task of note.tasks) {
          if (matchesQuery(note, query, current, task)) {
            rows.push({ note, task, values: rowValues(note, query, current, task) });
          }
        }
      }
    } else {
      selected = selected.filter(note => matchesQuery(note, query, current));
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
    }
    if (query.sort) {
      const dir = query.sort.dir === "DESC" ? -1 : 1;
      rows.sort((left, right) => dir * compare(
        fieldValue(left.note, query.sort!.field, current, left.task),
        fieldValue(right.note, query.sort!.field, current, right.task),
      ));
    } else {
      rows.sort((left, right) => left.note.title.localeCompare(right.note.title));
    }
    const limited = query.limit != null ? rows.slice(0, query.limit) : rows;
    if (!query.group) return { query, rows: limited };
    const grouped = new Map<string, DataviewRow[]>();
    for (const row of limited) {
      const key = fieldValue(row.note, query.group, current, row.task) || "(none)";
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

function rowValues(note: VaultNote, query: DataviewQuery, current?: VaultNote | null, task?: DataviewRow["task"]) {
  const columns = query.kind === "TABLE" ? query.columns : query.kind === "TASK" ? ["task.text", "file.link"] : ["file.link"];
  return Object.fromEntries(columns.map(column => [column, fieldValue(note, column, current, task)]));
}
