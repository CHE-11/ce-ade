import type { AppSettingsPatch, ConversationKey, DecisionKeyRequest, DecisionProvider, WriterAction } from "../../../types/git";

export function decisionModelKey(provider: DecisionProvider, request: DecisionKeyRequest) {
  return invoke<boolean>("decision_model_key", { provider, request });
}

export async function providerUsage(provider: string, localSessions = false) {
  const snapshot = await invoke<import("../../../types/git").ProviderUsage>("provider_usage", { provider, localSessions });
  for (const row of snapshot.windows) {
    if (row.resetsAt == null && "resetDate" in row && typeof row.resetDate === "string") {
      const ms = Date.parse(row.resetDate);
      if (Number.isFinite(ms)) row.resetsAt = ms;
    }
  }
  return snapshot;
}

export function conversationAccess(key: ConversationKey, action: WriterAction, dirty: boolean) {
  return invoke<boolean>("conversation_access", { key, action, dirty });
}

import type { ModesWindowLabel, SettingsWindowLabel, StopProjectRuntime, WindowActivity, WindowMode } from "../../../types/git";

export function stopProjectRuntime(project: string) {
  return invoke<void>("stop_project_runtime", { project } satisfies StopProjectRuntime);
}

export function windowActivity() {
  return invoke<WindowActivity>("window_activity");
}

export function openSettingsWindow() {
  return invoke<SettingsWindowLabel>("open_settings_window");
}

export function openModesWindow() {
  return invoke<ModesWindowLabel>("open_modes_window");
}

export function newWindow(mode: WindowMode, launch?: CliOpen) {
  return invoke<string>("new_window", { mode, launch });
}

export function setWindowMode(mode: WindowMode) {
  return invoke<void>("set_window_mode", { mode });
}

import { getVersion } from "@tauri-apps/api/app";
import type { SwarmOptions, SwarmAction } from "../../../types/git";
import type { PromptRequest as SwarmRequest, TurnResult as SwarmResult } from "../../../types/agents";
import { invoke } from "./performance/ipc";
import { Channel } from "@tauri-apps/api/core";
import type { ExchangeFile, ComputerSelection, ComputerResult } from "../../../types/git";

export const computerFiles = {
  prepare: (project: string | null, selections: string[]) =>
    invoke<ComputerSelection>("computer_prepare", { project, selections }),
  read: (token: string, index: number, offset: number) =>
    invoke<string>("computer_read", { token, index, offset }),
  receive: (inbox: string, peer: string, files: ExchangeFile[], limit: number, count: number) =>
    invoke<string>("computer_receive", { inbox, peer, files, limit, count }),
  write: (token: string, index: number, offset: number, data: string) =>
    invoke<void>("computer_write", { token, index, offset, data }),
  finish: (token: string) => invoke<string>("computer_finish", { token }),
  abort: (token: string) => invoke<void>("computer_abort", { token }),
  save: (source: string, destination: string, files: ExchangeFile[]) =>
    invoke<string>("computer_save", { source, destination, files }),
  run(token: string, project: string | null, provider: string, edit: boolean, prompt: string, update: (text: string) => void) {
    const reply = new Channel<string>();
    reply.onmessage = update;
    return invoke<ComputerResult>("computer_run", { token, project, provider, edit, prompt, reply });
  },
};
import type { SuggestionIgnoreRequest } from "../../../types/git";
import type { ExplorerIgnoreEntry, ExplorerIgnoreMark, RevealInExplorerOptions } from "../../../types/git";
import type { ManagedPlugin, PluginPreview, PluginConfig, PluginCompression } from "../../../types/git";

export function swarmRecovery(project: string, agent: string, session: string, recordId: string, dismiss?: string) {
  return invoke<import("../../../types/git").SwarmRecovery | null>("swarm_recovery", {
    project, agent, session, recordId, dismiss,
  });
}

export function activeSwarm(project: string, agent: string, session: string) {
  return invoke<import("../../../types/git").ActiveSwarm | null>("swarm_active", { project, agent, session });
}

export function waitForSwarm(project: string, agent: string, session: string, turnId: string) {
  return invoke<SwarmResult | null>("swarm_wait", { project, agent, session, turnId });
}

