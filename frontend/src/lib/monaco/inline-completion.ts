import type { editor, languages } from "monaco-editor";
import { listen } from "@tauri-apps/api/event";
import { suggestionIgnored } from "../git-client";
import type { EditorSettings } from "../../../../types/git";
import { completeCode, cursorInstructions, completionInstructions, focusedInstructions } from "../ai-chat-gateway";
import { completionFailure, finishCompletion, logCompletion, updateCompletion } from "../completion-log";
import { completionDelay, completionHints, cursorEdit, completionContext, completionEdit, completionQueue, completionSkipReason, focusedContext, strayWordsDeletion } from "../inline-completion";
import { fileName, projectKey } from "../paths";
import { monaco } from "./setup";

type Provide = languages.InlineCompletionsProvider["provideInlineCompletions"];
const editors = new Map<editor.IStandaloneCodeEditor, Provide>();
let registration: { dispose(): void } | undefined;
let requestId = 0;
const predictions = new WeakMap<languages.InlineCompletion, { id: number; start: number }>();

// Monaco providers are global. Only the focused CodeEditor may supply context.
export function attachCompletions(instance: editor.IStandaloneCodeEditor, project: string, settings: EditorSettings) {
  const root = projectKey(project);
  if (!settings.completionModel || !settings.completionProjects.includes(root)) return;
  let lastEdit = -Infinity;
  let rapid = false;
  let hints: { key: string; value: string } | undefined;
  let rulesMs = 0;
  let allowedAt = 0;
  const queue = completionQueue(async () => {
    const model = instance.getModel();
    if (!model) return false;
    const file = projectKey(model.uri.fsPath);
    if (!file.startsWith(root + "/")) return false;
    try {
      const alwaysIgnore = settings.completionAlwaysIgnore;
      const checking = performance.now();
      const ignored = await suggestionIgnored({ project, relativePath: file.slice(root.length + 1), alwaysIgnore });
      allowedAt = performance.now();
      rulesMs = Math.round(allowedAt - checking);
      if (ignored) logCompletion(root, alwaysIgnore ? "Skipped by inline completion ignore rules" : "Skipped by .ce-ade/ignore/suggestion.ignore", "skip");
      return !ignored;
    } catch (error) {
      const reason = typeof error === "string" && (error.includes(".ce-ade/ignore/suggestion.ignore") || error.includes("Always ignore"))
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
    const start = performance.now();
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
    const language = model.getLanguageId();
    const scope = JSON.stringify([model.uri.toString(), language, length - offset]);
    const code = completionContext(read, offset, length, manual);
    if (!manual && !code.before.trim() && !code.after.trim()) {
      logCompletion(root, "Skipped empty file context", "skip");
      return;
    }
    let contextMs = Math.round(performance.now() - start);
    dismissed = -1;
    const current = ++revision;
    const listener = token.onCancellationRequested(() => {
      if (current === revision) cancel();
    });
    try {
      const delay = manual ? 0 : completionDelay(settings.completionDelay, code.before, rapid);
      const initialContextMs = contextMs;
      const stats = () => ({ rulesMs, contextMs, delayMs: Math.max(0, Math.round(allowedAt - start) - rulesMs - initialContextMs) });
      let row: number | undefined;
      const key = `${scope}/${version}/${offset}/${manual}`;
      const suggestion = await queue.request(key, code, delay, async signal => {
        if (!valid()) return "";
        const { insertSpaces, tabSize } = model.getOptions();
        if (!manual && hints?.key !== key) {
          const began = performance.now();
          hints = { key, value: completionHints(read, offset, code) };
          contextMs += Math.round(performance.now() - began);
        }
        const heading = /^(markdown|mdx)$/.test(language) && /(?:^|\n) {0,3}#{1,6} [^\n]*$/.test(code.before);
        const request = async (retry: boolean) => {
          const focused = retry || (heading && !manual);
          const instructions = focused ? focusedInstructions : manual ? completionInstructions : cursorInstructions;
          const requestContext = focused ? focusedContext(code) : code;
          if (retry) requestContext.before = requestContext.before.slice(-300);
          const multiline = !focused && settings.completionMultiline;
          const maxOutputTokens = manual ? settings.completionTokens : Math.min(settings.completionTokens, multiline ? 128 : 64);
          const prompt = JSON.stringify({
            filename: fileName(model.uri.fsPath), language, manual, cursorLine: position.lineNumber,
            indent: insertSpaces ? " ".repeat(tabSize) : "\t", multiline, maxOutputTokens,
            ...requestContext, ...(!manual && !focused && hints?.value ? { hints: hints.value } : {}),
          });
          const label = `#${++requestId}`;
          const started = performance.now();
          const elapsed = () => Math.round(performance.now() - started);
          const kind = retry ? "Focused retry" : manual ? "Manual request" : "Automatic request";
          const id = logCompletion(root, `${label} ${kind} · ${settings.completionModel} · ${language} line ${position.lineNumber}`, "info",
            { instructions, prompt, maxOutputTokens }, { ...stats(), mode: manual ? "Manual" : "Automatic" });
          row = id;
          signal.addEventListener("abort", () => finishCompletion(id, `Cancelled after ${elapsed()} ms`, "skip"), { once: true });
          const { raw, details, truncated, setupMs, generationMs } = await completeCode(settings.completionModel, prompt, maxOutputTokens, signal, instructions);
          const timing = `Response in ${elapsed()} ms · ${details}`;
          if (signal.aborted || !valid()) {
            finishCompletion(id, `${timing} · Superseded`, "skip", raw);
            return;
          }
          const processing = performance.now();
          const cursor = manual ? undefined : cursorEdit(raw, code, multiline, model.getEOL());
          const edit = cursor ? cursor.text ?? "" : completionEdit(raw, code, multiline, model.getEOL());
          updateCompletion(id, { setupMs, generationMs, processingMs: Math.round(performance.now() - processing),
            totalMs: Math.round(performance.now() - start), state: cursor?.reason ?? (edit ? undefined : "No usable edit") });
          const result = focused && typeof edit !== "string" ? "" : edit;
          return { id, raw, timing, truncated, result };
        };
        let response = await request(false);
        if (!response) return "";
        if (manual && !response.result && response.truncated && response.raw.trim()) {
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
        if (event === "cache") row = logCompletion(root, "Cached continuation", "info", undefined,
          { ...stats(), mode: "Cached", totalMs: Math.round(performance.now() - start) });
      }, manual, offset, scope);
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
      if (row !== undefined) predictions.set(item, { id: row, start });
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
      if (entry) updateCompletion(entry.id, { state: "Shown", shownMs: Math.round(performance.now() - entry.start) });
    },
    handlePartialAccept(_, item) {
      const entry = predictions.get(item);
      if (entry) updateCompletion(entry.id, { partial: true });
    },
    handleEndOfLifetime(_, item, reason, summary) {
      const entry = predictions.get(item);
      if (!entry) return;
      const kind = monaco.languages.InlineCompletionEndOfLifeReasonKind;
      const accepted = reason.kind === kind.Accepted;
      const outcome = accepted ? "Accepted" : reason.kind === kind.Rejected ? "Dismissed" : summary.shown ? "Superseded" : "Not displayed";
      updateCompletion(entry.id, { state: outcome });
      predictions.delete(item);
    },
    disposeInlineCompletions() {},
  });

  let disposed = false;
  const stopWatching = listen<string>("suggestion-ignore-changed", ({ payload }) => {
    if (!disposed && projectKey(payload) === root) { queue.clear(); hints = undefined; hide(); }
  }).catch(() => undefined);
  const listeners = [
    instance.onDidDispose(() => detach(true)),
    instance.onDidChangeCursorSelection(event => {
      if (event.source === "mouse" || event.source === "keyboard" && event.oldModelVersionId === event.modelVersionId) {
        dismissed = event.modelVersionId;
      }
      cancel();
    }),
    instance.onDidChangeModelContent(event => {
      const now = performance.now();
      rapid = now - lastEdit < 90;
      lastEdit = now;
      if (event.isUndoing || event.isRedoing || event.changes.some(change => change.text.length > 32)) {
        dismissed = instance.getModel()?.getVersionId() ?? -1;
        queue.clear();
      }
      cancel();
    }),
    instance.onDidChangeModel(() => { dismissed = -1; queue.clear(); hints = undefined; cancel(); }),
    instance.onDidChangeModelLanguage(() => { queue.clear(); hints = undefined; hide(); }),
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
  function detach(editorDisposed: boolean) {
    if (disposed) return;
    disposed = true;
    for (const listener of listeners) listener.dispose();
    queue.clear();
    editors.delete(instance);
    if (!editorDisposed) hide();
    void stopWatching.then(stop => stop?.());
    if (!editors.size) {
      registration?.dispose();
      registration = undefined;
    }
  }
  return () => detach(false);
}
