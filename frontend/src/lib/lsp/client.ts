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
  private dirty = new Set<string>();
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

  async request<T>(method: string, params: unknown, token?: CancellationToken, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new LspRequestError("The language server is not running.", -32099));
    this.flushChanges();
    await this.queue;
    if (this.closed || token?.isCancellationRequested) throw new LspRequestError("Request cancelled.", -32800);
    const cancelId = `${this.session.id}:${this.nextCancel++}`;
    const cancellation = token?.onCancellationRequested(() => {
      void lspCancel(this.session.id, cancelId).catch(() => undefined);
    });
    try {
      return await lspRequest(this.session.id, method, params ?? null, cancelId, timeoutMs) as T;
    } catch (error) {
      throw requestError(error);
    } finally {
      cancellation?.dispose();
    }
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
    for (const uri of this.dirty) this.flushDocument(uri);
  }

  private flushDocument(uri: string) {
    const document = this.documents.get(uri);
    this.dirty.delete(uri);
    if (!document?.pending) return;
    window.clearTimeout(document.timer);
    document.timer = 0;
    const changes = document.pending;
    document.pending = null;
    const version = document.model.getVersionId();
    const text = changes.length ? "" : document.model.getValue();
    void this.enqueue(() => lspDocumentChange(this.session.id, uri, version, text, changes));
  }

  open(model: editor.ITextModel) {
    const uri = model.uri.toString();
    if (this.closed || this.documents.has(uri)) return;
    const sync = this.capabilities.textDocumentSync;
    const kind = typeof sync === "number" ? sync : sync?.openClose === false ? 0 : sync?.change ?? 0;
    const listener = model.onDidChangeContent((event) => {
      const document = this.documents.get(uri);
      if (!document || !kind || !event.changes.length) return;
      // Rust uses ranges for incremental sync and text for full sync.
      document.pending ??= [];
      if (kind === 2) {
        for (const change of event.changes) {
          document.pending.push({ range: toLspRange(change.range), rangeLength: change.rangeLength, text: change.text });
        }
      }
      this.dirty.add(uri);
      window.clearTimeout(document.timer);
      document.timer = window.setTimeout(() => this.flushDocument(uri), 80);
    });
    this.documents.set(uri, { model, listener, pending: null, timer: 0 });
    const language = lspLanguageId(model);
    const version = model.getVersionId();
    const text = model.getValue();
    void this.enqueue(() => lspDocumentOpen(this.session.id, uri, language, version, text));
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
    this.flushDocument(uri);
    const sync = this.capabilities.textDocumentSync;
    const save = typeof sync === "object" ? sync?.save : undefined;
    const text = typeof save === "object" && save?.includeText ? model.getValue() : "";
    void this.enqueue(() => lspDocumentSave(this.session.id, uri, text));
  }

  filesChanged(uris: string[]) {
    if (!uris.length) return;
    void this.enqueue(() => lspFilesChanged(this.session.id, uris));
  }

  private teardown() {
    this.closed = true;
    this.ready = false;
    for (const document of this.documents.values()) {
      window.clearTimeout(document.timer);
      document.listener.dispose();
    }
    this.dirty.clear();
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