export function cheapPrompt(request: SwarmRequest, brief: string) {
  return invoke<SwarmResult>("cheap_prompt", { request, brief });
}

export function pipelinePrompt(request: SwarmRequest, routingPrompt?: string) {
  return invoke<SwarmResult>("pipeline_prompt", { request, routingPrompt });
}

export function readApprovalScript(path: string) {
  return invoke<import("../../../types/workbench").TextFile>("read_approval_script", { path });
}

export function activeCheap(project: string, agent: string, session: string) {
  return invoke<import("../../../types/git").ActiveCheap | null>("cheap_active", { project, agent, session });
}

type Checkout = import("../../../types/git").WorktreeCheckout;
export function linkedWorktreeNames(paths: string[]) {
  return invoke<import("../../../types/git").LinkedWorktreeNames>("linked_worktree_names", { paths });
}
export function listWorktrees(project:string, repo:string) {
  return invoke<Checkout[]>("list_worktrees",{project,repo});
}
export function worktreeStatus(project:string, repo:string, row:Checkout) {
  return invoke<import("../../../types/git").CheckoutChange[]>("worktree_status",{project,repo,row});
}
export function createWorktree(project:string, repo:string, destination:string, branch:string, base:string|null) {
  return invoke<string>("create_worktree",{project,repo,destination,branch,base});
}
export function changeWorktree(project:string, repo:string, row:Checkout, action:"lock"|"unlock"|"remove", reason="") {
  return invoke<void>(action+"_worktree",{project,repo,row,reason});
}

export function swarmWorktreeTasks(project: string, repo: string) {
  return invoke<import("../../../types/git").SwarmWorktreeTasks>("swarm_worktree_tasks", { project, repo });
}

export function cleanupSwarmWorktree(project:string,name:string,commit:string) {
  return invoke<void>("swarm_cleanup",{project,name,commit});
}

export function swarmPrompt(request: SwarmRequest, options: SwarmOptions) {
  return invoke<SwarmResult>("swarm_prompt", { request, options });
}

export function swarmControl(turnId: string, action: SwarmAction) {
  return invoke<void>("swarm_control", { turnId, action });
}

export const pluginCompress = (project:string, agent:string, text:string, turnId?:string) =>
  invoke<PluginCompression|null>("plugin_compress", {project,agent,text,turnId});

import type { PluginServiceStatus, PluginRetentionReview } from "../../../types/git";
export const pluginRetention = (project: string, days: number, confirmed?: PluginRetentionReview) =>
  invoke<PluginRetentionReview>("plugin_retention", { project, days, confirmed });
export const pluginService = (id:string, port:number, action:"start"|"stop"|"restart"|"status"|"credential"|"trash",secret?:string) =>
  invoke<PluginServiceStatus>("plugin_service",{id,port,action,secret});
export const pluginsList = () => invoke<ManagedPlugin[]>("plugins_list");
export const pluginCancel = () => invoke<void>("plugin_cancel");
export const pluginPreview = (source: string) => invoke<PluginPreview>("plugin_preview", { source });
export const pluginInstall = ({source, revision}: PluginPreview, selected: string[]) =>
  invoke<ManagedPlugin[]>("plugin_install", {source, revision, selected});
export const pluginChange = (id: string, action: "save" | "rollback" | "remove", config?: PluginConfig) =>
  invoke<ManagedPlugin[]>("plugin_change", {id, action, config});
export const pluginMemory = (project: string, agent: string, action: "recall" | "capture" | "tools" | "files", text: string, turnId?: string) =>
  invoke<string>("plugin_memory", {project, agent, action, text, turnId}).catch(error => {
    console.warn("Plugin memory unavailable", error);
    return "";
  });
export const pluginContext = (project: string, agent: string, text: string, sessionStart = false) =>
  invoke<string>("plugin_context", {project, agent, text, sessionStart}).catch(error => {
    console.warn("Plugin context unavailable", error);
    return "";
  });

