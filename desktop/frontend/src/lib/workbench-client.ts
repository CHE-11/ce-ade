import { invoke } from "./performance/ipc";
import { listen } from "@tauri-apps/api/event";
import { fileName, isAbsolutePath, relativeTo } from "./paths";
import { useEditor } from "./stores/editor";
import { workspaceProjects } from "./stores/projects";
import type {
  LspApplyEditEvent,
  LspContentChange,
  LspDetection,
  LspDiagnosticsEvent,
  LspExitEvent,
  LspInitializeInfo,
  LspLogEvent,
  LspMessageEvent,
  LspProgressEvent,
  LspSession,
} from "../../../types/git";
import type {
  BinaryFile,
  ExplorerIndex,
  FileStat,
  HeadFile,
  IndexStatus,
  LineEnding,
  MentionHit,
  MentionKind,
  ProjectAde,
  QuickOpenHit,
  ReplaceSummary,
  SearchOptions,
  SearchSummary,
  ShellOption,
  SkillBody,
  SkillInstallReport,
  SkillListing,
  SkillMarketGroup,
  SkillMarketHit,
  SkillMarketPreview,
  SkillScope,
  TaskEnvVar,
  TerminalInfo,
  TextEncoding,
  TextFile,
  ValidationProgressEvent,
  ValidationRunRequest,
  ValidationRunResult,
  WorkspaceProfile,
  WriteResult,
} from "../../../types/workbench";

export function readTextFile(project: string, path: string) {
  return invoke<TextFile>("read_text_file", fileLocation(project, path));
}

export function fileLocation(project: string, path: string) {
  const roots = workspaceProjects(project);
  if (roots) {
    for (const saved of roots) {
      const relative = relativeTo(saved.path, path);
      if (relative !== null) return { project: saved.path, path: relative };
    }
  }
  // Only an open editor file can use its own directory outside this workspace.
  // Keep native reads, conflict checks and writes scoped to a relative filename.
  if (isAbsolutePath(path)) {
    const editor = useEditor.getState();
    if (editor.project === project && Object.values(editor.tabs).some(tab => tab.kind === "file" && tab.path === path)) {
      const name = fileName(path);
      return { project: path.slice(0, -name.length), path: name };
    }
  }
  return { project, path };
}

export function allProjectsWorkspace(projects: string[]) {
  return invoke<string>("all_projects_workspace", { projects });
}

export function projectGroupWorkspace(id: string, projects: string[]) {
  return invoke<string>("project_group_workspace", { id, projects });
}

export function writeTextFile(request: {
  project: string;
  path: string;
  text: string;
  encoding: TextEncoding;
  eol: LineEnding;
  expectedMtimeMs: number | null;
}) {
  const location = fileLocation(request.project, request.path);
  return invoke<WriteResult>("write_text_file", { ...request, ...location });
}

/** The returned path is relative to the Markdown document's owning project. */
export function markdownDropPath(project: string, document: string, source: string) {
  return invoke<string>("markdown_drop_path", { project, document, source });
}

export function readBinaryFile(project: string, path: string) {
  return invoke<BinaryFile>("read_binary_file", fileLocation(project, path));
}

export function statPath(project: string, path: string) {
  return invoke<FileStat>("stat_path", fileLocation(project, path));
}

/** Whether each path is a folder on this computer. A synced project may be missing here. */
export function foldersPresent(paths: string[]) {
  return invoke<boolean[]>("folders_present", { paths });
}

export function createFile(project: string, path: string) {
  return invoke<FileStat>("create_file", { project, path });
}

export function createFolder(project: string, path: string) {
  return invoke<FileStat>("create_folder", { project, path });
}

export type MoveSources = { files: string[]; sources: [string, string][] };
export type ImportUpdate = { path: string; before: string; after: string };

export function moveSources(project: string, from: string) {
  return invoke<MoveSources>("move_sources", { project, from });
}

export function renameProjectPath(project: string, from: string, to: string, updates?: ImportUpdate[], replace = false) {
  return invoke<FileStat>("rename_project_path", { project, from, to, updates, replace });
}

export function deleteProjectPath(project: string, path: string) {
  return invoke<void>("delete_project_path", { project, path });
}

/** Copies dropped files and folders into a project folder. An empty `folder` is the project root. */
export function importPaths(project: string, folder: string, sources: string[], newName?: string, replace = false) {
  return invoke<string[]>("import_paths", { project, folder, sources, newName, replace });
}

export function headFile(repo: string, path: string, previousPath: string | null = null) {
  return invoke<HeadFile>("head_file", { repo, path, previousPath });
}

export function indexProject(project: string, force = false) {
  return invoke<IndexStatus>("index_project", { project, force });
}

export function indexStatus(project: string) {
  return invoke<IndexStatus>("index_status", { project });
}

export function indexIgnore() {
  return invoke<string>("index_ignore");
}

export function saveIndexIgnore(text: string) {
  return invoke<void>("save_index_ignore", { text });
}

