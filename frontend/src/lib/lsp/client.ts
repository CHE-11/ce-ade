import type { CancellationToken, editor, IDisposable } from "monaco-editor";
import type { LanguageServerConfig, LspSession } from "../../../../types/git";
import type {
  LspInitializeResult,
  LspMessage,
  LspPublishDiagnosticsParams,
  LspServerCapabilities,
  LspWorkspaceEdit,
} from "../../../../types/lsp";
import { lspSend, lspStop } from "../workbench-client";
import { lspLanguageId, toLspRange } from "./convert";
import { monaco } from "../monaco/setup";

const REQUEST_TIMEOUT_MS = 30_000;
const INITIALIZE_TIMEOUT_MS = 120_000;
const METHOD_NOT_FOUND = -32601;
/** `RequestCancelled` and `ContentModified` mean the answer is stale, not that something broke. */
const QUIET_ERRORS = new Set([-32800, -32801, -32802]);

export class LspRequestError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }

  get quiet() {
    return QUIET_ERRORS.has(this.code);
  }
}

export type ClientHooks = {
  diagnostics: (client: LspClient, params: LspPublishDiagnosticsParams) => void;
  log: (client: LspClient, line: string) => void;
  progress: (client: LspClient, text: string | null) => void;
  applyEdit: (client: LspClient, edit: LspWorkspaceEdit) => Promise<boolean>;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
};

type OpenDocument = {
  model: editor.ITextModel;
  listener: IDisposable;
  pending: { range: ReturnType<typeof toLspRange>; rangeLength: number; text: string }[] | null;
  timer: number;
};

const TOKEN_TYPES = [
  "namespace",
  "type",
  "class",
  "enum",
  "interface",
  "struct",
  "typeParameter",
  "parameter",
  "variable",
  "property",
  "enumMember",
  "event",
  "function",
  "method",
  "macro",
  "keyword",
  "modifier",
  "comment",
  "string",
  "number",
  "regexp",
  "operator",
  "decorator",
];

const TOKEN_MODIFIERS = [
  "declaration",
  "definition",
  "readonly",
  "static",
  "deprecated",
  "abstract",
  "async",
  "modification",
  "documentation",
  "defaultLibrary",
];

function clientCapabilities() {
  const documentationFormat = ["markdown", "plaintext"];
  return {
    general: { positionEncodings: ["utf-16"] },
    window: { workDoneProgress: true, showMessage: {} },
    workspace: {
      applyEdit: true,
      configuration: true,
      workspaceFolders: true,
      workspaceEdit: { documentChanges: true },
      didChangeWatchedFiles: { dynamicRegistration: true },
      didChangeConfiguration: { dynamicRegistration: false },
    },
    textDocument: {
      synchronization: { didSave: true, willSave: false, dynamicRegistration: false },
      completion: {
        contextSupport: true,
        completionItem: {
          snippetSupport: true,
          documentationFormat,
          deprecatedSupport: true,
          preselectSupport: true,
          insertReplaceSupport: true,
          labelDetailsSupport: true,
          tagSupport: { valueSet: [1] },
          resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] },
        },
        completionList: { itemDefaults: ["commitCharacters", "editRange", "insertTextFormat", "data"] },
      },
      hover: { contentFormat: documentationFormat },
      signatureHelp: {
        contextSupport: true,
        signatureInformation: {
          documentationFormat,
          parameterInformation: { labelOffsetSupport: true },
          activeParameterSupport: true,
        },
      },
      definition: { linkSupport: true },
      typeDefinition: { linkSupport: true },
      implementation: { linkSupport: true },
      references: {},
      documentHighlight: {},
      documentSymbol: { hierarchicalDocumentSymbolSupport: true, tagSupport: { valueSet: [1] } },
      formatting: {},
      rangeFormatting: {},
      rename: { prepareSupport: true },
      codeAction: {
        isPreferredSupport: true,
        disabledSupport: true,
        dataSupport: true,
        resolveSupport: { properties: ["edit"] },
        codeActionLiteralSupport: {
          codeActionKind: {
            valueSet: ["", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source", "source.organizeImports", "source.fixAll"],
          },
        },
      },
      publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] }, codeDescriptionSupport: true },
      inlayHint: {},
      semanticTokens: {
        requests: { full: true, range: false },
        tokenTypes: TOKEN_TYPES,
        tokenModifiers: TOKEN_MODIFIERS,
        formats: ["relative"],
        multilineTokenSupport: false,
        overlappingTokenSupport: false,
      },
    },
  };
}

