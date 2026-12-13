import type { CancellationToken, editor, IDisposable } from "monaco-editor";
import type { LanguageServerConfig, LspContentChange, LspSession } from "../../../../types/git";
import type {
  LspPublishDiagnosticsParams,
  LspServerCapabilities,
  LspWorkspaceEdit,
} from "../../../../types/lsp";
import {
  lspApplyEditReply,
  lspCancel,
  lspDocumentChange,
  lspDocumentClose,
  lspDocumentOpen,
  lspDocumentSave,
  lspFilesChanged,
  lspInitialize,
  lspRequest,
  lspShutdown,
  onLspApplyEdit,
  onLspDiagnostics,
  onLspProgress,
} from "../workbench-client";
import { lspLanguageId, toLspRange } from "./convert";

const REQUEST_TIMEOUT_MS = 30_000;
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

type OpenDocument = {
  model: editor.ITextModel;
  listener: IDisposable;
  pending: LspContentChange[] | null;
  timer: number;
};

function requestError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  const match = /^lsp:(-?\d+):([\s\S]*)$/.exec(text);
  if (match) return new LspRequestError(match[2], Number(match[1]));
  return new LspRequestError(text, -32099);
}

/** Thin adapter: Monaco talks to this, and Rust owns the language-server protocol. */
export class LspClient {
  capabilities: LspServerCapabilities = {};
  serverName: string;
  ready = false;
  private nextCancel = 1;
  private documents = new Map<string, OpenDocument>();
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private unlisten: Array<() => void> = [];
  private readonly listenersReady: Promise<void>;

  constructor(
    readonly key: string,
    readonly project: string,
    readonly server: LanguageServerConfig,
    readonly session: LspSession,
    private readonly hooks: ClientHooks,
  ) {
    this.serverName = server.label;
    const attach = (pending: Promise<() => void>) =>
      pending.then((stop) => {
        if (this.closed) stop();
        else this.unlisten.push(stop);
      });
    this.listenersReady = Promise.all([
      attach(onLspDiagnostics((event) => {
        if (event.id !== this.session.id || this.closed) return;
        this.hooks.diagnostics(this, { uri: event.uri, diagnostics: event.diagnostics ?? [] });
      })),
      attach(onLspProgress((event) => {
        if (event.id !== this.session.id || this.closed) return;
        this.hooks.progress(this, event.text);
      })),
      attach(onLspApplyEdit((event) => {
        if (event.id !== this.session.id || this.closed) return;
        void this.hooks.applyEdit(this, event.edit).catch(() => false).then((applied) => lspApplyEditReply(this.session.id, event.requestId, applied));
      })),
    ]).then(() => undefined);
  }

  get id() {
    return this.session.id;
  }

  private enqueue(work: () => Promise<void>) {
    this.queue = this.queue.then(work).catch((error) => {
      this.hooks.log(this, `send failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    return this.queue;
  }

  request<T>(method: string, params: unknown, token?: CancellationToken, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new LspRequestError("The language server is not running.", -32099));
    this.flushChanges();
    const cancelId = `${this.session.id}:${this.nextCancel++}`;
    token?.onCancellationRequested(() => {
      void lspCancel(this.session.id, cancelId);
    });
    return lspRequest(this.session.id, method, params ?? null, cancelId, timeoutMs).then(
      (value) => value as T,
      (error) => {
        throw requestError(error);
      },
    );
  }

  async initialize() {
    await this.listenersReady;
    const result = await lspInitialize(this.session.id, navigator.language).catch((error) => {
      throw requestError(error);
    });
    this.capabilities = result?.capabilities ?? {};
    if (result?.serverName) this.serverName = result.serverName;
    this.ready = true;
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
    const changes = document.pending;
    document.pending = null;
    const version = document.model.getVersionId();
    const text = document.model.getValue();
    void this.enqueue(() => lspDocumentChange(this.session.id, uri, version, text, changes));
  }

  open(model: editor.ITextModel) {
    const uri = model.uri.toString();
    if (this.closed || this.documents.has(uri)) return;
    const listener = model.onDidChangeContent((event) => {
      const document = this.documents.get(uri);
      if (!document) return;
      const changes = event.changes.map((change) => ({ range: toLspRange(change.range), rangeLength: change.rangeLength, text: change.text }));
      document.pending = document.pending ? document.pending.concat(changes) : changes;
      window.clearTimeout(document.timer);
      document.timer = window.setTimeout(() => this.flushDocument(uri), 80);
    });
    this.documents.set(uri, { model, listener, pending: null, timer: 0 });
    void this.enqueue(() => lspDocumentOpen(this.session.id, uri, lspLanguageId(model), model.getVersionId(), model.getValue()));
  }

  close(model: editor.ITextModel) {
    const uri = model.uri.toString();
    const document = this.documents.get(uri);
    if (!document) return;
    window.clearTimeout(document.timer);
    document.listener.dispose();
    this.flushDocument(uri);
    this.documents.delete(uri);
    void this.enqueue(() => lspDocumentClose(this.session.id, uri));
  }

  saved(model: editor.ITextModel) {
    const uri = model.uri.toString();
    if (!this.documents.has(uri)) return;
    void this.enqueue(() => lspDocumentSave(this.session.id, uri, model.getValue()));
  }

  filesChanged(uris: string[]) {
    if (!uris.length) return;
    void this.enqueue(() => lspFilesChanged(this.session.id, uris));
  }

  private teardown() {
    this.closed = true;
    this.ready = false;
    for (const document of this.documents.values()) document.listener.dispose();
    this.documents.clear();
    for (const stop of this.unlisten) stop();
    this.unlisten = [];
  }

  /** Called when the process already exited. */
  lost() {
    this.teardown();
  }

  async shutdown() {
    if (this.closed) return;
    this.flushChanges();
    await this.queue;
    this.teardown();
    await lspShutdown(this.session.id).catch(() => undefined);
  }
}
