import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useFileErrors, type FileErrors } from "../monaco/error-store";
import { projectKey } from "../paths";
import { useLsp, type LspFileDiagnostic } from "../stores/lsp";
import { mergeProjectDiagnostics, type DiagnosticItem } from "./diagnostics";

const EMPTY_DIAGNOSTICS: DiagnosticItem[] = [];

function mapLspDiagnostics(lists: readonly LspFileDiagnostic[][]): DiagnosticItem[] {
  const out: DiagnosticItem[] = [];
  for (const list of lists) {
    for (const item of list) {
      out.push({
        path: item.path,
        line: item.line,
        column: item.column,
        severity: item.severity,
        source: item.source,
        code: item.code,
        message: item.message,
      });
    }
  }
  return out;
}

function mapMonacoErrors(entries: readonly FileErrors[]): DiagnosticItem[] {
  const out: DiagnosticItem[] = [];
  for (const entry of entries) {
    for (const marker of entry.errors) {
      out.push({
        path: entry.path,
        line: marker.startLineNumber,
        column: marker.startColumn,
        severity: "error",
        source: marker.source ?? "editor",
        code: typeof marker.code === "string" ? marker.code : marker.code?.value ?? null,
        message: marker.message,
      });
    }
  }
  return out;
}

export function collectProjectDiagnostics(project: string | null): DiagnosticItem[] {
  if (!project) return [];
  const targetKey = projectKey(project);
  const prefix = `${targetKey}\u0000`;

  const lspLists: LspFileDiagnostic[][] = [];
  for (const [key, list] of Object.entries(useLsp.getState().diagnostics)) {
    if (key.startsWith(prefix) && list.length > 0) lspLists.push(list);
  }

  const fileErrorEntries: FileErrors[] = [];
  for (const entry of Object.values(useFileErrors.getState())) {
    if (projectKey(entry.project) === targetKey && entry.errors.length > 0) {
      fileErrorEntries.push(entry);
    }
  }

  return mergeProjectDiagnostics(
    mapLspDiagnostics(lspLists),
    mapMonacoErrors(fileErrorEntries),
  );
}

export function useProjectDiagnostics(project: string | null): DiagnosticItem[] {
  const targetKey = project ? projectKey(project) : "";
  const lspLists = useLsp(
    useShallow((state) => {
      if (!targetKey) return [];
      const prefix = `${targetKey}\u0000`;
      const out: LspFileDiagnostic[][] = [];
      for (const [key, list] of Object.entries(state.diagnostics)) {
        if (key.startsWith(prefix) && list.length > 0) out.push(list);
      }
      return out;
    }),
  );
  const fileErrorEntries = useFileErrors(
    useShallow((state) => {
      if (!targetKey) return [];
      const out: FileErrors[] = [];
      for (const entry of Object.values(state)) {
        if (projectKey(entry.project) === targetKey && entry.errors.length > 0) out.push(entry);
      }
      return out;
    }),
  );
  return useMemo(() => {
    if (!targetKey || (lspLists.length === 0 && fileErrorEntries.length === 0)) {
      return EMPTY_DIAGNOSTICS;
    }
    return mergeProjectDiagnostics(
      mapLspDiagnostics(lspLists),
      mapMonacoErrors(fileErrorEntries),
    );
  }, [targetKey, lspLists, fileErrorEntries]);
}