import type {
  AgentCliAuth,
  AgentCliStatus,
  AgentModelGroup,
  CatalogGroupPayload,
  ModelDates,
  SessionModelCatalog,
  AgentSettings,
  AiSettings,
  AiPrompts,
  EditorSettings,
  Project,
  AppRelease,
  AppSettings,
  SettingsBackupRequest,
  ChatSettings,
  ChatTitleRequest,
  ProjectGroup,
  CodeRunnerSettings,
  LinkTarget,
  BatchProgress,
  BranchDeletion,
  BulkStashResult,
  CliOpen,
  ClipboardFilePaths,
  CommitDiff,
  FileCommit,
  VaultChange,
  VaultHit,
  VaultRun,
  VaultRunText,
  VaultUndoResult,
  CommitRequest,
  CommitVerbosity,
  DirEntry,
  DirSearch,
  DirtyChoice,
  FileChange,
  FilePatch,
  GeneratedCommit,
  GithubGists,
  GithubRepos,
  GistPublishOptions,
  GitSettings,
  GithubSyncAuth,
  GoBackPreview,
  LastCommit,
  CreatedPullRequest,
  CreatePullRequestRequest,
  MergePullRequestRequest,
  McpDiscovery,
  PublishOptions,
  PullRequestCounts,
  PullRequestDetail,
  PullRequestFilter,
  GithubIssueList,
  PullRequestList,
  PullRequestListState,
  PullRequestReviewEvent,
  UpdatePullRequestRequest,
  RepoBranch,
  RepoDiff,
  RepoGraph,
  RepoSearchResult,
  RepoStatus,
  StashEntry,
  StashFile,
  StashFileView,
  StashKeepSource,
  StashPatch,
  TreeNode,
  UndoSummary,
} from "../../../types/git";
import type { EditorId } from "./editors";

export function appVersion() {
  return getVersion();
}

export function appRelease() {
  return invoke<AppRelease>("app_release");
}

export function standaloneDocument(path: string, change?: { previous: string; mtimeMs: number; text: string }) {
  return invoke<import("../../../types/git").StandaloneDocument>("standalone_document", { path, change });
}

export function takeCliOpen() {
  return invoke<CliOpen[]>("take_cli_open");
}

export function gitAvailable() {
  return invoke<boolean>("git_available");
}

export function explorerIgnoreMarks(project: string, entries: ExplorerIgnoreEntry[], alwaysIgnore: string) {
  return invoke<ExplorerIgnoreMark[]>("explorer_ignore_marks", { project, entries, alwaysIgnore });
}

export function suggestionIgnored(request: SuggestionIgnoreRequest) {
  return invoke<boolean>("suggestion_ignored", { ...request });
}

export function githubSyncAuth() {
  return invoke<GithubSyncAuth>("github_sync_auth");
}

export function setGithubSyncToken(token: string | null) {
  return invoke<GithubSyncAuth>("set_github_sync_token", { token });
}

export function gitSettings() {
  return invoke<GitSettings>("git_settings");
}

export function saveGitSettings(settings: {
  name: string;
  email: string;
  defaultBranch: string;
  autocrlf: string;
}) {
  return invoke<void>("save_git_settings", settings);
}

export function gitSignIn(username: string) {
  return invoke<GitSettings>("git_sign_in", { username });
}

export function gitSignOut(account: string) {
  return invoke<GitSettings>("git_sign_out", { account });
}

export function gitCancelSignIn() {
  return invoke<void>("git_cancel_sign_in");
}

export function appSettings() {
  return invoke<AppSettings>("app_settings");
}


export function saveAppSettings(settings: {
  settingsFolder: string;
  fontZoom: number;
  baseFontSize: number;
  theme: string;
  colorMode: "dark" | "light" | "system";
  toolbarLabels: boolean;
  folderColorBackground: boolean;
  folderColorBackgroundUnique: boolean;
  folderFontColor: boolean;
  folderFontColorUnique: boolean;
  folderIndicator: boolean;
  projectsRowHeight: number;
  projectsPadding: number;
  projectsBottomPadding: number;
  projectsTextSize: number;
  explorerRowHeight: number;
  explorerPadding: number;
  explorerTextSize: number;
  searchRowHeight: number;
  searchSpacing: number;
  searchTextSize: number;
  skillsRowHeight: number;
  skillsHeaderSize: number;
  skillsDescriptionSize: number;
  terminalFontSize: number;
  terminalLineHeight: number;
  statusBarTextSize: number;
  statusBarGroupGap: number;
  statusBarTaskGap: number;
  chatTextSize: number;
  chatLineHeight: number;
  chatMessageGap: number;
  chatWidth: number;
  selectedPrompt: number | null;
  prompts: AiPrompts;
}) {
  return invoke<AppSettings>("save_app_settings", settings);
}


