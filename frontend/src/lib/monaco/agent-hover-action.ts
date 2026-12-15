import type { editor, IRange } from "monaco-editor";
import { attachToAgent, buildErrorAgentContext, type ErrorDiagnosticInput } from "../agent-context";
import { editorPathForFile } from "../stores/projects";
import { useEditor } from "../stores/editor";
import { monaco } from "./setup";

export const HOVER_ADD_TO_AGENT_COMMAND = "ce-ade.hoverAddToAgent";

function toDiagnosticInput(marker: editor.IMarker): ErrorDiagnosticInput {
  const code = typeof marker.code === "object" ? String(marker.code.value) : marker.code;
  return {
    startLineNumber: marker.startLineNumber,
    startColumn: marker.startColumn,
    endLineNumber: marker.endLineNumber,
    endColumn: marker.endColumn,
    severityLabel: monaco.MarkerSeverity[marker.severity] ?? "Error",
    source: marker.source || undefined,
    code: code || undefined,
    message: marker.message,
    related: marker.relatedInformation?.map((info) => ({
      path: info.resource.fsPath || info.resource.path,
      line: info.startLineNumber,
      column: info.startColumn,
      message: info.message,
    })),
  };
}

let registered = false;

export function registerAgentHoverAction(projectFor: (model: editor.ITextModel) => string | undefined) {
  if (registered) return;
  registered = true;

  monaco.editor.registerCommand(HOVER_ADD_TO_AGENT_COMMAND, (_accessor, uriString: string, range: IRange) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uriString));
    if (!model || model.isDisposed()) return;
    const project = projectFor(model) ?? useEditor.getState().project;
    if (!project) return;
    const path = editorPathForFile(project, model.uri.fsPath) ?? model.uri.fsPath;
    const allMarkers = monaco.editor.getModelMarkers({ resource: model.uri });
    let matching = allMarkers.filter((marker) => monaco.Range.areIntersectingOrTouching(marker, range));
    if (!matching.length) {
      matching = allMarkers.filter(
        (marker) => marker.startLineNumber <= range.endLineNumber && marker.endLineNumber >= range.startLineNumber,
      );
    }
    const context = buildErrorAgentContext({
      path,
      language: model.getLanguageId(),
      lines: model.getLinesContent(),
      markers: matching.map(toDiagnosticInput),
      range,
    });
    attachToAgent([context], project);
    for (const ed of monaco.editor.getEditors()) {
      if (ed.getModel() === model) {
        (ed.getContribution("editor.contrib.contentHover") as { hideContentHover?: () => void } | null)?.hideContentHover?.();
      }
    }
  });

  monaco.languages.registerCodeActionProvider(
    "*",
    {
      provideCodeActions(model, range, context) {
        if (!context.markers.length) return;
        const project = projectFor(model) ?? useEditor.getState().project;
        if (!project) return;
        return {
          actions: [
            {
              title: "Add to Agent",
              kind: "quickfix.agent",
              isAI: true,
              diagnostics: context.markers,
              command: {
                id: HOVER_ADD_TO_AGENT_COMMAND,
                title: "Add to Agent",
                arguments: [model.uri.toString(), range],
              },
            },
          ],
          dispose() {},
        };
      },
    },
    { providedCodeActionKinds: ["quickfix.agent"] },
  );
}
