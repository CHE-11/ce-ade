import * as monaco from "monaco-editor";
import { parser } from "@lezer/css";
import { getCSSLanguageService, type Range } from "vscode-css-languageservice";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  toCompletionKind, toDocumentation, toDocumentSymbols, toHoverContents, toLspPosition,
  toLspRange, toMarker, toRange, toTextEdit,
} from "../lsp/convert";

type Model = monaco.editor.ITextModel;
type Projection = { text: string; contains(start: number, end?: number): boolean };
const colors: Record<string, string> = {
  PropertyName: "property", VariableName: "variable", ClassName: "type", IdName: "type",
  TagName: "tag", PseudoClassName: "keyword", Callee: "function", Comment: "comment",
  NumberLiteral: "number", ColorLiteral: "number", ValueName: "constant", StringLiteral: "string",
  "{": "punctuation", "}": "punctuation", ":": "punctuation", ";": "punctuation",
};

function highlight(model: Model, projection: Projection) {
  const decorations: monaco.editor.IModelDeltaDecoration[] = [];
  parser.parse(projection.text).iterate({
    enter({ name, from, to }) {
      const color = colors[name];
      if (!color || !projection.contains(from, to)) return;
      decorations.push({
        range: monaco.Range.fromPositions(model.getPositionAt(from), model.getPositionAt(to)),
        options: { inlineClassName: "embedded-css-" + color },
      });
      return false;
    },
  });
  return decorations;
}