export function backupSettingsNow(request: SettingsBackupRequest) {
  return invoke<string>("backup_settings_now", { ...request });
}

export function previewAppSettings(settingsFolder: string) {
  return invoke<AppSettings>("preview_app_settings", { settingsFolder });
}

export function appExecutable() {
  return invoke<string>("app_executable");
}

export function themeCss() {
  return invoke<string>("theme_css");
}

export function resolveProjectIdentity(request: import("../../../types/git").ProjectIdentityRequest) {
  return invoke<import("../../../types/git").ProjectIdentity>("resolve_project_identity", { ...request });
}

export function bindProjectIdentity(path: string, id: string, previous: string | null) {
  return invoke<void>("bind_project_identity", { path, id, previous });
}

export function codeProgress(turnId: string) {
  return invoke<import("../../../types/git").CodeProgress[]>("code_progress", { turnId });
}

export function codeDecide(turnId: string, id: string, request: string, allow: boolean) {
  return invoke<void>("code_decide", { turnId, id, request, allow });
}

export function codeGraphStatus(project: string) {
  return invoke<import("../../../types/git").CodeGraphStatus>("code_graph_status", { project });
}

export function rebuildCodeGraph(project: string) {
  return invoke<void>("rebuild_code_graph", { project });
}

export function setCodeGraph(enabled: boolean) {
  return invoke<void>("set_code_graph", { enabled });
}

export function setCodeMode(mode: "off" | "readOnly" | "full") {
  return invoke<void>("set_code_mode", { mode });
}

export function patchAppSettings(patch: AppSettingsPatch & {
  fontZoom?: number;
  commitVerbosity?: CommitVerbosity;
  selectedPrompt?: number;
  clearSelectedPrompt?: boolean;
  projects?: Project[];
  projectGroups?: ProjectGroup[];
  editor?: EditorSettings;
  codeRunner?: CodeRunnerSettings;
  agents?: AgentSettings;
  agentBaseline?: AgentSettings;
  removedRepos?: string[];
  lastOpenedRepo?: string;
  keybindings?: Record<string, string>;
  singleProjectOpen?: boolean;
  iconOnlyTabs?: boolean;
  showIconNamesOnHover?: boolean;
  backupTimeZone?: string;
  defaultProjectsFolder?: string;
  linkTarget?: LinkTarget;
  browserZoom?: number;
  devtoolsZoom?: number;
  chat?: ChatSettings;
  aiChat?: import("../../../types/git").AiChatSettings;
}) {
  return invoke<void>("patch_app_settings", { patch });
}

/** Per-machine UI state from `~/.ce-ade/state/workspace-state.json`. Empty when the file is missing. */
export function workspaceState() {
  return invoke<Record<string, unknown>>("workspace_state");
}

export function saveWorkspaceState(state: Record<string, unknown>) {
  return invoke<void>("save_workspace_state", { state });
}

export function aiSettings() {
  return invoke<AiSettings>("ai_settings");
}

export function saveAiSettings(settings: { agent: string; prompts: AiPrompts }) {
  return invoke<void>("save_ai_settings", settings);
}

export function gatewayModelDates(ids: string[]) {
  return invoke<Record<string, ModelDates>>("gateway_model_dates", { ids });
}

export function modelsDevCatalog(refresh = false) {
  return invoke<unknown>("models_dev_catalog", { refresh });
}

export async function listAgentModels(refresh = false): Promise<AgentModelGroup[]> {
  const groups = await invoke<CatalogGroupPayload[]>("list_agent_models", { refresh });
  return groups.map(group => ({
    agent: group.agent,
    models: group.models.map(row => ({
      ...row,
      inputPerMillion: row.inputPerMillion ?? Number.NaN,
      outputPerMillion: row.outputPerMillion ?? Number.NaN,
    })),
  }));
}

let pendingAdvertisedModels: Promise<SessionModelCatalog[]> | null = null;

export function agentAdvertisedModels() {
  return pendingAdvertisedModels ??= invoke<SessionModelCatalog[]>("agent_advertised_models")
    .finally(() => { pendingAdvertisedModels = null; });
}

