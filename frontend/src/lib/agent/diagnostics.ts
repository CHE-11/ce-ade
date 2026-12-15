export type DiagnosticSeverity = "error" | "warning" | "info" | "hint";

export type DiagnosticItem = {
  path: string;
  line: number;
  column: number;
  severity: DiagnosticSeverity;
  source: string | null;
  code: string | null;
  message: string;
  isNew?: boolean;
};

export function diagnosticFingerprint(item: Pick<DiagnosticItem, "path" | "line" | "column" | "message">): string {
  const norm = item.path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
  return `${norm}|${item.line}|${item.column}|${item.message.trim()}`;
}

export function mergeProjectDiagnostics(
  lspItems: readonly DiagnosticItem[],
  monacoItems: readonly DiagnosticItem[],
): DiagnosticItem[] {
  const merged = new Map<string, DiagnosticItem>();
  for (const item of lspItems) {
    merged.set(diagnosticFingerprint(item), item);
  }
  for (const item of monacoItems) {
    const fp = diagnosticFingerprint(item);
    if (!merged.has(fp)) merged.set(fp, item);
  }
  const rank = (s: DiagnosticSeverity) => (s === "error" ? 0 : s === "warning" ? 1 : s === "info" ? 2 : 3);
  return [...merged.values()].sort(
    (a, b) => rank(a.severity) - rank(b.severity) || a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column,
  );
}

export function diffDiagnosticsBaseline(
  baselineFingerprints: ReadonlySet<string>,
  currentItems: readonly DiagnosticItem[],
  editedFiles?: readonly string[],
): { newErrors: DiagnosticItem[]; preExistingCount: number } {
  const editedSet = editedFiles?.length
    ? new Set(editedFiles.map((p) => p.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase()))
    : null;
  const newErrors: DiagnosticItem[] = [];
  let preExistingCount = 0;
  for (const item of currentItems) {
    if (item.severity !== "error") continue;
    const fp = diagnosticFingerprint(item);
    if (baselineFingerprints.has(fp)) {
      preExistingCount += 1;
      continue;
    }
    if (editedSet) {
      const norm = item.path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
      if (!editedSet.has(norm)) {
        preExistingCount += 1;
        continue;
      }
    }
    newErrors.push({ ...item, isNew: true });
  }
  return { newErrors, preExistingCount };
}

export function formatDiagnosticsForAgent(items: readonly DiagnosticItem[], maxItems = 25): string {
  return items
    .slice(0, maxItems)
    .map((d) => {
      const src = [d.source, d.code].filter(Boolean).join(" ");
      return `- ${d.path}:${d.line}:${d.column} [${d.severity}${src ? ` ${src}` : ""}] ${d.message}`;
    })
    .join("\n");
}
