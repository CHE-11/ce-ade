import type { CancellationToken, editor, IDisposable, IRange, languages, Position } from "monaco-editor";
import type {
  LspCodeAction,
  LspCommand,
  LspCompletionItem,
  LspCompletionList,
  LspDiagnostic,
  LspDocumentHighlight,
  LspDocumentSymbol,
  LspHover,
  LspInlayHint,
  LspLocation,
  LspLocationLink,
  LspRange,
  LspSemanticTokens,
  LspSignatureHelp,
  LspSymbolInformation,
  LspTextEdit,
  LspWorkspaceEdit,
} from "../../../../types/lsp";
import { monaco } from "../monaco/setup";
import { scriptDefinition } from "../monaco/script-definition";
import { isMissingImportMarker, provideFallbackImportActions } from "../monaco/import-actions";
import { LspRequestError, type LspClient } from "./client";
import {
  locationUris,
  toCompletionKind,
  toDocumentation,
  toDocumentSymbols,
  toHoverContents,
  toLocations,
  toLspPosition,
  toLspRange,
  toPosition,
  toRange,
  toTextEdit,
} from "./convert";
import { ensureModels, toWorkspaceEdit } from "./workspace-edit";

export const EXECUTE_COMMAND = "ce-ade.lsp.executeCommand";

export type ProviderContext = {
  /** The ready client that owns this model, if any. */
  clientFor: (model: editor.ITextModel) => LspClient | null;
  /** The server's own diagnostics for a model, for code action requests. */
  diagnosticsFor: (client: LspClient, model: editor.ITextModel) => LspDiagnostic[];
  log: (client: LspClient, line: string) => void;
};

type LspCompletion = languages.CompletionItem & { lspItem: LspCompletionItem; lspClient: LspClient };
type LspMonacoCodeAction = languages.CodeAction & { lspAction?: LspCodeAction; lspClient?: LspClient };

function enabled(value: unknown) {
  return value !== undefined && value !== null && value !== false;
}

function document(model: editor.ITextModel) {
  return { uri: model.uri.toString() };
}

function rangesTouch(a: LspRange, b: LspRange) {
  const before = (x: { line: number; character: number }, y: { line: number; character: number }) =>
    x.line < y.line || (x.line === y.line && x.character <= y.character);
  return before(a.start, b.end) && before(b.start, a.end);
}

function toCommand(client: LspClient, command: LspCommand | undefined): languages.Command | undefined {
  if (!command) return undefined;
  if (command.command === "editor.action.triggerParameterHints" || command.command === "editor.action.triggerSuggest") {
    return { id: command.command, title: command.title };
  }
  return { id: EXECUTE_COMMAND, title: command.title, arguments: [client.key, command] };
}

