export function* annotations(text: string) {
  const pattern = /\/\/\s*ENDPOINTER\s*<(frontend|backend)>\s*method:\s*"([^"]+)",\s*endpoint:\s*"([^"]+)"/g;
  for (const match of text.matchAll(pattern)) {
    const endColumn = match.index + match[0].length;
    yield {
      side: match[1] as "frontend" | "backend",
      label: match[2] + " " + match[3],
      commentColumn: match.index + 1,
      startColumn: endColumn - match[3].length,
      endColumn,
    };
  }
}

export function frontendLinkAt(text: string, column: number, modifier: boolean) {
  for (const link of annotations(text)) {
    if (link.side !== "frontend") continue;
    const start = modifier ? link.commentColumn : link.startColumn;
    if (column >= start && column <= link.endColumn) return link.label;
  }
}
