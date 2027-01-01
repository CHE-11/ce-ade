export type ListKind = "bullet" | "number" | "alpha" | "checklist";

export type ComposerEdit = {
  text: string;
  caret: number;
};

type ParsedListLine = {
  kind: ListKind;
  indent: string;
  marker: string;
  content: string;
  bullet?: string;
  delim?: string;
  number?: number;
  letter?: string;
};

const CHECKLIST_RE = /^([ \t]*)([-*+]) \[([ xX])\] (.*)$/;
const BULLET_RE = /^([ \t]*)([-*+•]) (.*)$/;
const NUMBER_RE = /^([ \t]*)(\d+)([.)]) (.*)$/;
const ALPHA_RE = /^([ \t]*)([a-zA-Z])([.)]) (.*)$/;

export function parseListLine(line: string): ParsedListLine | null {
  let match = CHECKLIST_RE.exec(line);
  if (match) {
    return {
      kind: "checklist",
      indent: match[1],
      bullet: match[2],
      marker: `${match[1]}${match[2]} [${match[3]}] `,
      content: match[4],
    };
  }
  match = BULLET_RE.exec(line);
  if (match) {
    return {
      kind: "bullet",
      indent: match[1],
      bullet: match[2],
      marker: `${match[1]}${match[2]} `,
      content: match[3],
    };
  }
  match = NUMBER_RE.exec(line);
  if (match) {
    return {
      kind: "number",
      indent: match[1],
      number: Number(match[2]),
      delim: match[3],
      marker: `${match[1]}${match[2]}${match[3]} `,
      content: match[4],
    };
  }
  match = ALPHA_RE.exec(line);
  if (match) {
    return {
      kind: "alpha",
      indent: match[1],
      letter: match[2],
      delim: match[3],
      marker: `${match[1]}${match[2]}${match[3]} `,
      content: match[4],
    };
  }
  return null;
}

function nextMarkerFor(parsed: ParsedListLine): string {
  if (parsed.kind === "checklist") {
    return `${parsed.indent}${parsed.bullet ?? "-"} [ ] `;
  }
  if (parsed.kind === "bullet") {
    return `${parsed.indent}${parsed.bullet ?? "-"} `;
  }
  if (parsed.kind === "number") {
    return `${parsed.indent}${(parsed.number ?? 0) + 1}${parsed.delim ?? "."} `;
  }
  const code = (parsed.letter ?? "a").charCodeAt(0);
  const isLower = code >= 97 && code <= 122;
  const isUpper = code >= 65 && code <= 90;
  if ((isLower && code < 122) || (isUpper && code < 90)) {
    return `${parsed.indent}${String.fromCharCode(code + 1)}${parsed.delim ?? "."} `;
  }
  return `${parsed.indent}- `;
}

function lineBounds(text: string, caret: number) {
  const safe = Math.max(0, Math.min(caret, text.length));
  const start = text.lastIndexOf("\n", Math.max(0, safe - 1)) + 1;
  const nextBreak = text.indexOf("\n", safe);
  const end = nextBreak < 0 ? text.length : nextBreak;
  return { start, end, safe };
}

function outdentString(indent: string): string {
  if (indent.startsWith("\t")) return indent.slice(1);
  if (indent.endsWith("\t")) return indent.slice(0, -1);
  if (indent.length >= 2) return indent.slice(2);
  return "";
}

/** Renumber consecutive ordered items at the same indent starting at `startLine`. */
function renumberOrderedFrom(lines: string[], startLine: number, indent: string, delim: string, startNum: number) {
  let expected = startNum;
  for (let i = startLine; i < lines.length; i += 1) {
    const parsed = parseListLine(lines[i]);
    if (!parsed || parsed.indent !== indent || parsed.kind !== "number" || parsed.delim !== delim) break;
    lines[i] = `${indent}${expected}${delim} ${parsed.content}`;
    expected += 1;
  }
}

