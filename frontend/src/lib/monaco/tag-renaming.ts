import * as monaco from "monaco-editor";
import { useSettings } from "../stores/settings";
import { closingTag, findTagPair, pairedEdits, tagLanguage, tagRenameEnabled } from "./tag-pairs";

export function installAutoCloseTag(instance: monaco.editor.IStandaloneCodeEditor) {
  let disposed = false;
  const listener = instance.onDidChangeModelContent(event => {
    if (event.isFlush || event.isUndoing || event.isRedoing || event.changes.length !== 1 ||
        event.changes[0].text !== ">" || !instance.hasTextFocus() || !useSettings.getState().editor.autoCloseTag) return;
    const model = instance.getModel();
    if (!model) return;
    const offset = event.changes[0].rangeOffset + 1;
    // Monaco settles the caret after the content event. Keep it before the new closing tag.
    queueMicrotask(() => {
      if (disposed || instance.getModel() !== model || model.getVersionId() !== event.versionId ||
          !instance.hasTextFocus() || !useSettings.getState().editor.autoCloseTag) return;
      const selections = instance.getSelections();
      if (selections?.length !== 1 || !selections[0].isEmpty() ||
          model.getOffsetAt(selections[0].getPosition()) !== offset) return;
      const language = tagLanguage(model.getLanguageId(), model.uri.path);
      const text = closingTag(model.getValue(), offset, language);
      if (text) instance.executeEdits("autoCloseTag", [{ range: selections[0], text }], selections);
    });
  });
  return { dispose() { disposed = true; listener.dispose(); } };
}

function enabledLanguage(model: monaco.editor.ITextModel) {
  const { editor } = useSettings.getState();
  if (!tagRenameEnabled(editor)) return;
  const id = model.getLanguageId();
  const language = tagLanguage(id, model.uri.path);
  const ids = editor.autoRenameTagLanguages.toLowerCase().split(/[,\s]+/);
  if (ids.includes("*") || ids.includes(id) || ids.includes(language)) return language;
}

function inTag(model: monaco.editor.ITextModel, position: monaco.Position) {
  const prefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
  return /<\/?[\p{L}\p{N}_$.:-]*$/u.test(prefix);
}

/** Let Monaco manage the mirror ranges, selection movement, Escape and undo grouping. */
export function registerTagRenaming() {
  let registration: monaco.IDisposable | undefined;
  function configure() {
    registration?.dispose();
    if (!tagRenameEnabled(useSettings.getState().editor)) return;
    registration = monaco.languages.registerLinkedEditingRangeProvider("*", {
      provideLinkedEditingRanges(model, position) {
        if (!inTag(model, position)) return;
        const language = enabledLanguage(model);
        if (!language) return;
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
  configure();
  useSettings.subscribe(({ editor }, previous) => {
    if (editor.autoRenameTag !== previous.editor.autoRenameTag ||
        editor.autoRenameTagLanguages !== previous.editor.autoRenameTagLanguages) configure();
  });
}

// Monaco only links one selection. Keep a pre-edit snapshot for simultaneous tag edits.
export function installMultiTagRename(instance: monaco.editor.IStandaloneCodeEditor) {
  let before: { model: monaco.editor.ITextModel; text: string; version: number } | undefined;
  let disposed = false;
  const remember = () => {
    before = undefined;
    const model = instance.getModel();
    const selections = instance.getSelections();
    if (!model || !selections || selections.length < 2 || !enabledLanguage(model)) return;
    if (selections.some(s => inTag(model, s.getStartPosition()))) {
      before = { model, text: model.getValue(), version: model.getVersionId() };
    }
  };
  const cursor = instance.onDidChangeCursorSelection(remember);
  const swap = instance.onDidChangeModel(remember);
  const listener = instance.onDidChangeModelContent(event => {
    const snapshot = before;
    before = undefined;
    if (!snapshot || event.isFlush || event.isUndoing || event.isRedoing || !instance.hasTextFocus()) return;
    const { model, text, version } = snapshot;
    if (instance.getModel() !== model || event.versionId !== version + 1) return;
    const language = enabledLanguage(model);
    if (!language) return;
    const edits = pairedEdits(text, event.changes, language);
    if (!edits.length) return;
    queueMicrotask(() => {
      if (disposed || instance.getModel() !== model || model.getVersionId() !== event.versionId ||
          !instance.hasTextFocus() || enabledLanguage(model) !== language) return;
      before = undefined;
      instance.executeEdits("autoRenameTag", edits.map(({ start, end, text }) => ({
        range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)), text,
      })));
      remember();
    });
  });
  return { dispose() {
    disposed = true;
    cursor.dispose();
    swap.dispose();
    listener.dispose();
  } };
}
