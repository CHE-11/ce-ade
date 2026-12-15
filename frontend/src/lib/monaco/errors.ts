import type { editor } from "monaco-editor";
import { create } from "zustand";
import { monaco } from "./setup";

export type FileErrors = { project: string; path: string; errors: editor.IMarker[] };
export const useFileErrors = create<Record<string, FileErrors>>(() => ({}));
const watched = new Map<string, () => void>();

monaco.editor.onDidChangeMarkers(resources => {
  for (const uri of resources) watched.get(uri.toString())?.();
});

// Track only editable documents, excluding diff snapshots and virtual models.
export function trackErrors(project: string, path: string, model: editor.ITextModel) {
  const uri = model.uri.toString();
  const key = project + "\0" + path;
  const clear = () => {
    const next = { ...useFileErrors.getState() };
    if (!next[key]) return;
    delete next[key];
    useFileErrors.setState(next, true);
  };
  const update = () => {
    const errors = monaco.editor.getModelMarkers({ resource: model.uri })
      .filter(marker => marker.severity === monaco.MarkerSeverity.Error)
      .sort((a, b) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn);
    if (!errors.length) return clear();
    useFileErrors.setState({ [key]: { project, path, errors } });
  };
  watched.set(uri, update);
  model.onWillDispose(() => {
    watched.delete(uri);
    clear();
  });
  update();
}
