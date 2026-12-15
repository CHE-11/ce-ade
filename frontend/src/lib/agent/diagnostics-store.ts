import { useShallow } from "zustand/react/shallow";
import { useFileErrors } from "../monaco/errors";
import { projectKey } from "../paths";
import { useLsp } from "../stores/lsp";
import { mergeProjectDiagnostics, type DiagnosticItem } from "./diagnostics";

export function collectProjectDiagnostics(project: string | null): DiagnosticItem[] {
  if (!project) return [];
  const prefix = `${projectKey(project)}\u0000`;

  const lspDiagMap = useLsp.getState().diagnostics;
  const lspItems: DiagnosticItem[] = [];
  for (const [key, list] of Object.entries(lspDiagMap)) {
    if (!key.startsWith(prefix)) continue;
    for (const item of list) {
      lspItems.push({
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

  const fileErrorMap = useFileErrors.getState();
  const monacoItems: DiagnosticItem[] = [];
  for (const entry of Object.values(fileErrorMap)) {
    if (projectKey(entry.project) !== projectKey(project)) continue;
    for (const marker of entry.errors) {
      monacoItems.push({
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

  return mergeProjectDiagnostics(lspItems, monacoItems);
}

export function useProjectDiagnostics(project: string | null): DiagnosticItem[] {
  const targetKey = project ? projectKey(project) : "";
  const lspDiagMap = useLsp(
    useShallow((state) => {
      if (!targetKey) return [];
      const prefix = `${targetKey}\u0000`;
      const out: DiagnosticItem[] = [];
      for (const [key, list] of Object.entries(state.diagnostics)) {
        if (!key.startsWith(prefix)) continue;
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
    }),
  );
  const monacoItems = useFileErrors(
    useShallow((state) => {
      if (!targetKey) return [];
      const out: DiagnosticItem[] = [];
      for (const entry of Object.values(state)) {
        if (projectKey(entry.project) !== targetKey) continue;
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
    }),
  );
  return mergeProjectDiagnostics(lspDiagMap, monacoItems);
}
