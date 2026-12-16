/** Resolve only visible, mutable entries. A folder already includes its descendants. */
export function explorerTargets(
  rows: readonly { entry: { relativePath: string; kind: string } }[],
  selection: string[],
  multiRoot: boolean,
) {
  const wanted = new Set(selection);
  const targets = rows.flatMap(({ entry }) => {
    const path = entry.relativePath;
    if (!path || !wanted.has(path) || (multiRoot && !path.includes("/"))) return [];
    return [{ path, folder: entry.kind === "folder" }];
  });
  const folders = new Set(targets.filter(item => item.folder).map(item => item.path));
  return targets.filter(({ path }) => {
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
      if (folders.has(path.slice(0, slash))) return false;
    }
    return true;
  });
}