/** Register CSS within a host language without replacing its own language server. */
export function registerEmbeddedCss(
  owner: string, hosts: string[], project: (source: string, path: string) => Projection | undefined,
) {
  const service = getCSSLanguageService();
  function parse(model: Model) {
    const version = model.getVersionId();
    const projection = project(model.getValue(), model.uri.path);
    if (!projection) return;
    const doc = TextDocument.create(model.uri.toString(), "css", version, projection.text);
    const sheet = service.parseStylesheet(doc);
    const accepts = (range: Range) => projection.contains(doc.offsetAt(range.start), doc.offsetAt(range.end));
    const diagnostics = service.doValidation(doc, sheet).filter(d => accepts(d.range));
    return { doc, sheet, accepts, diagnostics, projection };
  }
  const cache = new WeakMap<Model, { version: number; data: ReturnType<typeof parse> }>();
  function get(model: Model, position?: monaco.IPosition) {
    const version = model.getVersionId();
    let entry = cache.get(model);
    if (entry?.version !== version) {
      entry = { version, data: parse(model) };
      cache.set(model, entry);
    }
    if (position && !entry.data?.projection.contains(model.getOffsetAt(position))) return;
    return entry.data;
  }

  const listeners = new Map<Model, () => void>();
  function attach(model: Model) {
    listeners.get(model)?.();
    if (!hosts.includes(model.getLanguageId())) return;
    let ids: string[] = [];
    let timer: number;
    function schedule() {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const data = get(model);
        ids = model.deltaDecorations(ids, data ? highlight(model, data.projection) : []);
        monaco.editor.setModelMarkers(model, owner, data?.diagnostics.map(toMarker) ?? []);
      }, 150);
    }
    const listener = model.onDidChangeContent(schedule);
    listeners.set(model, () => {
      clearTimeout(timer);
      listener.dispose();
      model.deltaDecorations(ids, []);
      monaco.editor.setModelMarkers(model, owner, []);
      listeners.delete(model);
      cache.delete(model);
    });
    schedule();
  }
  monaco.editor.onDidCreateModel(attach);
  monaco.editor.onDidChangeModelLanguage(({ model }) => attach(model));
  monaco.editor.onWillDisposeModel(model => listeners.get(model)?.());
  monaco.editor.getModels().forEach(attach);

  const api = monaco.languages;
  api.registerCompletionItemProvider(hosts, {
    triggerCharacters: [":", " ", "-", ".", "#", "@"],
    provideCompletionItems(model, position) {
      const css = get(model, position);
      if (!css) return;
      const word = model.getWordUntilPosition(position);
      const fallback = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
      const list = service.doComplete(css.doc, toLspPosition(position), css.sheet);
      return {
        incomplete: list.isIncomplete,
        suggestions: list.items.flatMap(item => {
          const edit = item.textEdit;
          const range = edit ? ("range" in edit ? edit.range : edit.replace) : toLspRange(fallback);
          if (!css.accepts(range)) return [];
          return [{
            label: item.label, kind: toCompletionKind(item.kind), detail: item.detail,
            documentation: toDocumentation(item.documentation), sortText: item.sortText,
            insertText: edit?.newText ?? item.insertText ?? item.label, range: toRange(range),
            insertTextRules: item.insertTextFormat === 2 ? api.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          }];
        }),
      };
    },
  });
  api.registerHoverProvider(hosts, {
    provideHover(model, position) {
      const css = get(model, position);
      const hover = css && service.doHover(css.doc, toLspPosition(position), css.sheet);
      if (hover) return { contents: toHoverContents(hover), range: hover.range && toRange(hover.range) };
    },
  });
  api.registerDefinitionProvider(hosts, {
    provideDefinition(model, position) {
      const css = get(model, position);
      if (!css) return;
      const target = service.findDefinition(css.doc, toLspPosition(position), css.sheet);
      if (target && css.accepts(target.range)) return { uri: model.uri, range: toRange(target.range) };
    },
  });
  api.registerReferenceProvider(hosts, {
    provideReferences(model, position) {
      const css = get(model, position);
      if (!css) return;
      return service.findReferences(css.doc, toLspPosition(position), css.sheet)
        .filter(ref => css.accepts(ref.range)).map(ref => ({ uri: model.uri, range: toRange(ref.range) }));
    },
  });
  api.registerDocumentHighlightProvider(hosts, {
    provideDocumentHighlights(model, position) {
      const css = get(model, position);
      if (!css) return;
      return service.findDocumentHighlights(css.doc, toLspPosition(position), css.sheet)
        .filter(h => css.accepts(h.range)).map(h => ({
          range: toRange(h.range),
          kind: h.kind === 3 ? api.DocumentHighlightKind.Write
            : h.kind === 2 ? api.DocumentHighlightKind.Read : api.DocumentHighlightKind.Text,
        }));
    },
  });
  api.registerDocumentSymbolProvider(hosts, {
    provideDocumentSymbols(model) {
      const css = get(model);
      if (css) return toDocumentSymbols(service.findDocumentSymbols2(css.doc, css.sheet)
        .filter(symbol => css.accepts(symbol.selectionRange)));
    },
  });
  api.registerColorProvider(hosts, {
    provideDocumentColors(model) {
      const css = get(model);
      if (!css) return [];
      return service.findDocumentColors(css.doc, css.sheet).filter(c => css.accepts(c.range))
        .map(c => ({ color: c.color, range: toRange(c.range) }));
    },
    provideColorPresentations(model, info) {
      const css = get(model);
      const range = toLspRange(info.range);
      if (!css?.accepts(range)) return [];
      return service.getColorPresentations(css.doc, css.sheet, info.color, range)
        .map(p => ({ label: p.label, textEdit: p.textEdit && toTextEdit(p.textEdit) }));
    },
  });
  api.registerCodeActionProvider(hosts, {
    provideCodeActions(model, range) {
      const css = get(model, range.getStartPosition());
      if (!css) return;
      const diagnostics = css.diagnostics.filter(d => monaco.Range.areIntersectingOrTouching(range, toRange(d.range)));
      if (!diagnostics.length) return;
      const fixes = service.doCodeActions2(css.doc, toLspRange(range), { diagnostics }, css.sheet);
      const actions = fixes.flatMap(fix => {
        const change = fix.edit?.documentChanges?.[0];
        if (!change || !("edits" in change)) return [];
        const edits = change.edits.flatMap(edit => "range" in edit && css.accepts(edit.range)
          ? [{ resource: model.uri, versionId: css.doc.version, textEdit: toTextEdit(edit) }] : []);
        return edits.length ? [{ title: fix.title, kind: fix.kind, edit: { edits } }] : [];
      });
      return { actions, dispose() {} };
    },
  }, { providedCodeActionKinds: ["quickfix"] });
}