/** Starts the agent in a temp folder and returns the models it advertises. Takes seconds; npx adapters can take longer. */
export function probeAgentModels(agent: string) {
  return invoke<SessionModelCatalog>("probe_agent_models", { agent });
}

export function agentCliVersions(refresh = false, offline = false) {
  return invoke<AgentCliStatus[]>("agent_cli_versions", { refresh, offline });
}

export function agentCliAuth(agent: string) {
  return invoke<AgentCliAuth>("agent_cli_auth", { agent });
}

/** Opens a native terminal to review and optionally run a CLI update. */
export function updateAgentCli(agent: string) {
  return invoke<void>("update_agent_cli", { agent });
}

export function discoverRepos(root: string) {
  return invoke<TreeNode>("discover_repos", { root });
}

export function discoverMcpServers() {
  return invoke<McpDiscovery>("discover_mcp_servers");
}

export function repoStatuses(paths: string[], fetchRemote = false) {
  return invoke<RepoStatus[]>("repo_statuses", { paths, fetch: fetchRemote });
}

export function reviewFiles(path: string) {
  return invoke<import("../../../types/git").ReviewEntry[]>("review_files", { path });
}

export function reviewPair(repo: string, file: import("../../../types/git").ReviewEntry) {
  const { scope, path, previousPath, status } = file;
  return invoke<import("../../../types/git").ReviewPair>("review_pair", { repo, scope, path, previousPath, status });
}

export function repoDiff(path: string) {
  return invoke<RepoDiff>("repo_diff", { path });
}

export function fileDiff(path: string, file: FileChange) {
  return invoke<FilePatch>("file_diff", { path, file });
}

export function listBranches(repo: string) {
  return invoke<RepoBranch[]>("list_branches", { repo });
}

export function checkoutBranch(repo: string, name: string) {
  return invoke<void>("checkout_branch", { repo, name });
}

export function createBranch(repo: string, name: string) {
  return invoke<void>("create_branch", { repo, name });
}

export function deleteBranch(repo: string, name: string, force: boolean, remote: boolean) {
  return invoke<BranchDeletion>("delete_branch", { repo, name, force, remote });
}

export function repoGraph(path: string, limit: number) {
  return invoke<RepoGraph>("repo_graph", { path, limit });
}

/** Brings the vault's local search index up to date. `paths` are the changed files; leave them out to check the whole vault. */
export function vaultIndexUpdate(root: string, paths: string[] | null) {
  return invoke<number>("vault_index_update", { root, paths });
}

export function vaultSearch(root: string, query: string, current: string | null, limit = 50) {
  return invoke<VaultHit[]>("vault_search", { root, query, current, limit });
}

/** Remembers the vault's notes before an AI run, so its changes can be undone. */
export function vaultRunBegin(root: string, id: string, label: string, chat: string | null) {
  return invoke<void>("vault_run_begin", { root, id, label, chat });
}

/** Records what changed since the run began. Null when no run with this ID was started. */
export function vaultRunFinish(root: string, id: string, late: boolean) {
  return invoke<VaultRun | null>("vault_run_finish", { root, id, late });
}

/** Marks notes you saved while a run is going, so undoing the run keeps them. */
export function vaultRunMark(root: string, paths: string[]) {
  return invoke<void>("vault_run_mark", { root, paths });
}

/** Undoes a whole run, or only `paths`. A note that changed since the run is left alone. */
export function vaultRunUndo(root: string, id: string, paths: string[] | null = null) {
  return invoke<VaultUndoResult>("vault_run_undo", { root, id, paths });
}

/** Newest first. */
export function vaultRunList(root: string) {
  return invoke<VaultRun[]>("vault_run_list", { root });
}

export function vaultRunText(root: string, id: string, path: string) {
  return invoke<VaultRunText>("vault_run_text", { root, id, path });
}

/** Writes a batch of notes as one undoable run. All notes are checked before any is written. */
export function vaultRunApply(root: string, id: string, label: string, changes: VaultChange[]) {
  return invoke<VaultRun>("vault_run_apply", { root, id, label, changes });
}