export function continueListOnEnter(value: string, caret: number): ComposerEdit | null {
  const { start, end, safe } = lineBounds(value, caret);
  const line = value.slice(start, end);
  const parsed = parseListLine(line);
  if (!parsed) return null;

  const contentStart = start + parsed.marker.length;
  if (safe < contentStart) return null;

  // Empty item: outdent if nested, otherwise exit the list.
  if (parsed.content.trim() === "") {
    if (parsed.indent.length > 0) {
      const nextIndent = outdentString(parsed.indent);
      const replaced = parsed.marker.slice(parsed.indent.length);
      const nextLine = `${nextIndent}${replaced}`;
      const nextText = value.slice(0, start) + nextLine + value.slice(end);
      return { text: nextText, caret: start + nextLine.length };
    }
    const nextText = value.slice(0, start) + value.slice(end);
    return { text: nextText, caret: start };
  }

  const before = value.slice(start, safe);
  const after = value.slice(safe, end);
  const nextMarker = nextMarkerFor(parsed);

  const linesBefore = value.slice(0, start).split("\n");
  const currentIndex = start === 0 ? 0 : linesBefore.length - 1;
  const tailLines = value.slice(end).split("\n");
  const allLines = [
    ...(start === 0 ? [] : value.slice(0, start - 1).split("\n")),
    before,
    `${nextMarker}${after}`,
    ...(end === value.length ? [] : tailLines.slice(1)),
  ];

  const insertedIndex = currentIndex + 1;
  if (parsed.kind === "number" && parsed.number != null) {
    renumberOrderedFrom(allLines, insertedIndex + 1, parsed.indent, parsed.delim ?? ".", parsed.number + 2);
  }

  const nextText = allLines.join("\n");
  let offset = 0;
  for (let i = 0; i < insertedIndex; i += 1) {
    offset += allLines[i].length + 1;
  }
  return { text: nextText, caret: offset + nextMarker.length };
}

export function indentListOnTab(value: string, caret: number, outdent: boolean): ComposerEdit | null {
  const { start, end, safe } = lineBounds(value, caret);
  const line = value.slice(start, end);
  const parsed = parseListLine(line);
  if (!parsed) return null;

  if (outdent) {
    if (parsed.indent.length === 0) return null;
    const nextIndent = outdentString(parsed.indent);
    const removed = parsed.indent.length - nextIndent.length;
    const restOfLine = line.slice(parsed.indent.length);
    const nextLine = `${nextIndent}${restOfLine}`;
    const nextText = value.slice(0, start) + nextLine + value.slice(end);
    return { text: nextText, caret: Math.max(start, safe - removed) };
  }

  const nextIndent = `${parsed.indent}  `;
  let nextLine = `  ${line}`;
  let caretDelta = 2;
  if (parsed.kind === "number") {
    const markerBody = `1${parsed.delim ?? "."} `;
    nextLine = `${nextIndent}${markerBody}${parsed.content}`;
    caretDelta = nextLine.length - line.length;
  }
  const nextText = value.slice(0, start) + nextLine + value.slice(end);
  return { text: nextText, caret: Math.max(start, safe + caretDelta) };
}

export function backspaceEmptyListMarker(value: string, caret: number): ComposerEdit | null {
  const { start, end, safe } = lineBounds(value, caret);
  const line = value.slice(start, end);
  const parsed = parseListLine(line);
  if (!parsed || parsed.content.length > 0) return null;
  if (safe !== start + parsed.marker.length) return null;
  const nextText = value.slice(0, start) + value.slice(end);
  return { text: nextText, caret: start };
}

export function toggleListOnLine(value: string, caret: number, kind: "bullet" | "number" | "checklist"): ComposerEdit {
  const { start, end, safe } = lineBounds(value, caret);
  const line = value.slice(start, end);
  const parsed = parseListLine(line);
  const relativeCaret = Math.max(0, safe - start);

  if (parsed && parsed.kind === kind) {
    const nextText = value.slice(0, start) + parsed.indent + parsed.content + value.slice(end);
    const shift = parsed.marker.length - parsed.indent.length;
    return { text: nextText, caret: start + Math.max(parsed.indent.length, relativeCaret - shift) };
  }

  const indent = parsed ? parsed.indent : (/^([ \t]*)/.exec(line)?.[1] ?? "");
  const body = parsed ? parsed.content : line.slice(indent.length);

  let nextMarker = `${indent}- `;
  if (kind === "checklist") {
    nextMarker = `${indent}- [ ] `;
  } else if (kind === "number") {
    let num = 1;
    if (start > 0) {
      const prevStart = value.lastIndexOf("\n", Math.max(0, start - 2)) + 1;
      const prevLine = value.slice(prevStart, start - 1);
      const prevParsed = parseListLine(prevLine);
      if (prevParsed && prevParsed.kind === "number" && prevParsed.indent === indent && prevParsed.number != null) {
        num = prevParsed.number + 1;
      }
    }
    nextMarker = `${indent}${num}. `;
  }

  const nextLine = `${nextMarker}${body}`;
  const oldPrefixLen = parsed ? parsed.marker.length : indent.length;
  const delta = nextMarker.length - oldPrefixLen;
  const nextText = value.slice(0, start) + nextLine + value.slice(end);
  const nextCaret = relativeCaret <= oldPrefixLen ? start + nextMarker.length : start + relativeCaret + delta;
  return { text: nextText, caret: nextCaret };
}