export function explorerIndex(project: string) {
  return invoke<ExplorerIndex | null>("explorer_index", { project });
}

/** Relative paths from the project index. Empty until the index is ready. */
export function indexedFiles(project: string) {
  return invoke<string[]>("indexed_files", { project });
}

export type SymbolExport = {
  symbol: string;
  path: string;
  packageSpecifier: string | null;
  exportKind: "named" | "default" | "namespace" | "module";
  typeOnly: boolean;
  container: string | null;
};

export function findSymbolExports(project: string, currentPath: string, language: string, symbols: string[]) {
  return invoke<SymbolExport[]>("find_symbol_exports", { project, currentPath, language, symbols });
}

export function quickOpen(project: string, query: string, limit: number, recent: string[]) {
  return invoke<QuickOpenHit[]>("quick_open", { project, query, limit, recent });
}

/** `@query` searches files and folders. `@/query` sets `foldersOnly` and skips files. */
export function mentionSearch(project: string, query: string, kind: MentionKind, limit: number, recent: string[]) {
  return invoke<MentionHit[]>("mention_search", { project, query, kind, limit, recent });
}

export function mentionSearchProjects(project: string, query: string, kind: MentionKind, limit: number) {
  return invoke<MentionHit[]>("mention_search_projects", { project, query, kind, limit });
}

export function searchText(project: string, query: string, options: SearchOptions, token: number) {
  return invoke<SearchSummary>("search_text", { project, query, options, token });
}

/** Searches every project with one cancel token. Hits include `project`. */
export function searchProjects(projects: string[], query: string, options: SearchOptions, token: number) {
  return invoke<SearchSummary>("search_projects", { projects, query, options, token });
}

export function cancelSearch(token: number) {
  return invoke<void>("cancel_search", { token });
}

export function replaceInFiles(project: string, query: string, replacement: string, options: SearchOptions, paths: string[]) {
  return invoke<ReplaceSummary>("replace_in_files", { project, query, replacement, options, paths });
}

export function watchProject(project: string) {
  return invoke<void>("watch_project", { project });
}

export function unwatchProject(project: string) {
  return invoke<void>("unwatch_project", { project });
}

/** xterm measures a hidden host as NaN, and JSON turns NaN into null. */
function terminalCells(value: number, fallback: number) {
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(65535, Math.floor(value));
}

let shellCache: { at: number; options: ShellOption[] } | null = null;
let shellPending: Promise<ShellOption[]> | null = null;

/** Installed shells for the terminal menu. The list is reused for a few seconds. */
export function listTerminalShells() {
  if (shellCache && Date.now() - shellCache.at < 15_000) return Promise.resolve(shellCache.options);
  if (shellPending) return shellPending;
  shellPending = invoke<ShellOption[]>("terminal_shells")
    .then((options) => {
      shellCache = { at: Date.now(), options };
      return options;
    })
    .finally(() => {
      shellPending = null;
    });
  return shellPending;
}

export function openTerminal(cwd: string, rows: number, cols: number, shell: string | null = null, command: string | null = null, env: TaskEnvVar[] | null = null, task: { project: string; name: string; runId: number } | null = null) {
  return invoke<TerminalInfo>("terminal_open", { cwd, rows: terminalCells(rows, 24), cols: terminalCells(cols, 100), shell, command, env: env?.length ? env : null, task });
}

export function writeTerminal(id: number, data: string) {
  return invoke<void>("terminal_write", { id, data });
}

export function resizeTerminal(id: number, rows: number, cols: number) {
  return invoke<void>("terminal_resize", { id, rows: terminalCells(rows, 24), cols: terminalCells(cols, 100) });
}

export function closeTerminal(id: number) {
  return invoke<void>("terminal_close", { id });
}

export function projectAde(project: string) {
  return invoke<ProjectAde>("project_ade", { project });
}

export function listSkills(project: string | null) {
  return invoke<SkillListing>("skills_list", { project });
}

export function readSkillBody(project: string | null, scope: SkillScope, folder: string) {
  return invoke<SkillBody>("skill_body", { project, scope, folder });
}

/** Library copies can target a specific path relative to the destination section. */
export function moveSkill(project: string | null, from: SkillScope, folder: string, to: SkillScope, targetFolder?: string) {
  return invoke<string>("skill_move", { project, from, folder, to, targetFolder });
}

/** Searches the skills.sh directory. Only GitHub-backed skills are returned. */
export function searchMarketSkills(query: string) {
  return invoke<SkillMarketHit[]>("skill_market_search", { query });
}

/** Skills in Claude, Codex, Cursor, and other agents' folders. */
export function listLocalSkills(project: string | null) {
  return invoke<SkillMarketGroup[]>("skill_market_local", { project });
}

/** Reads a GitHub link, a skills.sh link, `owner/repo`, or a folder path without copying it. */
export function previewMarketSkill(source: string) {
  return invoke<SkillMarketPreview>("skill_market_preview", { source });
}

