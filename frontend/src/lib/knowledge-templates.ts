export function uniqueNoteName(title = "Untitled", date = new Date()) {
  const stamp = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0"),
  ].join("");
  const clean = title.trim() || "Untitled";
  return stamp + " " + clean;
}

function shiftDate(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function ymd(date = new Date()) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}

function hms(date: Date) {
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}

export function applyTemplate(source: string, title: string, date = new Date()) {
  return source
    .replaceAll("{{title}}", title)
    .replaceAll("{{date}}", ymd(date))
    .replaceAll("{{time}}", hms(date))
    .replaceAll("{{yesterday}}", ymd(shiftDate(date, -1)))
    .replaceAll("{{tomorrow}}", ymd(shiftDate(date, 1)));
}

export const SLASH_COMMANDS = [
  { id: "h1", label: "Heading 1", insert: "# " },
  { id: "h2", label: "Heading 2", insert: "## " },
  { id: "h3", label: "Heading 3", insert: "### " },
  { id: "bullet", label: "Bullet list", insert: "- " },
  { id: "checklist", label: "Checklist", insert: "- [ ] Task" },
  { id: "callout", label: "Callout", insert: "> [!note]\n> " },
  { id: "table", label: "Table", insert: "| Column | Column |\n| --- | --- |\n|  |  |\n" },
  { id: "link", label: "Wiki link", insert: "[[]]" },
  { id: "embed", label: "Embed", insert: "![[]]" },
  { id: "dataview", label: "Dataview", insert: "```dataview\nLIST\n```\n" },
  { id: "mermaid", label: "Mermaid", insert: "```mermaid\ngraph TD\n  A --> B\n```\n" },
  { id: "template", label: "Insert template", insert: "" },
] as const;
