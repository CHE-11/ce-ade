import type { editor, IDisposable, IPosition, IRange } from "monaco-editor";
import type { LanguageServerConfig } from "../../../../types/git";
import type { LspDiagnostic } from "../../../../types/lsp";
import { configureDiagnostics, monaco } from "../monaco/setup";
import { registerAgentHoverAction } from "../monaco/agent-hover-action";
import { refreshMissingImports, watchMissingImports } from "../monaco/missing-imports";
import { registerImportActions } from "../monaco/import-actions";
import { scriptDefinition } from "../monaco/script-definition";
import { filePath, relativeTo, sameProject } from "../paths";
import { useEditor } from "../stores/editor";
import { editorPathForFile } from "../stores/projects";
import { lspKey, useLsp, type LspServerStatus } from "../stores/lsp";
import { useSettings } from "../stores/settings";
import { lspStart, lspStopProject, onLspExit, onLspLog } from "../workbench-client";
import { LspClient, type ClientHooks } from "./client";
import { canonicalUri, modelForUri, toMarker } from "./convert";
import { EXECUTE_COMMAND, registerLanguageProviders } from "./providers";
import { applyWorkspaceEdit } from "./workspace-edit";

const MAX_RESTARTS = 3;
/** A server that stayed up this long gets its restart budget back. */
const HEALTHY_MS = 60_000;

type Entry = {
  key: string;
  project: string;
  server: LanguageServerConfig;
  client: LspClient | null;
  starting: Promise<LspClient | null> | null;
  restartTimer?: number;
  restarts: number;
  startedAt: number;
  /** Not found or refused to start. Cleared by a restart or a settings change. */
  failed: boolean;
  stopped: boolean;
  models: Set<editor.ITextModel>;
  diagnostics: Map<string, LspDiagnostic[]>;
};

const entries = new Map<string, Entry>();
const sessions = new Map<number, Entry>();
const registered = new Map<string, IDisposable>();
/** Every model handed to the manager, with its project, so settings changes can re-attach them. */
const attached = new Map<editor.ITextModel, string>();
const watchedDisposal = new WeakSet<editor.ITextModel>();
/** Servers left over from before a webview reload are stopped once per project. */
const cleanups = new Map<string, Promise<void>>();
let initialized = false;
let retireTimer: ReturnType<typeof setTimeout> | null = null;
let activeProject: string | null = null;
let builtinTypescriptOff = false;
let builtinJavascriptOff = false;

function owner(entry: Entry) {
  return `lsp:${entry.server.id}`;
}

function status(entry: Entry, patch: Partial<Omit<LspServerStatus, "key" | "project" | "serverId" | "label">>) {
  useLsp.getState().update(entry.key, { project: entry.project, serverId: entry.server.id, label: entry.server.label, ...patch });
}

function entryFor(client: LspClient) {
  const entry = entries.get(client.key);
  return entry && entry.client === client ? entry : null;
}

const hooks: ClientHooks = {
  diagnostics: (client, params) => {
    const entry = entryFor(client);
    if (!entry) return;
    const canonical = canonicalUri(params.uri);
    const uri = canonical.toString();
    const rawDiagnostics = params.diagnostics ?? [];
    entry.diagnostics.set(uri, rawDiagnostics);
    const rel = relativeTo(entry.project, canonical.fsPath) ?? editorPathForFile(entry.project, canonical.fsPath);
    if (rel) {
      useLsp.getState().setDiagnostics(
        entry.project,
        entry.server.id,
        rel,
        rawDiagnostics.map((d) => ({
          project: entry.project,
          serverId: entry.server.id,
          path: rel,
          uri,
          severity: d.severity === 2 ? "warning" : d.severity === 3 ? "info" : d.severity === 4 ? "hint" : "error",
          line: d.range.start.line + 1,
          column: d.range.start.character + 1,
          source: d.source ?? entry.server.label,
          code: d.code != null ? String(d.code) : null,
          message: d.message,
        })),
      );
    }
    const model = modelForUri(params.uri);
    if (model && !model.isDisposed()) {
      monaco.editor.setModelMarkers(model, owner(entry), rawDiagnostics.map(toMarker));
      refreshMissingImports(model);
    }
  },
  log: (client, line) => useLsp.getState().log(client.key, line),
  progress: (client, text) => {
    const entry = entryFor(client);
    if (entry) status(entry, { progress: text });
  },
  applyEdit: (client, edit) => applyWorkspaceEdit(client.project, edit),
};