/** Copies skills from a GitHub or skills.sh source. `folders` are preview ids or skill ids. */
export function installMarketSkills(project: string | null, scope: SkillScope, source: string, folders: string[], replace: boolean) {
  return invoke<SkillInstallReport>("skill_market_install", { project, scope, source, folders, replace });
}

/** Copies skill folders that are already on this computer. `paths` are absolute skill folders. */
export function installLocalSkills(project: string | null, scope: SkillScope, paths: string[], replace: boolean) {
  return invoke<SkillInstallReport>("skill_market_install_local", { project, scope, paths, replace });
}

export function runTask(project: string, name: string, restartRunId?: number) {
  return invoke<void>("task_run", { project, name, restartRunId });
}

export function stopTask(project: string, name: string, runId?: number) {
  return invoke<void>("task_stop", { project, name, runId });
}

export function taskLog(project: string, name: string) {
  return invoke<string[]>("task_log", { project, name });
}

export function taskSnapshot(project: string, name: string) {
  return invoke<import("../../../types/workbench").TaskProgress>("task_snapshot", { project, name });
}

export function runDiscoveredTask(project: string, name: string, command: string, cwd: string, background: boolean) {
  return invoke<void>("task_run_discovered", { project, name, command, cwd, background });
}

export function workspaceDiscover(project: string) {
  return invoke<WorkspaceProfile>("workspace_discover", { project });
}

export function validationRun(request: ValidationRunRequest) {
  return invoke<ValidationRunResult>("validation_run", { request });
}

export function validationCancel(runId: string) {
  return invoke<void>("validation_cancel", { runId });
}

export function onValidationProgress(handler: (event: ValidationProgressEvent) => void) {
  return listen<ValidationProgressEvent>("validation-progress", (event) => handler(event.payload));
}

/** Starts the configured server for a project, or returns the one already running. */
export function lspStart(project: string, serverId: string) {
  return invoke<LspSession>("lsp_start", { project, serverId });
}

export function lspSend(id: number, message: string) {
  return invoke<void>("lsp_send", { id, message });
}

export function lspInitialize(id: number, locale: string) {
  return invoke<LspInitializeInfo>("lsp_initialize", { id, locale });
}

export function lspRequest(id: number, method: string, params: unknown, cancelId: string | null, timeoutMs: number) {
  return invoke<unknown>("lsp_request", { id, method, params, cancelId, timeoutMs });
}

export function lspCancel(id: number, cancelId: string) {
  return invoke<void>("lsp_cancel", { id, cancelId });
}

export function lspDocumentOpen(id: number, uri: string, languageId: string, version: number, text: string) {
  return invoke<void>("lsp_document_open", { id, uri, languageId, version, text });
}

export function lspDocumentChange(id: number, uri: string, version: number, text: string, changes: LspContentChange[]) {
  return invoke<void>("lsp_document_change", { id, uri, version, text, changes });
}

export function lspDocumentSave(id: number, uri: string, text: string) {
  return invoke<void>("lsp_document_save", { id, uri, text });
}

export function lspDocumentClose(id: number, uri: string) {
  return invoke<void>("lsp_document_close", { id, uri });
}

export function lspFilesChanged(id: number, uris: string[]) {
  return invoke<void>("lsp_files_changed", { id, uris });
}

export function lspApplyEditReply(id: number, requestId: string, applied: boolean) {
  return invoke<void>("lsp_apply_edit_reply", { id, requestId, applied });
}

export function lspShutdown(id: number) {
  return invoke<void>("lsp_shutdown", { id });
}

export function lspStop(id: number) {
  return invoke<void>("lsp_stop", { id });
}

export function lspStopProject(project: string) {
  return invoke<void>("lsp_stop_project", { project });
}

export function lspDetect(programs: string[]) {
  return invoke<LspDetection[]>("lsp_detect", { programs });
}

export function onLspMessage(handler: (event: LspMessageEvent) => void) {
  return listen<LspMessageEvent>("lsp-message", (event) => handler(event.payload));
}

export function onLspLog(handler: (event: LspLogEvent) => void) {
  return listen<LspLogEvent>("lsp-log", (event) => handler(event.payload));
}

export function onLspExit(handler: (event: LspExitEvent) => void) {
  return listen<LspExitEvent>("lsp-exit", (event) => handler(event.payload));
}

export function onLspDiagnostics(handler: (event: LspDiagnosticsEvent) => void) {
  return listen<LspDiagnosticsEvent>("lsp-diagnostics", (event) => handler(event.payload));
}

export function onLspProgress(handler: (event: LspProgressEvent) => void) {
  return listen<LspProgressEvent>("lsp-progress", (event) => handler(event.payload));
}

export function onLspApplyEdit(handler: (event: LspApplyEditEvent) => void) {
  return listen<LspApplyEditEvent>("lsp-apply-edit", (event) => handler(event.payload));
}
