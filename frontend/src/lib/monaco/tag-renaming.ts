import * as monaco from "monaco-editor";
import { useSettings } from "../stores/settings";
import { findTagPair, tagLanguage } from "./tag-pairs";

/** Let Monaco manage the mirror ranges, selection movement, Escape and undo grouping. */
export function registerTagRenaming() {
  let registration: monaco.IDisposable | undefined;
  function configure(value: string) {
    registration?.dispose();
    const enabled = new Set(value.toLowerCase().split(/[,\s]+/).filter(Boolean));
    if (!enabled.size) return;
    registration = monaco.languages.registerLinkedEditingRangeProvider("*", {
      provideLinkedEditingRanges(model, position) {
        const id = model.getLanguageId();
        const language = tagLanguage(id, model.uri.path);
        if (!enabled.has("*") && !enabled.has(id) && !enabled.has(language)) return;
        // Cursor movement outside of tag names must not materialize the entire document.
        const prefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        if (!/<\/?[\p{L}\p{N}_$.:-]*$/u.test(prefix)) return;
        const pair = findTagPair(model.getValue(), model.getOffsetAt(position), language);
        if (!pair) return;
        return {
          ranges: pair.map(({ start, name }) =>
            monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(start + name.length)),
          ),
          wordPattern: /^[\p{L}\p{N}_$.:-]*$/u,
        };
      },
    });
  }
  configure(useSettings.getState().editor.autoRenameTagLanguages);
  useSettings.subscribe(({ editor }, previous) => {
    if (editor.autoRenameTagLanguages !== previous.editor.autoRenameTagLanguages) configure(editor.autoRenameTagLanguages);
  });
}