function clientFor(model: editor.ITextModel) {
  for (const entry of entries.values()) {
    if (entry.client?.ready && entry.client.hasDocument(model)) return entry.client;
  }
  return null;
}

export function hasReadyLspCodeActions(model: editor.ITextModel): boolean {
  const client = clientFor(model);
  return Boolean(client?.ready && client.capabilities.codeActionProvider);
}

function diagnosticsFor(client: LspClient, model: editor.ITextModel) {
  return entryFor(client)?.diagnostics.get(model.uri.toString()) ?? [];
}

function positionOf(selection: IRange | IPosition | undefined) {
  if (!selection) return {};
  if ("startLineNumber" in selection) return { line: selection.startLineNumber, column: selection.startColumn };
  return { line: selection.lineNumber, column: selection.column };
}

function initialize() {
  if (initialized) return;
  initialized = true;
  registerImportActions((model) => attached.get(model), hasReadyLspCodeActions);
  monaco.languages.registerDefinitionProvider(["javascript", "typescript"], {
    provideDefinition(model, position, token) {
      if (clientFor(model)?.capabilities.definitionProvider) return null;
      return scriptDefinition(attached.get(model), model, position, token);
    },
  });
  registerAgentHoverAction((model) => attached.get(model));
  void onLspLog(({ id, line }) => {
    const entry = sessions.get(id);
    if (entry) useLsp.getState().log(entry.key, line);
  });
  void onLspExit(({ id, code }) => lost(id, code));
  monaco.editor.registerCommand(EXECUTE_COMMAND, (_accessor, key: string, command: { command: string; arguments?: unknown[] }) => {
    const client = entries.get(key)?.client;
    if (!client?.ready) return;
    void client.request("workspace/executeCommand", { command: command.command, arguments: command.arguments }).catch((error) => {
      hooks.log(client, error instanceof Error ? error.message : String(error));
    });
  });
  // Go to definition, peek and references land on other files; open them as tabs.
  monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, selection) {
      const { project, openFile } = useEditor.getState();
      if (!project || resource.scheme !== "file") return false;
      const model = source.getModel();
      if (model && selection && sameProject(model.uri.fsPath, resource.fsPath)) {
        const range = "startLineNumber" in selection ? selection : monaco.Range.fromPositions(selection);
        source.setSelection(range);
        source.revealRangeInCenter(range, monaco.editor.ScrollType.Immediate);
        source.focus();
        return true;
      }
      const path = editorPathForFile(project, resource.fsPath);
      if (!path) return false;
      openFile(path, { ...positionOf(selection), preview: false });
      return true;
    },
  });
  useSettings.subscribe((state, previous) => {
    const next = JSON.stringify([state.editor.languageServersEnabled, state.editor.languageServers]);
    const before = JSON.stringify([previous.editor.languageServersEnabled, previous.editor.languageServers]);
    if (next !== before) void reconcile();
  });
}

const BUILTIN_OFF = {
  completionItems: false,
  hovers: false,
  documentSymbols: false,
  definitions: false,
  references: false,
  documentHighlights: false,
  rename: false,
  diagnostics: false,
  documentRangeFormattingEdits: false,
  signatureHelp: false,
  onTypeFormattingEdits: false,
  codeActions: false,
  inlayHints: false,
};
const BUILTIN_ON = { ...Object.fromEntries(Object.keys(BUILTIN_OFF).map((key) => [key, true])), definitions: false };

