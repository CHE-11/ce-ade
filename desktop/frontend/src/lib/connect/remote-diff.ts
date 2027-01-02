// Git sends a HEAD patch for one working file and full patches for the index,
// committed work and incoming commits. Never use a parsed path as a Git argument.
export type PatchLine = {
  kind: "file" | "note" | "hunk" | "context" | "added" | "removed";
  text: string; before?: number; after?: number;
};

function fileLabel(header: string) {
  // --no-renames repeats the same path, including spaces and even ' b/'.
  const pair = /^a\/(.+) b\/\1$/.exec(header);
  if (pair) return pair[1];
  const quoted = /^"a\/(.+)" "b\/\1"$/.exec(header);
  if (!quoted) return header;
  const decoder = new TextDecoder();
  return quoted[1].replace(/(?:\\[0-7]{3})+|\\["\\]/g, part => part.length === 2 ? part[1]
    : decoder.decode(Uint8Array.from(part.split("\\").slice(1), octal => parseInt(octal, 8))));
}

export function remoteDiff(text: string, untracked = false) {
  const rows: PatchLine[] = [];
  const files = new Set<string>();
  let before = 0, after = 1, additions = 0, deletions = 0, hunk = false;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    if (untracked) {
      rows.push({ kind: "added", text: line, after: after++ });
      additions++;
      continue;
    }
    if (line.startsWith("diff --git ")) {
      const path = fileLabel(line.slice(11));
      files.add(path);
      rows.push({ kind: "file", text: path });
      hunk = false;
      continue;
    }
    const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (range) {
      before = Number(range[1]);
      after = Number(range[2]);
      hunk = true;
      rows.push({ kind: "hunk", text: line });
    } else if (hunk && line.startsWith("+")) {
      rows.push({ kind: "added", text: line.slice(1), after: after++ });
      additions++;
    } else if (hunk && line.startsWith("-")) {
      rows.push({ kind: "removed", text: line.slice(1), before: before++ });
      deletions++;
    } else if (hunk && line.startsWith(" ")) {
      rows.push({ kind: "context", text: line.slice(1), before: before++, after: after++ });
    } else if (line && !/^(index |--- |\+\+\+ )/.test(line)) {
      rows.push({ kind: "note", text: line });
    }
  }
  if (untracked && text && !text.endsWith("\n")) rows.push({ kind: "note", text: "No newline at end of file" });
  return { rows, files, additions, deletions };
}