/** One reply for writing in a note, without a chat or tools. */
export function knowledgeComplete(request: { root: string; turnId: string; agent: string; model: string | null; prompt: string; timeoutSecs: number }) {
  return invoke<string>("knowledge_complete", request);
}

export function knowledgeCancel(request: { root: string; agent: string; turnId: string }) {
  return invoke<void>("knowledge_cancel", request);
}

/** Commits that changed one file, newest first. `file` is absolute. Empty outside a repository. */
export function fileHistory(file: string, limit: number) {
  return invoke<FileCommit[]>("file_history", { file, limit });
}

export function fileCommitPatch(file: string, commit: FileCommit) {
  return invoke<string>("file_commit_patch", { file, hash: commit.hash, path: commit.path });
}

export function commitDiff(path: string, hash: string) {
  return invoke<CommitDiff>("commit_diff", { path, hash });
}

export function searchRepos(request: {
  paths: string[];
  query: string;
  matchCase: boolean;
  regex: boolean;
  wholeWord: boolean;
  glob: string;
}) {
  return invoke<RepoSearchResult[]>("search_repos", request);
}

export function generateChatTitle(input: ChatTitleRequest) {
  return invoke<string>("generate_chat_title", { ...input });
}

export function generateCommitMessage(path: string, prompt: string) {
  return invoke<GeneratedCommit>("generate_commit_message", { path, prompt });
}

export function batchPull(paths: string[]) {
  return invoke<BatchProgress[]>("batch_pull", { paths });
}

export function batchPush(paths: string[]) {
  return invoke<BatchProgress[]>("batch_push", { paths });
}

export function publishRepo(path: string, options: PublishOptions) {
  return invoke<void>("publish_repo", { path, options });
}

export function publishGist(path: string, options: GistPublishOptions) {
  return invoke<void>("publish_gist", { path, options });
}

export function batchCommit(commits: CommitRequest[]) {
  return invoke<BatchProgress[]>("batch_commit", { commits });
}

export type FolderEditor = EditorId;

export function openInEditor(path: string, editor: FolderEditor = "default") {
  return invoke<void>("open_in_editor", { path, editor });
}

export function openMergeInEditor(path: string, editor: FolderEditor = "default") {
  return invoke<void>("open_merge_in_editor", { path, editor });
}

export function finishMerge(path: string) {
  return invoke<string>("finish_merge", { path });
}

export function abortMerge(path: string) {
  return invoke<string>("abort_merge", { path });
}

export function revealInExplorer(path: string, options?: RevealInExplorerOptions) {
  return invoke<void>("reveal_in_explorer", { path, openFolder: options?.openFolder });
}

export function copyFilePaths(paths: ClipboardFilePaths) {
  return invoke<void>("copy_file_paths", { paths });
}

export function clipboardFilePaths() {
  return invoke<ClipboardFilePaths>("clipboard_file_paths");
}

export function listDirectory(repo: string, path: string) {
  return invoke<DirEntry[]>("list_directory", { repo, path });
}

export function searchDirectory(repo: string, query: string) {
  return invoke<DirSearch>("search_directory", { repo, query });
}

export function openInTerminal(path: string, command?: "gh auth login") {
  return invoke<void>("open_in_terminal", { path, command: command ?? null });
}

export function initRepo(path: string) {
  return invoke<void>("init_repo", { path });
}

export function createProject(parent: string, name: string) {
  return invoke<string>("create_project", { parent, name });
}

export function cloneRepo(url: string, path: string) {
  return invoke<void>("clone_repo", { url, path });
}

export function listGithubRepos(account: string) {
  return invoke<GithubRepos>("list_github_repos", { account });
}

export function listGithubGists(account: string) {
  return invoke<GithubGists>("list_github_gists", { account });
}

export function listGithubIssues(path: string) {
  return invoke<GithubIssueList>("list_github_issues", { path });
}

export function listPullRequests(path: string, state: PullRequestListState, filter: PullRequestFilter) {
  return invoke<PullRequestList>("list_pull_requests", { path, state, filter });
}

export function pullRequestDetail(path: string, number: number) {
  return invoke<PullRequestDetail>("pull_request_detail", { path, number });
}

export function pullRequestCounts(paths: string[]) {
  return invoke<PullRequestCounts[]>("pull_request_counts", { paths });
}