/** Monaco's in-browser TypeScript service would answer twice next to a real server. */
function syncBuiltinTypescript() {
  const covers = (language: string) => [...entries.values()].some((entry) => entry.client?.ready && entry.server.languages.includes(language));
  const typescript = covers("typescript");
  const javascript = covers("javascript");
  if (typescript !== builtinTypescriptOff) {
    builtinTypescriptOff = typescript;
    configureDiagnostics("typescript", typescript);
    monaco.typescript.typescriptDefaults.setModeConfiguration(typescript ? BUILTIN_OFF : BUILTIN_ON);
  }
  if (javascript !== builtinJavascriptOff) {
    builtinJavascriptOff = javascript;
    configureDiagnostics("javascript", javascript);
    monaco.typescript.javascriptDefaults.setModeConfiguration(javascript ? BUILTIN_OFF : BUILTIN_ON);
  }
}

function registerLanguages(client: LspClient) {
  for (const language of client.server.languages) {
    if (registered.has(language)) continue;
    registered.set(language, registerLanguageProviders(language, client, { clientFor, diagnosticsFor, log: hooks.log }));
  }
}

function clearMarkers(entry: Entry) {
  entry.diagnostics.clear();
  useLsp.getState().clearServerDiagnostics(entry.project, entry.server.id);
  for (const model of entry.models) {
    if (!model.isDisposed()) {
      monaco.editor.setModelMarkers(model, owner(entry), []);
      refreshMissingImports(model);
    }
  }
}

function cleanup(project: string) {
  let pending = cleanups.get(project);
  if (!pending) {
    pending = lspStopProject(project).catch(() => undefined);
    cleanups.set(project, pending);
  }
  return pending;
}

function start(entry: Entry): Promise<LspClient | null> {
  if (entry.client?.ready) return Promise.resolve(entry.client);
  if (entry.starting) return entry.starting;
  if (entry.failed || entry.stopped) return Promise.resolve(null);
  entry.starting = (async () => {
    status(entry, { state: "starting", message: null, progress: null });
    try {
      await cleanup(entry.project);
      if (entry.stopped) return null;
      const session = await lspStart(entry.project, entry.server.id);
      const client = new LspClient(entry.key, entry.project, entry.server, session, hooks);
      if (entry.stopped) {
        await client.shutdown();
        return null;
      }
      sessions.set(session.id, entry);
      entry.client = client;
      await client.initialize();
      if (entry.stopped || entry.client !== client) {
        await client.shutdown();
        return null;
      }
      entry.startedAt = Date.now();
      registerLanguages(client);
      syncBuiltinTypescript();
      for (const model of entry.models) {
        if (!model.isDisposed()) client.open(model);
      }
      status(entry, { state: "ready", message: client.serverName });
      return client;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const notFound = /not found/i.test(message);
      entry.failed = true;
      const client = entry.client;
      entry.client = null;
      if (client) {
        sessions.delete(client.id);
        await client.shutdown().catch(() => undefined);
      }
      if (entry.stopped) return null;
      status(entry, { state: notFound ? "notFound" : "error", message });
      return null;
    } finally {
      entry.starting = null;
    }
  })();
  return entry.starting;
}

function lost(id: number, code: number | null) {
  const entry = sessions.get(id);
  sessions.delete(id);
  if (!entry || entry.client?.id !== id) return;
  entry.client.lost();
  entry.client = null;
  clearMarkers(entry);
  syncBuiltinTypescript();
  if (entry.stopped) {
    status(entry, { state: "stopped", progress: null });
    return;
  }
  if (Date.now() - entry.startedAt > HEALTHY_MS) entry.restarts = 0;
  const message = `Exited${code === null ? "" : ` with code ${code}`}.`;
  if (entry.restarts >= MAX_RESTARTS) {
    entry.failed = true;
    status(entry, { state: "crashed", message: `${message} Restart it from Settings > Editor.`, progress: null });
    return;
  }
  entry.restarts += 1;
  status(entry, { state: "crashed", message: `${message} Restarting...`, progress: null });
  entry.restartTimer = window.setTimeout(() => void start(entry), 1000 * 2 ** (entry.restarts - 1));
}

/** The configured server for a Monaco language. */
export function languageServerFor(languageId: string) {
  const settings = useSettings.getState().editor;
  if (!settings.languageServersEnabled) return null;
  return settings.languageServers.find((server) => server.enabled && server.languages.includes(languageId)) ?? null;
}