function folderName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** One JSON-RPC connection to a running language server. */
export class LspClient {
  capabilities: LspServerCapabilities = {};
  serverName: string;
  ready = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private documents = new Map<string, OpenDocument>();
  private progress = new Map<string | number, string>();
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    readonly key: string,
    readonly project: string,
    readonly server: LanguageServerConfig,
    readonly session: LspSession,
    private readonly hooks: ClientHooks,
  ) {
    this.serverName = server.label;
  }

  get id() {
    return this.session.id;
  }

  private post(message: LspMessage) {
    if (this.closed) return;
    const text = JSON.stringify(message);
    // Each send is its own IPC call; chaining keeps didChange edits in order.
    this.queue = this.queue.then(() => lspSend(this.session.id, text)).catch((error) => {
      this.hooks.log(this, `send failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  notify(method: string, params?: unknown) {
    this.post({ jsonrpc: "2.0", method, params });
  }

  request<T>(method: string, params: unknown, token?: CancellationToken, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new LspRequestError("The language server is not running.", -32099));
    this.flushChanges();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        this.notify("$/cancelRequest", { id });
        reject(new LspRequestError(`${method} timed out`, -32800));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      token?.onCancellationRequested(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        window.clearTimeout(pending.timer);
        this.pending.delete(id);
        this.notify("$/cancelRequest", { id });
        reject(new LspRequestError(`${method} was cancelled`, -32800));
      });
      this.flushChanges();
      this.post({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** Handles one message from the server. */
  receive(raw: string) {
    let message: LspMessage;
    try {
      message = JSON.parse(raw) as LspMessage;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined && message.id !== null) {
      void this.answer(message);
      return;
    }
    if (message.method) {
      this.onNotification(message.method, message.params);
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.error) {
      pending.reject(new LspRequestError(message.error.message, message.error.code));
    } else {
      pending.resolve(message.result ?? null);
    }
  }

  private async answer(message: LspMessage) {
    const reply = (result: unknown) => this.post({ jsonrpc: "2.0", id: message.id, result });
    const params = (message.params ?? {}) as Record<string, unknown>;
    switch (message.method) {
      case "workspace/configuration": {
        const items = Array.isArray(params.items) ? params.items : [];
        reply(items.map(() => null));
        return;
      }
      case "workspace/workspaceFolders":
        reply([{ uri: monaco.Uri.file(this.project).toString(), name: folderName(this.project) }]);
        return;
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
        reply(null);
        return;
      case "workspace/applyEdit": {
        const applied = await this.hooks.applyEdit(this, params.edit as LspWorkspaceEdit).catch(() => false);
        reply({ applied });
        return;
      }
      case "window/showMessageRequest":
        this.hooks.log(this, String((params as { message?: string }).message ?? ""));
        reply(null);
        return;
      case "window/showDocument":
        reply({ success: false });
        return;
      default:
        this.post({ jsonrpc: "2.0", id: message.id, error: { code: METHOD_NOT_FOUND, message: `Unhandled method ${message.method}` } });
    }
  }

  private onNotification(method: string, params: unknown) {
    switch (method) {
      case "textDocument/publishDiagnostics":
        this.hooks.diagnostics(this, params as LspPublishDiagnosticsParams);
        return;
      case "window/logMessage":
      case "window/showMessage": {
        const text = (params as { message?: string })?.message;
        if (text) this.hooks.log(this, text);
        return;
      }
      case "$/progress": {
        const { token, value } = params as {
          token: string | number;
          value?: { kind?: string; title?: string; message?: string; percentage?: number };
        };
        if (!value) return;
        if (value.kind === "end") {
          this.progress.delete(token);
        } else {
          const title = value.title ?? this.progress.get(token)?.split(":")[0] ?? "Working";
          const detail = [value.message, value.percentage !== undefined ? `${Math.round(value.percentage)}%` : null].filter(Boolean).join(" ");
          this.progress.set(token, detail ? `${title}: ${detail}` : title);
        }
        const latest = [...this.progress.values()].pop() ?? null;
        this.hooks.progress(this, latest);
        return;
      }
      default:
        return;
    }
  }

  async initialize() {
    const rootUri = monaco.Uri.file(this.project).toString();
    const result = await this.request<LspInitializeResult>(
      "initialize",
      {
        processId: null,
        clientInfo: { name: "ce-ade" },
        locale: navigator.language,
        rootPath: this.project,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: folderName(this.project) }],
        capabilities: clientCapabilities(),
        trace: "off",
      },
      undefined,
      INITIALIZE_TIMEOUT_MS,
    );
    this.capabilities = result?.capabilities ?? {};
    if (result?.serverInfo?.name) {
      this.serverName = result.serverInfo.version ? `${result.serverInfo.name} ${result.serverInfo.version}` : result.serverInfo.name;
    }
    this.notify("initialized", {});
    this.notify("workspace/didChangeConfiguration", { settings: {} });
    this.ready = true;
  }

  private syncKind() {
    const sync = this.capabilities.textDocumentSync;
    if (typeof sync === "number") return sync;
    return sync?.change ?? 0;
  }

  private sendsOpenClose() {
    const sync = this.capabilities.textDocumentSync;
    if (typeof sync === "number") return sync > 0;
    return sync?.openClose ?? sync?.change !== undefined;
  }

  hasDocument(model: editor.ITextModel) {
    return this.documents.has(model.uri.toString());
  }

  get openModels() {
    return [...this.documents.values()].map((document) => document.model);
  }

  private flushChanges() {
    for (const uri of this.documents.keys()) this.flushDocument(uri);
  }

  private flushDocument(uri: string) {
    const document = this.documents.get(uri);
    if (!document?.pending || document.pending.length === 0) return;
    window.clearTimeout(document.timer);
    document.timer = 0;
    const contentChanges = document.pending;
    document.pending = null;
    this.notify("textDocument/didChange", {
      textDocument: { uri, version: document.model.getVersionId() },
      contentChanges,
    });
  }

  open(model: editor.ITextModel) {
    const uri = model.uri.toString();
    if (this.closed || this.documents.has(uri)) return;
    const listener = model.onDidChangeContent((event) => {
      if (!this.sendsOpenClose()) return;
      const kind = this.syncKind();
      if (kind === 0) return;
      const document = this.documents.get(uri);
      if (!document) return;
      if (kind === 2) {
        const changes = event.changes.map((change) => ({ range: toLspRange(change.range), rangeLength: change.rangeLength, text: change.text }));
        document.pending = document.pending ? document.pending.concat(changes) : changes;
      } else {
        document.pending = [{ text: model.getValue() } as { range: ReturnType<typeof toLspRange>; rangeLength: number; text: string }];
      }
      window.clearTimeout(document.timer);
      document.timer = window.setTimeout(() => this.flushDocument(uri), 80);
    });
    this.documents.set(uri, { model, listener, pending: null, timer: 0 });
    if (this.sendsOpenClose()) {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: lspLanguageId(model), version: model.getVersionId(), text: model.getValue() },
      });
    }
  }

  close(model: editor.ITextModel) {
    const uri = model.uri.toString();
    const document = this.documents.get(uri);
    if (!document) return;
    window.clearTimeout(document.timer);
    document.listener.dispose();
    this.flushDocument(uri);
    this.documents.delete(uri);
    if (this.sendsOpenClose()) this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  saved(model: editor.ITextModel) {
    const uri = model.uri.toString();
    if (!this.documents.has(uri)) return;
    const sync = this.capabilities.textDocumentSync;
    const save = typeof sync === "object" ? sync.save : undefined;
    const includeText = typeof save === "object" && save.includeText;
    this.notify("textDocument/didSave", includeText ? { textDocument: { uri }, text: model.getValue() } : { textDocument: { uri } });
  }

  filesChanged(uris: string[]) {
    if (!uris.length) return;
    this.notify("workspace/didChangeWatchedFiles", { changes: uris.map((uri) => ({ uri, type: 2 })) });
  }

  /** Drops every pending request and document listener. The process is left to the caller. */
  private teardown(reason: string) {
    this.closed = true;
    this.ready = false;
    for (const document of this.documents.values()) document.listener.dispose();
    this.documents.clear();
    for (const pending of this.pending.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new LspRequestError(reason, -32099));
    }
    this.pending.clear();
  }

  /** Called when the process already exited. */
  lost() {
    this.teardown("The language server stopped.");
  }

  async shutdown() {
    if (this.closed) return;
    try {
      if (this.ready) {
        await this.request("shutdown", null, undefined, 3000);
        this.notify("exit");
        await this.queue;
      }
    } catch {
      // A server that does not answer is stopped below.
    }
    this.teardown("The language server was stopped.");
    await lspStop(this.session.id).catch(() => undefined);
  }
}
