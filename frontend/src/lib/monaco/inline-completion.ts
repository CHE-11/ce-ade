import type { editor, languages } from "monaco-editor";
import { listen } from "@tauri-apps/api/event";
import { suggestionIgnored } from "../git-client";
import type { EditorSettings } from "../../../../types/git";
import { completeCode, completionInstructions, focusedInstructions } from "../ai-chat-gateway";
import { completionFailure, finishCompletion, logCompletion } from "../completion-log";
import { completionContext, completionEdit, completionQueue, completionSkipReason, focusedContext, strayWordsDeletion } from "../inline-completion";
import { fileName, projectKey } from "../paths";
import { monaco } from "./setup";

type Provide = languages.InlineCompletionsProvider["provideInlineCompletions"];
const editors = new Map<editor.IStandaloneCodeEditor, Provide>();
let registration: { dispose(): void } | undefined;
let requestId = 0;
const predictions = new WeakMap<languages.InlineCompletion, { root: string; label: string }>();

// Monaco providers are global. Only the focused CodeEditor may supply context.
export function attachCompletions(instance: editor.IStandaloneCodeEditor, project: string, settings: EditorSettings) {
  const root = projectKey(project);
  if (!settings.completionModel || !settings.completionProjects.includes(root)) return;
  const queue = completionQueue(async () => {
    const model = instance.getModel();
    if (!model) return false;
    const file = projectKey(model.uri.fsPath);
    if (!file.startsWith(root + "/")) return false;
    try {
      const alwaysIgnore = settings.completionAlwaysIgnore;
      const ignored = await suggestionIgnored({ project, relativePath: file.slice(root.length + 1), alwaysIgnore });
      if (ignored) logCompletion(root, alwaysIgnore ? "Skipped by inline completion ignore rules" : "Skipped by .ce-ade/.suggestion_ignore", "skip");
      return !ignored;
    } catch (error) {
      const reason = typeof error === "string" && (error.includes(".ce-ade/.suggestion_ignore") || error.includes("Always ignore"))
        ? error : "Could not check inline completion ignore rules";
      logCompletion(root, reason, "error");
      return false;
    }
  });
  let dismissed = -1;
  let revision = 0;
  function cancel() {
    revision++;
    queue.cancel();
  }
  function hide() {
    cancel();
    if (instance.getModel()) instance.trigger("ce-ade", "editor.action.inlineSuggest.hide", {});
  }

  editors.set(instance, async (model, position, context, token) => {
    const manual = context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Explicit;
    const version = model.getVersionId();
    const valid = () => !token.isCancellationRequested && !model.isDisposed() &&
      instance.hasTextFocus() && instance.getModel() === model && model.getVersionId() === version &&
      instance.getPosition()?.equals(position) && instance.getSelections()?.length === 1 &&
      instance.getSelection()?.isEmpty() && !instance.inComposition &&
      !instance.getOption(monaco.editor.EditorOption.readOnly);
    if (!valid() || (!manual && dismissed === version)) return;
    if (context.selectedSuggestionInfo) {
      logCompletion(root, "Skipped while IntelliSense has a selected suggestion", "skip");
      return;
    }
    const length = model.getValueLength();
    const read = (start: number, end: number) => model.getValueInRange(
      monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)));
    const skipReason = completionSkipReason(root, projectKey(model.uri.fsPath), settings.completionProjects);
    if (skipReason) {
      logCompletion(root, skipReason, "skip");
      return;
    }
    const offset = model.getOffsetAt(position);
    const code = completionContext(read, offset, length, manual);
    if (!manual && !code.before.trim() && !code.after.trim()) {
      logCompletion(root, "Skipped empty file context", "skip");
      return;
    }
    dismissed = -1;
    const current = ++revision;
    const listener = token.onCancellationRequested(() => {
      if (current === revision) cancel();
    });
    try {
      const delay = manual ? 0 : settings.completionDelay;
      let label = "Cached suggestion";
      let row: number | undefined;
      const key = `${version}/${offset}/${manual}`;
      const suggestion = await queue.request(key, code, delay, async signal => {
        if (!valid()) return "";
        const { insertSpaces, tabSize } = model.getOptions();
        const language = model.getLanguageId();
        const heading = /^(markdown|mdx)$/.test(language) && /(?:^|\n) {0,3}#{1,6} [^\n]*$/.test(code.before);
        const request = async (retry: boolean) => {
          const focused = retry || (heading && !manual);
          const instructions = focused ? focusedInstructions : completionInstructions;
          const requestContext = focused ? focusedContext(code) : code;
          if (retry) requestContext.before = requestContext.before.slice(-300);
          const multiline = !focused && settings.completionMultiline;
          const prompt = JSON.stringify({
            filename: fileName(model.uri.fsPath), language, manual, cursorLine: position.lineNumber,
            indent: insertSpaces ? " ".repeat(tabSize) : "\t", multiline, maxOutputTokens: settings.completionTokens,
            ...requestContext,
          });
          label = `#${++requestId}`;
          const started = performance.now();
          const elapsed = () => Math.round(performance.now() - started);
          const kind = retry ? "Focused retry" : manual ? "Manual request" : "Automatic request";
          const id = logCompletion(root, `${label} ${kind} · ${settings.completionModel} · ${language} line ${position.lineNumber}`, "info",
            { instructions, prompt, maxOutputTokens: settings.completionTokens });
          row = id;
          signal.addEventListener("abort", () => finishCompletion(id, `Cancelled after ${elapsed()} ms`, "skip"), { once: true });
          const { raw, details, truncated } = await completeCode(settings.completionModel, prompt, settings.completionTokens, signal, instructions);
          const timing = `Response in ${elapsed()} ms · ${details}`;
          if (signal.aborted || !valid()) {
            finishCompletion(id, `${timing} · Superseded`, "skip", raw);
            return;
          }
          const edit = completionEdit(raw, code, multiline, model.getEOL());
          const result = focused && typeof edit !== "string" ? "" : edit;
          return { id, raw, timing, truncated, result };
        };
        let response = await request(false);
        if (!response) return "";
        if (!response.result && response.truncated && response.raw.trim()) {
          finishCompletion(response.id, `${response.timing} · Output limit reached, retrying current line`, "skip", response.raw);
          response = await request(true);
          if (!response) return "";
        }
        const { id, raw } = response;
        let { result, timing } = response;
        if (manual && !raw.trim() && ["typescript", "javascript"].includes(model.getLanguageId())) {
          const codes = monaco.editor.getModelMarkers({ resource: model.uri })
            .filter(marker => marker.startLineNumber === position.lineNumber && marker.severity === monaco.MarkerSeverity.Error)
            .map(marker => String(typeof marker.code === "object" ? marker.code.value : marker.code));
          const local = strayWordsDeletion(model.getLineContent(position.lineNumber), position.column, codes);
          if (local) {
            result = local;
            timing += " · Empty model response · Local suggestion (TS1434)";
          }
        }
        if (typeof result === "string") {
          const summary = result ? `Insert ${result.length} characters` : response.truncated ? "Output limit reached" : raw.trim() ? "No usable edit" : "Empty model response";
          finishCompletion(id, `${timing} · ${summary}`, result ? "info" : "skip", raw, result);
        } else {
          const { removed } = result;
          const target = model.getPositionAt(offset + result.startDelta);
          const summary = `Line ${target.lineNumber} · ${result.insert ? "Replace" : "Delete"}`;
          finishCompletion(id, `${timing} · ${summary} ${removed.length} characters`, "info", raw, result.insert, removed);
        }
        return result;
      }, (event, seconds, error) => {
        if (event === "failure" && row !== undefined) finishCompletion(row, `${completionFailure(error)} · Paused for ${seconds}s`, "error");
        if (event === "backoff") logCompletion(root, `Skipped during gateway cooldown · ${seconds}s remaining`, "skip");
        if (event === "cache") logCompletion(root, "Reused cached response", "skip");
      }, manual);
      if (!suggestion || current !== revision || !valid()) return;
      let item: languages.InlineCompletion;
      if (typeof suggestion === "string") {
        item = { insertText: suggestion, range: monaco.Range.fromPositions(position) };
      } else {
        const start = offset + suggestion.startDelta;
        const end = start + suggestion.removed.length;
        const range = monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end));
        if (model.getValueInRange(range) !== suggestion.removed) return;
        item = { isInlineEdit: true, insertText: suggestion.insert, range };
      }
      predictions.set(item, { root, label });
      return { items: [item] };
    } finally {
      listener.dispose();
    }
  });
  registration ??= monaco.languages.registerInlineCompletionsProvider({ scheme: "file" }, {
    debounceDelayMs: 0,
    provideInlineCompletions(model, position, context, token) {
      for (const [editor, provide] of editors) {
        if (editor.hasTextFocus() && editor.getModel() === model) return provide(model, position, context, token);
      }
      return undefined;
    },
    handleItemDidShow(_, item) {
      const entry = predictions.get(item);
      if (entry) logCompletion(entry.root, `${entry.label} Shown in editor`, "success");
    },
    handlePartialAccept(_, item) {
      const entry = predictions.get(item);
      if (entry) logCompletion(entry.root, `${entry.label} Partially accepted`, "success");
    },
    handleEndOfLifetime(_, item, reason, summary) {
      const entry = predictions.get(item);
      if (!entry) return;
      const kind = monaco.languages.InlineCompletionEndOfLifeReasonKind;
      const accepted = reason.kind === kind.Accepted;
      const outcome = accepted ? "Accepted" : reason.kind === kind.Rejected ? "Dismissed" : summary.shown ? "Superseded" : "Not displayed";
      logCompletion(entry.root, `${entry.label} ${outcome}`, accepted ? "success" : "skip");
      predictions.delete(item);
    },
    disposeInlineCompletions() {},
  });

  let disposed = false;
  const stopWatching = listen<string>("suggestion-ignore-changed", ({ payload }) => {
    if (!disposed && projectKey(payload) === root) hide();
  }).catch(() => undefined);
  const listeners = [
    instance.onDidDispose(() => { disposed = true; cancel(); }),
    instance.onDidChangeCursorSelection(cancel),
    instance.onDidChangeModelContent(cancel),
    instance.onDidChangeModel(cancel),
    instance.onDidCompositionStart(hide),
    instance.onDidBlurEditorText(hide),
    // Monaco otherwise indents instead of accepting predictions starting with a full tab stop.
    instance.addAction({
      id: "ce-ade.acceptCompletion",
      label: "Accept inline AI completion",
      precondition: "editorTextFocus && inlineSuggestionVisible && !editorReadonly && !editorTabMovesFocus && !inSnippetMode && !suggestWidgetVisible && !editorHasSelection",
      keybindings: [monaco.KeyCode.Tab],
      run: editor => editor.trigger("ce-ade", "editor.action.inlineSuggest.commit", {}),
    }),
    instance.onKeyDown(event => {
      if (event.keyCode === monaco.KeyCode.Escape) {
        dismissed = instance.getModel()?.getVersionId() ?? -1;
        cancel();
      }
    }),
    instance.addAction({
      id: "ce-ade.requestCompletion",
      label: "Request inline AI completion",
      precondition: "editorTextFocus && !editorReadonly && !inSnippetMode && !suggestWidgetVisible",
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Backslash],
      run: editor => editor.trigger("ce-ade", "editor.action.inlineSuggest.trigger", {}),
    }),
  ];
  return () => {
    for (const listener of listeners) listener.dispose();
    editors.delete(instance);
    if (!disposed) hide();
    disposed = true;
    void stopWatching.then(stop => stop?.());
    if (!editors.size) {
      registration?.dispose();
      registration = undefined;
    }
  };
}