function ensureEntry(project: string, server: LanguageServerConfig) {
  const key = lspKey(project, server.id);
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      key,
      project,
      server,
      client: null,
      starting: null,
      restarts: 0,
      startedAt: 0,
      failed: false,
      stopped: false,
      models: new Set(),
      diagnostics: new Map(),
    };
    entries.set(key, entry);
  }
  return entry;
}

function detach(model: editor.ITextModel) {
  attached.delete(model);
  for (const entry of entries.values()) {
    if (!entry.models.delete(model)) continue;
    monaco.editor.setModelMarkers(model, owner(entry), []);
    entry.client?.close(model);
  }
}

/** Hands a freshly loaded model to the language server for its language. */
export function attachModel(project: string, model: editor.ITextModel) {
  initialize();
  attached.set(model, project);
  watchMissingImports(project, model, () => {
    const client = clientFor(model);
    return client ? entryFor(client)?.diagnostics.has(model.uri.toString()) === true : false;
  });
  if (!watchedDisposal.has(model)) {
    watchedDisposal.add(model);
    model.onWillDispose(() => detach(model));
  }
  const server = languageServerFor(model.getLanguageId());
  if (!server) return;
  const entry = ensureEntry(project, server);
  if (entry.models.has(model)) return;
  entry.models.add(model);
  const stored = entry.diagnostics.get(model.uri.toString());
  if (stored) monaco.editor.setModelMarkers(model, owner(entry), stored.map(toMarker));
  if (entry.client?.ready) {
    entry.client.open(model);
  } else {
    void start(entry);
  }
}

export function modelSaved(model: editor.ITextModel) {
  for (const entry of entries.values()) {
    if (entry.client?.ready && entry.client.hasDocument(model)) entry.client.saved(model);
  }
}

export function filesChanged(project: string, paths: string[]) {
  const uris = paths.map((path) => monaco.Uri.file(filePath(project, path)).toString());
  for (const entry of entries.values()) {
    if (entry.project === project && entry.client?.ready) entry.client.filesChanged(uris);
  }
}

async function stopEntry(entry: Entry) {
  entry.stopped = true;
  window.clearTimeout(entry.restartTimer);
  entries.delete(entry.key);
  clearMarkers(entry);
  const client = entry.client;
  entry.client = null;
  if (client) {
    sessions.delete(client.id);
    await client.shutdown();
  }
  syncBuiltinTypescript();
  if (!entries.has(entry.key) && entry.project === activeProject) status(entry, { state: "stopped", progress: null });
}

/** Stops every server that belongs to another project. */
export function switchProject(project: string | null) {
  if (activeProject === project) return;
  const previous = activeProject;
  activeProject = project;
  if (retireTimer !== null) clearTimeout(retireTimer);
  for (const entry of [...entries.values()]) {
    if (entry.project !== project && (project === null || entry.project !== previous)) {
      void stopEntry(entry);
      useLsp.getState().forgetProject(entry.project);
    }
  }
  retireTimer = setTimeout(() => {
    retireTimer = null;
    for (const entry of [...entries.values()]) {
      if (entry.project !== activeProject) {
        void stopEntry(entry);
        useLsp.getState().forgetProject(entry.project);
      }
    }
  }, 15_000);
}

function reattach() {
  for (const [model, project] of [...attached]) {
    if (model.isDisposed()) {
      attached.delete(model);
      continue;
    }
    attachModel(project, model);
  }
}

/** Restarts one server, or every server of the project when `serverId` is omitted. */
export async function restartServers(project: string, serverId?: string) {
  const targets = [...entries.values()].filter((entry) => entry.project === project && (!serverId || entry.server.id === serverId));
  await Promise.all(targets.map(stopEntry));
  reattach();
}

async function reconcile() {
  const settings = useSettings.getState().editor;
  const stale = [...entries.values()].filter((entry) => {
    const next = settings.languageServers.find((server) => server.id === entry.server.id);
    return !settings.languageServersEnabled || !next || !next.enabled || JSON.stringify(next) !== JSON.stringify(entry.server);
  });
  await Promise.all(stale.map(stopEntry));
  for (const entry of entries.values()) entry.failed = false;
  reattach();
}