export function createPullRequest(path: string, request: CreatePullRequestRequest) {
  return invoke<CreatedPullRequest>("create_pull_request", { path, request });
}

export function mergePullRequest(path: string, request: MergePullRequestRequest) {
  return invoke<string>("merge_pull_request", { path, request });
}

export function reviewPullRequest(path: string, number: number, event: PullRequestReviewEvent, body: string) {
  return invoke<string>("review_pull_request", { path, number, event, body });
}

export function commentPullRequest(path: string, number: number, body: string) {
  return invoke<string>("comment_pull_request", { path, number, body });
}

export function updatePullRequest(path: string, request: UpdatePullRequestRequest) {
  return invoke<string>("update_pull_request", { path, request });
}

export function setPullRequestDraft(path: string, number: number, draft: boolean) {
  return invoke<string>("set_pull_request_draft", { path, number, draft });
}

export function checkoutPullRequest(path: string, number: number) {
  return invoke<string>("checkout_pull_request", { path, number });
}

export function generatePullRequestDescription(path: string, base: string, prompt: string) {
  return invoke<GeneratedCommit>("generate_pull_request_description", { path, base, prompt });
}

export function openGithubUrl(url: string) {
  return invoke<void>("open_github_url", { url });
}

export function deletePath(root: string, path: string) {
  return invoke<void>("delete_path", { root, path });
}

export function deleteFolder(root: string, path: string) {
  return deletePath(root, path);
}

export type IgnoreKind = "file" | "folder" | "extension";
export type ChangeOpenMode = "editor" | "default" | Exclude<EditorId, "default">;

export function listStashes(repo: string) {
  return invoke<StashEntry[]>("list_stashes", { repo });
}

export function stashPaths(repo: string, paths: string[], message: string) {
  return invoke<void>("stash_paths", { repo, paths, message });
}

export function showStash(repo: string, id: string) {
  return invoke<StashPatch>("show_stash", { repo, id });
}

export function applyStash(repo: string, id: string, pop: boolean) {
  return invoke<void>("apply_stash", { repo, id, pop });
}

export function dropStash(repo: string, id: string) {
  return invoke<void>("drop_stash", { repo, id });
}

export function stashFiles(repo: string, id: string) {
  return invoke<StashFile[]>("stash_files", { repo, id });
}

export function stashFileSides(repo: string, id: string, path: string) {
  return invoke<StashFileView>("stash_file_sides", { repo, id, path });
}

export function keepStashFile(repo: string, id: string, path: string, source: StashKeepSource) {
  return invoke<void>("keep_stash_file", { repo, id, path, source });
}

export function discardChange(repo: string, path: string) {
  return invoke<void>("discard_change", { repo, path });
}

export function discardChanges(repo: string, paths: string[]) {
  return invoke<void>("discard_changes", { repo, paths });
}

export function restoreCommit(repo: string, hash: string, paths: string[] | null) {
  return invoke<void>("restore_commit", { repo, hash, paths });
}

export function restoreAllStashes(repo: string) {
  return invoke<BulkStashResult>("restore_all_stashes", { repo });
}

export function dropAllStashes(repo: string) {
  return invoke<BulkStashResult>("drop_all_stashes", { repo });
}

export function lastCommit(repo: string) {
  return invoke<LastCommit | null>("last_commit", { repo });
}

export function goBackPreview(repo: string, hash: string) {
  return invoke<GoBackPreview>("go_back_preview", { repo, hash });
}

export function goToCommit(repo: string, hash: string, dirty: DirtyChoice | null, updateRemote = false) {
  return invoke<string>("go_to_commit", { repo, hash, dirty, updateRemote });
}

export function matchRemote(repo: string, dirty: DirtyChoice | null) {
  return invoke<string>("match_remote", { repo, dirty });
}

export function uncommitLast(repo: string) {
  return invoke<string>("uncommit_last", { repo });
}

export function amendCommit(repo: string, message: string) {
  return invoke<string>("amend_commit", { repo, message });
}

export function branchFromCommit(repo: string, name: string, hash: string) {
  return invoke<string>("branch_from_commit", { repo, name, hash });
}

export function cherryPick(repo: string, hash: string) {
  return invoke<string>("cherry_pick", { repo, hash });
}

