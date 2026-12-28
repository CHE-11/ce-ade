import { parseFrontmatter, type Frontmatter, type FrontmatterValue } from "./knowledge-wiki";

export type PropertyKind = "text" | "list" | "number" | "checkbox" | "date" | "datetime" | "tags";

export type NoteProperty = {
  key: string;
  kind: PropertyKind;
  value: FrontmatterValue;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/;

export function inferPropertyKind(key: string, value: FrontmatterValue): PropertyKind {
  if (key === "tags" || key === "tag" || key === "aliases" || key === "alias") return key.startsWith("alias") ? "list" : "tags";
  if (typeof value === "boolean") return "checkbox";
  if (typeof value === "number") return "number";
  if (Array.isArray(value)) return "list";
  if (DATE.test(value)) return "date";
  if (DATETIME.test(value)) return "datetime";
  return "text";
}

export function noteProperties(frontmatter: Frontmatter): NoteProperty[] {
  return Object.entries(frontmatter).map(([key, value]) => ({ key, kind: inferPropertyKind(key, value), value }));
}

function quote(value: string) {
  return /[:#\[\]{},&*?|<>=!%@`]|^\s|\s$/.test(value) ? JSON.stringify(value) : value;
}

export function serializeFrontmatter(data: Frontmatter) {
  const lines = ["---"];
  // The parser exposes nested YAML as dotted property names.
  const groups = new Map<string, string[]>();
  for (const [name, value] of Object.entries(data)) {
    const nested = /^([\w-]+)\.([\w-]+)$/.exec(name);
    const parent = nested?.[1] ?? name;
    const group = groups.get(parent) ?? (nested ? [parent + ":"] : []);
    groups.set(parent, group);
    const key = nested ? "  " + nested[2] : name;
    if (Array.isArray(value)) {
      group.push(key + ":");
      for (const item of value) group.push((nested ? "    - " : "  - ") + quote(String(item)));
      continue;
    }
    group.push(key + ": " + (typeof value === "string" ? quote(value) : String(value)));
  }
  for (const group of groups.values()) lines.push(...group);
  lines.push("---");
  return lines.join("\n") + "\n";
}

export function writeFrontmatter(text: string, data: Frontmatter) {
  const parsed = parseFrontmatter(text);
  const body = parsed.end ? parsed.body.replace(/^\r?\n/, "") : text;
  if (!Object.keys(data).length) return body;
  return serializeFrontmatter(data) + (body.startsWith("\n") ? body : "\n" + body);
}

export function setNoteProperty(text: string, key: string, value: FrontmatterValue | null) {
  const parsed = parseFrontmatter(text);
  const next = { ...parsed.data };
  if (value == null || value === "") delete next[key];
  else next[key] = value;
  return writeFrontmatter(text, next);
}

export function parsePropertyInput(kind: PropertyKind, raw: string): FrontmatterValue {
  if (kind === "checkbox") return raw === "true" || raw === "1" || raw === "yes";
  if (kind === "number") {
    const value = Number(raw);
    return Number.isFinite(value) ? value : raw;
  }
  if (kind === "list" || kind === "tags") return raw.split(/[,\n]/).map(item => item.trim().replace(/^#/, "")).filter(Boolean);
  return raw;
}

export function formatPropertyValue(value: FrontmatterValue) {
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}