/** Registers every provider for one Monaco language. Each call looks up the model's client. */
export function registerLanguageProviders(languageId: string, sample: LspClient, context: ProviderContext): IDisposable {
  const { clientFor } = context;

  async function ask<T>(model: editor.ITextModel, capability: (client: LspClient) => unknown, run: (client: LspClient) => Promise<T>): Promise<T | null> {
    const client = clientFor(model);
    if (!client || !enabled(capability(client))) return null;
    try {
      return await run(client);
    } catch (error) {
      if (!(error instanceof LspRequestError) || !error.quiet) {
        context.log(client, error instanceof Error ? error.message : String(error));
      }
      return null;
    }
  }

  const disposables: IDisposable[] = [];
  const caps = sample.capabilities;

  disposables.push(
    monaco.languages.registerCompletionItemProvider(languageId, {
      triggerCharacters: caps.completionProvider?.triggerCharacters ?? [],
      provideCompletionItems: async (model, position, completionContext, token) => {
        const word = model.getWordUntilPosition(position);
        const fallback = {
          insert: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column),
          replace: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
        };
        let owner: LspClient | null = null;
        const result = await ask(
          model,
          (client) => client.capabilities.completionProvider,
          (client) => {
            owner = client;
            return client.request<LspCompletionList | LspCompletionItem[] | null>(
              "textDocument/completion",
              {
                textDocument: document(model),
                position: toLspPosition(position),
                context: { triggerKind: completionContext.triggerKind + 1, triggerCharacter: completionContext.triggerCharacter },
              },
              token,
            );
          },
        );
        const client = owner as LspClient | null;
        if (!result || !client) return undefined;
        const list = Array.isArray(result) ? { isIncomplete: false, items: result } : result;
        const defaults = list.itemDefaults;
        const suggestions = list.items.map((item): LspCompletion => {
          let insertText = item.textEditText ?? item.insertText ?? item.label;
          let range: IRange | languages.CompletionItemRanges = fallback;
          if (item.textEdit) {
            insertText = item.textEdit.newText;
            range = "range" in item.textEdit ? toRange(item.textEdit.range) : { insert: toRange(item.textEdit.insert), replace: toRange(item.textEdit.replace) };
          } else if (defaults?.editRange) {
            const edit = defaults.editRange;
            range = "start" in edit ? toRange(edit) : { insert: toRange(edit.insert), replace: toRange(edit.replace) };
          }
          const format = item.insertTextFormat ?? defaults?.insertTextFormat;
          const lspItem = item.data === undefined && defaults?.data !== undefined ? { ...item, data: defaults.data } : item;
          return {
            label: item.labelDetails ? { label: item.label, detail: item.labelDetails.detail, description: item.labelDetails.description } : item.label,
            kind: toCompletionKind(item.kind),
            tags: item.deprecated || item.tags?.includes(1) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
            detail: item.detail,
            documentation: toDocumentation(item.documentation),
            sortText: item.sortText,
            filterText: item.filterText,
            preselect: item.preselect,
            insertText,
            insertTextRules: format === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range,
            commitCharacters: item.commitCharacters ?? defaults?.commitCharacters,
            additionalTextEdits: item.additionalTextEdits?.map(toTextEdit),
            command: toCommand(client, item.command),
            lspItem,
            lspClient: client,
          };
        });
        return { suggestions, incomplete: list.isIncomplete };
      },
      resolveCompletionItem: async (item, token) => {
        const completion = item as LspCompletion;
        const client = completion.lspClient;
        if (!client?.ready || !client.capabilities.completionProvider?.resolveProvider) return item;
        try {
          const resolved = await client.request<LspCompletionItem>("completionItem/resolve", completion.lspItem, token);
          if (!resolved) return item;
          if (resolved.detail) completion.detail = resolved.detail;
          if (resolved.documentation) completion.documentation = toDocumentation(resolved.documentation);
          if (resolved.additionalTextEdits) completion.additionalTextEdits = resolved.additionalTextEdits.map(toTextEdit);
        } catch {
          // The unresolved item is still usable.
        }
        return item;
      },
    }),
  );

  disposables.push(
    monaco.languages.registerHoverProvider(languageId, {
      provideHover: async (model, position, token) => {
        const hover = await ask(
          model,
          (client) => client.capabilities.hoverProvider,
          (client) => client.request<LspHover | null>("textDocument/hover", { textDocument: document(model), position: toLspPosition(position) }, token),
        );
        if (!hover) return null;
        const contents = toHoverContents(hover);
        if (!contents.length) return null;
        return { contents, range: hover.range ? toRange(hover.range) : undefined };
      },
    }),
  );

  if (caps.signatureHelpProvider) {
    disposables.push(
      monaco.languages.registerSignatureHelpProvider(languageId, {
        signatureHelpTriggerCharacters: caps.signatureHelpProvider.triggerCharacters ?? ["(", ","],
        signatureHelpRetriggerCharacters: caps.signatureHelpProvider.retriggerCharacters ?? [],
        provideSignatureHelp: async (model, position, token, helpContext) => {
          const help = await ask(
            model,
            (client) => client.capabilities.signatureHelpProvider,
            (client) =>
              client.request<LspSignatureHelp | null>(
                "textDocument/signatureHelp",
                {
                  textDocument: document(model),
                  position: toLspPosition(position),
                  context: { triggerKind: helpContext.triggerKind, triggerCharacter: helpContext.triggerCharacter, isRetrigger: helpContext.isRetrigger },
                },
                token,
              ),
          );
          if (!help || !help.signatures?.length) return null;
          return {
            value: {
              signatures: help.signatures.map((signature) => ({
                label: signature.label,
                documentation: toDocumentation(signature.documentation),
                parameters: (signature.parameters ?? []).map((parameter) => ({
                  label: parameter.label,
                  documentation: toDocumentation(parameter.documentation),
                })),
                activeParameter: signature.activeParameter,
              })),
              activeSignature: help.activeSignature ?? 0,
              activeParameter: help.activeParameter ?? 0,
            },
            dispose() {},
          };
        },
      }),
    );
  }

  const locations = (method: string, capability: (client: LspClient) => unknown) => async (model: editor.ITextModel, position: Position, token: CancellationToken) => {
    let project = "";
    const result = await ask(model, capability, (client) => {
      project = client.project;
      return client.request<LspLocation | LspLocation[] | LspLocationLink[] | null>(method, { textDocument: document(model), position: toLspPosition(position) }, token);
    });
    if (!result) return null;
    await ensureModels(project, locationUris(result));
    return toLocations(result);
  };

  const definition = locations("textDocument/definition", (client) => client.capabilities.definitionProvider);
  disposables.push(
    monaco.languages.registerDefinitionProvider(languageId, {
      async provideDefinition(model, position, token) {
        const client = clientFor(model);
        if (!client?.capabilities.definitionProvider) return null;
        const targets = await definition(model, position, token);
        if (targets?.length || token.isCancellationRequested || model.isDisposed()) return targets;
        if (languageId !== "typescript" && languageId !== "javascript") return null;
        return scriptDefinition(client.project, model, position, token);
      },
    }),
    monaco.languages.registerTypeDefinitionProvider(languageId, {
      provideTypeDefinition: locations("textDocument/typeDefinition", (client) => client.capabilities.typeDefinitionProvider),
    }),
    monaco.languages.registerImplementationProvider(languageId, {
      provideImplementation: locations("textDocument/implementation", (client) => client.capabilities.implementationProvider),
    }),
    monaco.languages.registerReferenceProvider(languageId, {
      provideReferences: async (model, position, referenceContext, token) => {
        let project = "";
        const result = await ask(
          model,
          (client) => client.capabilities.referencesProvider,
          (client) => {
            project = client.project;
            return client.request<LspLocation[] | null>(
              "textDocument/references",
              { textDocument: document(model), position: toLspPosition(position), context: { includeDeclaration: referenceContext.includeDeclaration } },
              token,
            );
          },
        );
        if (!result) return null;
        await ensureModels(project, locationUris(result));
        return toLocations(result);
      },
    }),
    monaco.languages.registerDocumentHighlightProvider(languageId, {
      provideDocumentHighlights: async (model, position, token) => {
        const result = await ask(
          model,
          (client) => client.capabilities.documentHighlightProvider,
          (client) => client.request<LspDocumentHighlight[] | null>("textDocument/documentHighlight", { textDocument: document(model), position: toLspPosition(position) }, token),
        );
        return result?.map((item) => ({ range: toRange(item.range), kind: Math.max(0, (item.kind ?? 1) - 1) as languages.DocumentHighlightKind })) ?? null;
      },
    }),
    monaco.languages.registerDocumentSymbolProvider(languageId, {
      displayName: sample.server.label,
      provideDocumentSymbols: async (model, token) => {
        const result = await ask(
          model,
          (client) => client.capabilities.documentSymbolProvider,
          (client) => client.request<(LspDocumentSymbol | LspSymbolInformation)[] | null>("textDocument/documentSymbol", { textDocument: document(model) }, token),
        );
        return result ? toDocumentSymbols(result) : null;
      },
    }),
  );

  disposables.push(
    monaco.languages.registerRenameProvider(languageId, {
      provideRenameEdits: async (model, position, newName, token) => {
        const client = clientFor(model);
        if (!client || !enabled(client.capabilities.renameProvider)) return null;
        try {
          const edit = await client.request<LspWorkspaceEdit | null>(
            "textDocument/rename",
            { textDocument: document(model), position: toLspPosition(position), newName },
            token,
          );
          return toWorkspaceEdit(client.project, edit);
        } catch (error) {
          return { edits: [], rejectReason: error instanceof Error ? error.message : String(error) };
        }
      },
      resolveRenameLocation: async (model, position, token) => {
        const client = clientFor(model);
        const word = model.getWordAtPosition(position);
        const wordRange = word ? new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn) : null;
        const provider = client?.capabilities.renameProvider;
        if (!client || typeof provider !== "object" || !provider.prepareProvider) {
          return wordRange && word ? { range: wordRange, text: word.word } : { range: new monaco.Range(1, 1, 1, 1), text: "", rejectReason: "Nothing to rename here." };
        }
        try {
          const result = await client.request<LspRange | { range: LspRange; placeholder: string } | { defaultBehavior: boolean } | null>(
            "textDocument/prepareRename",
            { textDocument: document(model), position: toLspPosition(position) },
            token,
          );
          if (!result) return { range: wordRange ?? new monaco.Range(1, 1, 1, 1), text: word?.word ?? "", rejectReason: "This symbol cannot be renamed." };
          if ("defaultBehavior" in result) return wordRange && word ? { range: wordRange, text: word.word } : null;
          if ("placeholder" in result) return { range: toRange(result.range), text: result.placeholder };
          const range = toRange(result);
          return { range, text: model.getValueInRange(range) };
        } catch (error) {
          return { range: wordRange ?? new monaco.Range(1, 1, 1, 1), text: word?.word ?? "", rejectReason: error instanceof Error ? error.message : String(error) };
        }
      },
    }),
    monaco.languages.registerDocumentFormattingEditProvider(languageId, {
      displayName: sample.server.label,
      provideDocumentFormattingEdits: async (model, options, token) => {
        const result = await ask(
          model,
          (client) => client.capabilities.documentFormattingProvider,
          (client) =>
            client.request<LspTextEdit[] | null>(
              "textDocument/formatting",
              { textDocument: document(model), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } },
              token,
            ),
        );
        return result?.map(toTextEdit) ?? null;
      },
    }),
    monaco.languages.registerDocumentRangeFormattingEditProvider(languageId, {
      displayName: sample.server.label,
      provideDocumentRangeFormattingEdits: async (model, range, options, token) => {
        const result = await ask(
          model,
          (client) => client.capabilities.documentRangeFormattingProvider,
          (client) =>
            client.request<LspTextEdit[] | null>(
              "textDocument/rangeFormatting",
              { textDocument: document(model), range: toLspRange(range), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } },
              token,
            ),
        );
        return result?.map(toTextEdit) ?? null;
      },
    }),
  );

  disposables.push(
    monaco.languages.registerCodeActionProvider(
      languageId,
      {
        provideCodeActions: async (model, range, actionContext, token) => {
          let owner: LspClient | null = null;
          const wanted = toLspRange(range);
          const result = await ask(
            model,
            (client) => client.capabilities.codeActionProvider,
            (client) => {
              owner = client;
              const all = context.diagnosticsFor(client, model);
              const diagnostics = actionContext.only?.startsWith("source.addMissingImports")
                ? all : all.filter((item) => rangesTouch(item.range, wanted));
              return client.request<(LspCodeAction | LspCommand)[] | null>(
                "textDocument/codeAction",
                {
                  textDocument: document(model),
                  range: wanted,
                  context: { diagnostics, only: actionContext.only ? [actionContext.only] : undefined, triggerKind: actionContext.trigger },
                },
                token,
              );
            },
          );
          const client = owner as LspClient | null;
          if (!result || !client) return { actions: [], dispose() {} };
          const actions: LspMonacoCodeAction[] = [];
          for (const item of result) {
            if (typeof item.command === "string") {
              const command = item as LspCommand;
              actions.push({
                title: command.title,
                kind: actionContext.only ?? "quickfix",
                diagnostics: actionContext.markers.length ? actionContext.markers : undefined,
                command: toCommand(client, command),
              });
              continue;
            }
            const action = item as LspCodeAction;
            const kind = action.kind ?? actionContext.only ?? (action.diagnostics?.length ? "quickfix" : undefined);
            const matchedDiagnostics = actionContext.markers.filter((marker) =>
              action.diagnostics?.some((diagnostic) => diagnostic.message === marker.message && rangesTouch(diagnostic.range, toLspRange(marker))),
            );
            actions.push({
              title: action.title,
              kind,
              isPreferred: action.isPreferred,
              disabled: action.disabled?.reason,
              diagnostics: matchedDiagnostics.length ? matchedDiagnostics : kind?.startsWith("quickfix") && actionContext.markers.length ? actionContext.markers : undefined,
              edit: action.edit ? await toWorkspaceEdit(client.project, action.edit) : undefined,
              command: toCommand(client, action.command),
              lspAction: action,
              lspClient: client,
            });
          }
          if (!actionContext.only || actionContext.only === "quickfix" || actionContext.only.startsWith("quickfix.")) {
            const hasMissingMarker = actionContext.markers.some((marker) => isMissingImportMarker(model, marker));
            if (hasMissingMarker) {
              const lspHasImport = actions.some((action) => /\b(add|import|update)\b.*\b(import|from|use|using|include)\b/i.test(action.title));
              const lspHasAllImports = actions.some((action) => /all missing imports/i.test(action.title));
              const fallback = await provideFallbackImportActions(model, range, actionContext, token, client.project, {
                skipSingleIfLspHasImport: lspHasImport,
                skipBatch: lspHasAllImports,
              });
              actions.push(...fallback);
            }
          }
          return { actions, dispose() {} };
        },
        resolveCodeAction: async (codeAction, token) => {
          const action = codeAction as LspMonacoCodeAction;
          const client = action.lspClient;
          const provider = client?.capabilities.codeActionProvider;
          if (!client?.ready || !action.lspAction || action.edit || typeof provider !== "object" || !provider.resolveProvider) return codeAction;
          try {
            const resolved = await client.request<LspCodeAction>("codeAction/resolve", action.lspAction, token);
            if (resolved?.edit) action.edit = await toWorkspaceEdit(client.project, resolved.edit);
            if (resolved?.command && !action.command) action.command = toCommand(client, resolved.command);
          } catch {
            // The action runs without the resolved edit.
          }
          return codeAction;
        },
      },
      {
        providedCodeActionKinds:
          typeof caps.codeActionProvider === "object" && caps.codeActionProvider.codeActionKinds?.length
            ? caps.codeActionProvider.codeActionKinds
            : undefined,
      },
    ),
  );

  disposables.push(
    monaco.languages.registerInlayHintsProvider(languageId, {
      provideInlayHints: async (model, range, token) => {
        const result = await ask(
          model,
          (client) => client.capabilities.inlayHintProvider,
          (client) => client.request<LspInlayHint[] | null>("textDocument/inlayHint", { textDocument: document(model), range: toLspRange(range) }, token),
        );
        if (!result) return null;
        return {
          hints: result.map((hint) => ({
            label: typeof hint.label === "string" ? hint.label : hint.label.map((part) => ({ label: part.value, tooltip: toDocumentation(part.tooltip) })),
            position: toPosition(hint.position),
            kind: hint.kind as languages.InlayHintKind | undefined,
            tooltip: toDocumentation(hint.tooltip),
            paddingLeft: hint.paddingLeft,
            paddingRight: hint.paddingRight,
          })),
          dispose() {},
        };
      },
    }),
  );

  const legend = caps.semanticTokensProvider?.legend;
  if (legend && enabled(caps.semanticTokensProvider?.full)) {
    disposables.push(
      monaco.languages.registerDocumentSemanticTokensProvider(languageId, {
        getLegend: () => legend,
        provideDocumentSemanticTokens: async (model, _lastResultId, token) => {
          const result = await ask(
            model,
            (client) => client.capabilities.semanticTokensProvider?.full,
            (client) => client.request<LspSemanticTokens | null>("textDocument/semanticTokens/full", { textDocument: document(model) }, token),
          );
          if (!result) return null;
          return { data: new Uint32Array(result.data), resultId: result.resultId };
        },
        releaseDocumentSemanticTokens() {},
      }),
    );
  }

  return {
    dispose() {
      for (const disposable of disposables) disposable.dispose();
    },
  };
}