export function lastUndo(repo: string) {
  return invoke<UndoSummary | null>("last_undo", { repo });
}

export function undoLastAction(repo: string) {
  return invoke<string>("undo_last_action", { repo });
}

export function ignoreChange(repo: string, kind: IgnoreKind, path: string) {
  return invoke<void>("ignore_change", { repo, kind, path });
}

export function revealChange(repo: string, path: string) {
  return invoke<void>("reveal_change", { repo, path });
}

export function openChange(repo: string, path: string, mode: ChangeOpenMode) {
  return invoke<void>("open_change", { repo, path, mode });
}

import type { BrowserCapabilities, BrowserClearTarget, BrowserReference, BrowserSurfaceLayout } from "../../../types/git";

export function browserReference(label: string, url: string) {
  return invoke<BrowserReference>("browser_reference", { label, url });
}

export function browserClearData(label: string, target: BrowserClearTarget, url: string) {
  return invoke<void>("browser_clear_data", { label, target, url });
}

export function browserCapabilities(label?: string) {
  return invoke<BrowserCapabilities>("browser_devtools_capabilities", { label });
}
export function browserDebugPreference(enabled: boolean) {
  return invoke<boolean>("browser_debug_preference", { enabled });
}
export function browserInspector(label: string, open: boolean) {
  return invoke<void>(open ? "browser_devtools_open" : "browser_devtools_close", { label });
}
export function browserWindow(request: import("../../../types/git").BrowserWindowRequest) {
  return invoke<boolean>("browser_window", request);
}

export function browserSurfaceLayout(label: string, layout: BrowserSurfaceLayout) {
  return invoke<void>("browser_surface_layout", { label, layout });
}


export function deleteAgentSession(target: import("../../../types/git").DeleteAgentSession) {
  return invoke<void>("agent_session_delete", { ...target });
}

export function agentTranscripts(project: string, exportAgents: string[] = [], record?: string, model?: string, destination?: string, remove?: string, running?: boolean, parentId?: string) {
  return invoke<import("../../../types/git").PortableTranscript[]>("agent_transcripts", { project, exportAgents, record, model, destination, remove, running, parentId });
}


export function savedChats(project: string, localRecords: [string, string][], exportAgents: string[] = [], projectTree = false) {
  return invoke<import("../../../types/git").PortableTranscript[]>("agent_transcripts", { project, exportAgents, localRecords, projectTree });
}

export function summarizeSavedChat(input: import("../../../types/git").SavedChatSummaryRequest) {
  return invoke<string>("summarize_saved_chat", { ...input });
}

export function transcriptSettings(auto?: boolean, moveHistory?: boolean, destination?: string, contextChars?: number) {
  return invoke<import("../../../types/git").TranscriptSettings>("transcript_settings", { auto, moveHistory, destination, contextChars });
}

export function migrationStatus(choice?: string, token?: string) {
  return invoke<import("../../../types/git").MigrationStatus>("migration_status", { choice, token });
}

type ModeOp = import("../../../types/git").ChatModeOperation;
type ModeProjects = import("../../../types/git").ChatProject[];

export function chatModeRequest<T extends ModeOp>(folder: string, operation: T) {
  return invoke<T["kind"] extends "open" ? {
    projects: ModeProjects;
    state: import("../../../types/git").ChatModeState | null;
  } : T["kind"] extends "createProject" | "renameProject" ? ModeProjects
    : T["kind"] extends "files" | "pasteFiles" | "searchChats" ? string[]
    : T["kind"] extends "readFile" | "previewImage" | "importFile" | "fileDirectory" | "projectDirectory" | "sharedDirectory" ? string : void>("chat_mode", { folder, operation });
}
import type { ComponentSelection, WindowSelection } from "../../../types/git";

export function pickWindowElement(full: boolean) {
  return invoke<WindowSelection | null>("pick_window_element", { full });
}

export function pickDevComponent(project: string) {
  return invoke<ComponentSelection | null>("pick_dev_component", { project });
}

export function graphPanel(project:string, request:import("../../../types/git").GraphRequest) {
  return invoke<import("../../../types/git").GraphReply>("code_graph_panel",{project,request});
}
export function refreshCodeGraph(project:string){return invoke<void>("refresh_code_graph",{project});}
