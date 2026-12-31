export type DevPairLaunch = { role: "controller" | "agent"; key: string };

export type WorkspaceHostSettings = {
  name: string; origin: string; projects: string[]; edit: boolean; files: "none" | "read" | "write";
  execution: { tasks: string[]; terminal: boolean };
  git: { commit: boolean; merge: boolean; publish: boolean; sync?: boolean; discard?: boolean };
};
export type WorkspaceHostRequest =
  | { action: "status" | "stop" | "cancelInvitation" }
  | { action: "start"; settings: WorkspaceHostSettings; enrollment?: string }
  | { action: "revoke"; device: string }
  | { action: "login"; enabled: boolean }
  | { action: "invite"; projects: string[]; workspaces: string[]; allow: string[] };
export type WorkspaceHostStatus = {
  id: string; running: boolean; ready: boolean; status: string; error?: string; login: boolean;
  settings?: WorkspaceHostSettings; enrolled: boolean; token?: string; invitationPending?: boolean;
  workspaces: { id: string; name: string; project: string }[];
  devices: { id: string; name: string; online: boolean; authorized: boolean; access: string }[];
};

export type RunawayCombo = { model: string; thinking: string };
export type RunawayProvider = { agent: string; star: number; combos: RunawayCombo[] };
export type RunawayTarget = { path: string; projectId?: string };
export type RunawayGoal = { id: string; text: string; targets: RunawayTarget[] };
export type RunawayConfig = { providers: RunawayProvider[]; goals: RunawayGoal[] };
export type RunawayTask = {
  id: string; path: string; goal: string; title: string; criteria: string; reason: string;
  after: string[]; priority: number; combo: number; attempts: number; state: string;
  evidence: string; review: string; agent: string; selection: RunawayCombo;
  turn: string; files: string[];
  assignments: {turn:string; role:string; agent:string; selection:RunawayCombo}[];
};
export type RunawayRun = {
  id: string; revision: number; config: RunawayConfig; index: number;
  phase: string; note: string; tasks: RunawayTask[]; handoffs: string[];
  disabled: string[]; started: number; elapsed: number; since: number;
  remaining: number | null; version: number;
  requests: Array<import("./agents").AgentQuestionRequest | {turnId:string; requestId:string; prompt:string; call:unknown}>;
};
export type RunawayCommand = "start" | "snapshot" | "pause" | "resume" | "stop" | "add" | "exit";
export type ProcessUsage = {
  pid: number;
  name: string;
  cpuPercent: number | null;
  parentPid: number | null;
  owner: string | null;
  idleSeconds: number | null;
  residentBytes: number | null;
};

export type QuotaWindow = {
  id: string;
  label: string;
  usedPercent: number | null;
  used: number | null;
  limit: number | null;
  unlimited: boolean;
  unit: string | null;
  windowMinutes: number | null;
  resetsAt: number | null;
};

export type ProviderUsage = {
  status: "ok" | "unsupported" | "unauthenticated" | "unavailable" | "failed";
  plan: string | null;
  credits: string | null;
  measuredAt: number;
  source: string;
  windows: QuotaWindow[];
  todayTokens: number | null;
  recentTokens: number | null;
};

export type NativeUsage = {
  pid: number;
  debug: boolean;
  systemCpuPercent: number | null;
  systemMemoryUsed: number | null;
  systemMemoryTotal: number | null;
  appGpuPercent: number | null;
  systemGpuPercent: number | null;
  gpuNote: string;
  gpuDisabledByEnvironment: boolean;
  processes: ProcessUsage[];
  note: string;
};

export type WindowActivity = { busy: boolean; unsavedDraft: boolean; lastWorkspace: boolean };
export type StopProjectRuntime = { project: string };
export type ConversationKey =
  | { kind: "agent"; project: string; agent: string; session: string }
  | { kind: "chat"; folder: string | null; id: string };
export type WriterAction = "open" | "take" | "release";
export type SettingsWindowLabel = `settings-${string}`;
export type ModesWindowLabel = `modes-${string}`;
export type WindowMode = "agent" | "chat" | "dashboard";
export type TreeNodeKind = "folder" | "repo";

export interface TreeNode {
  name: string;
  path: string;
  kind: TreeNodeKind;
  children: TreeNode[];
}

export type DirKind = "file" | "folder";

export interface ExplorerIgnoreEntry {
  path: string;
  folder: boolean;
}


export interface ExplorerIgnoreMark {
  path: string;
  agent: boolean;
  suggestion: boolean;
}

export type ClipboardFilePaths = string[];

export interface DirEntry {
  name: string;
  relativePath: string;
  kind: DirKind;
}

export interface DirSearch {
  entries: DirEntry[];
  truncated: boolean;
}

export interface RepoStatus {
  path: string;
  name: string;
  branch: string;
  /** Local branches, including the current branch. */
  branchCount: number;
  detached: boolean;
  upstream: string | null;
  /** True when origin is GitHub or a GitHub gist, false for another host, null when origin is missing. */
  github: boolean | null;
  /** True when origin is a GitHub gist. */
  gist: boolean;
  ahead: number;
  behind: number;
  dirty: boolean;
  staged: number;
  unstaged: number;
  untracked: number;
  defaultBranch: string | null;
  hasCommits: boolean;
  error: string | null;
}

export type BranchKind = "local" | "remote";

export interface RepoBranch {
  name: string;
  kind: BranchKind;
  current: boolean;
  /** Upstream of a local branch, such as `origin/main`. */
  upstream: string | null;
}

export interface BranchDeletion {
  /** The local branch has unmerged commits, so nothing was deleted. Retry with `force`. */
  unmerged: boolean;
  remoteDeleted: boolean;
}

export interface CheckoutChange extends FileChange {
  additions: number | null;
  deletions: number | null;
}

export type LinkedWorktreeNames = Record<string, string>;

export type ProjectGitAccess = "notRepository" | "localOnly" | "withRemote";

export interface WorktreeCheckout {
  path: string;
  branch: string;
  head: string;
  main: boolean;
  locked: string | null;
  prunable: string | null;
  external: boolean;
  missing: boolean;
}

export interface FileChange {
  path: string;
  previousPath?: string | null;
  status: string;
  staged: boolean;
}

export interface StashEntry {
  id: string;
  message: string;
  committedAt: number;
  pull: boolean;
}

export interface StashPatch {
  id: string;
  message: string;
  patch: string;
  truncated: boolean;
}

export interface BulkStashResult {
  done: number;
  skipped: number;
  /** The stash that stopped the run, when one did. */
  failedId: string | null;
  error: string | null;
}

/** What to do with uncommitted work before the branch moves. */
export type DirtyChoice = "stash" | "discard";

export interface UndoSummary {
  action: string;
  label: string;
  createdAt: number;
}

export interface LastCommit {
  hash: string;
  message: string;
  /** A remote branch already has this commit, so changing it needs a force push. */
  pushed: boolean;
  /** It has exactly one parent. */
  canUncommit: boolean;
}

/** A commit that leaves the branch when it goes back to an older commit. */
export interface DroppedCommit {
  hash: string;
  subject: string;
  /** The branch's upstream has it, so Pull brings it back unless the upstream moves too. */
  onRemote: boolean;
}

/** What going back to a commit would do, shown before anything changes. */
export interface GoBackPreview {
  target: string;
  /** `null` when HEAD is detached. */
  branch: string | null;
  isHead: boolean;
  /** The target is already part of this branch's history. */
  onBranch: boolean;
  /** Newest first. Capped, so `droppedTotal` can be larger. */
  dropped: DroppedCommit[];
  droppedTotal: number;
  upstream: string | null;
  /** How many dropped commits are on the upstream. */
  onRemote: number;
}

export interface StashFile {
  path: string;
  previousPath?: string | null;
  status: string;
}

export interface StashFileView {
  path: string;
  remoteRef: string;
  onRemote: boolean;
  remoteText: string;
  remoteMissing: boolean;
  remoteTruncated: boolean;
  remoteBinary: boolean;
  stashText: string;
  stashMissing: boolean;
  stashTruncated: boolean;
  stashBinary: boolean;
}

export type StashKeepSource = "remote" | "stash";

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface RepoSearchResult {
  path: string;
  name: string;
  matches: SearchMatch[];
  truncated: boolean;
  error: string | null;
}

export interface RepoDiff {
  files: FileChange[];
  patch: string;
  truncated: boolean;
}

export interface FilePatch {
  path: string;
  patch: string;
  truncated: boolean;
}

export type BatchAction = "pull" | "push" | "commit" | "publish" | "pull-request";

export type RepoVisibility = "private" | "public" | "internal";

export interface PublishOptions {
  name: string;
  description: string;
  visibility: RepoVisibility;
  homepage: string;
}

export interface GistPublishOptions {
  description: string;
  secret: boolean;
}

export type PublishRequest =
  | { kind: "repository"; options: PublishOptions }
  | { kind: "gist"; options: GistPublishOptions };
export type BatchStatus = "running" | "ok" | "skipped" | "failed" | "conflict";

export interface BatchProgress {
  repo: string;
  path: string;
  action: BatchAction;
  status: BatchStatus;
  message: string;
}

export interface CommitRequest {
  path: string;
  message: string;
}

export type CommitVerbosity = "quick" | "descriptive";

export interface ChatTitleRequest {
  project: string;
  agent: string;
  model: string | null;
  request: string;
  outcome: string | null;
}

export interface GeneratedCommit {
  subject: string;
  description: string;
}

export type ThinkingMode = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface OpenAiModel {
  id: string;
  created: number;
  price: string;
}

/** One provider offer for a canonical models.dev model. Prices are USD per million tokens. */
export interface ModelsDevOffer {
  provider: string;
  providerName: string;
  modelId: string;
  inputPrice: number | null;
  outputPrice: number | null;
}

/** A canonical models.dev model, merged with provider offers. */
export interface ModelsDevModel {
  id: string;
  name: string;
  description: string;
  family: string | null;
  labId: string;
  lab: string;
  providers: number;
  context: number | null;
  outputLimit: number | null;
  input: string[];
  reasoning: boolean | null;
  toolCall: boolean | null;
  structured: boolean | null;
  temperature: boolean | null;
  openWeights: boolean;
  weightsUrl: string | null;
  inputPrice: number | null;
  outputPrice: number | null;
  releaseDate: string | null;
  lastUpdated: string | null;
  offers: ModelsDevOffer[];
}

export interface ModelsDevCatalog {
  models: ModelsDevModel[];
}

/** A model from the models.dev catalog. Prices are USD per million tokens. */
export interface ModelDates {
  /** Display-only source for an unversioned family alias. */
  estimatedFrom?: string;
  releaseDate?: string | null;
  lastUpdated?: string | null;
}

interface ModelCapabilities {
  inputModalities?: string[];
  fileInput?: boolean;
  reasoning?: boolean;
  reasoningEfforts?: string[];
}

export interface AgentModelQuote extends ModelDates, ModelCapabilities {
  id: string;
  name: string;
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number;
  cacheWritePerMillion?: number;
}

export type CheapLimits = { model: string | null; thinking: ThinkingMode | null };
export type ActiveCheap = { progress: CheapProgress; questions: import("./agents").AgentQuestionRequest[] };
export type CheapStage = {
  phase: string;
  verification?: string | null;
  model: string | null;
  thinking: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  price: [number, number] | null;
  usage: Record<string, number>;
};
export type CheapProgress = CheapLimits & {
  turnId: string;
  project: string;
  agent: string;
  session: string;
  worker: string | null;
  estimatedTier?: boolean;
  fallback: string | null;
  stages: CheapStage[];
  status: CheapStage["status"] | "interrupted";
  revision: number;
  startedAt: number;
};

export interface CatalogGroupPayload {
  agent: string;
  models: (Omit<AgentModelQuote, "inputPerMillion" | "outputPerMillion"> & {
    inputPerMillion: number | null;
    outputPerMillion: number | null;
  })[];
}

export interface AgentModelGroup {
  agent: string;
  models: AgentModelQuote[];
}

/** A model id a saved agent session advertised. */
export interface AdvertisedModel {
  inputModalities?: string[];
  fast?: boolean;
  id: string;
  name: string;
  /**
   * Thinking levels this model offers. Missing means the provider has not said.
   * An empty list means the model has no thinking control.
   */
  efforts?: ThinkingMode[];
}

/** Models one saved chat reported. Newest chats are first. */
export interface SessionModelCatalog {
  agent: string;
  session: string;
  cwd: string;
  models: AdvertisedModel[];
}

/** `unknown` means ce-ade has no reliable check for that agent; `missing` means the CLI is not on PATH. */
export type AgentAuthState = "signedIn" | "signedOut" | "missing" | "unknown";

/** Sign-in status reported by an agent's own CLI. `loginCommand` is what to run in a terminal to sign in. */
export interface AgentCliAuth {
  agent: string;
  state: AgentAuthState;
  installed: string | null;
  detail: string;
  loginCommand: string | null;
}

/** Installed agent CLI. `latest` is set only when a newer release is published. */
export interface AgentCliStatus {
  agent: string;
  installed: string;
  latest: string | null;
}

export type AiPrompts = [string, string, string];

export interface AiSettings {
  configured: boolean;
  /** Agent that writes commit messages and pull request text. */
  agent: string;
  model: string;
  thinking: ThinkingMode;
  prompts: AiPrompts;
}

export interface GithubRepo {
  name: string;
  url: string;
  description: string;
  private: boolean;
}

export interface GithubRepos {
  accounts: string[];
  account: string;
  repos: GithubRepo[];
  truncated: boolean;
  notice: string | null;
}

export interface GithubGist {
  id: string;
  name: string;
  url: string;
  description: string;
  public: boolean;
  folder: string;
}

export interface GithubGists {
  accounts: string[];
  account: string;
  gists: GithubGist[];
  truncated: boolean;
  notice: string | null;
}

export type PullRequestState = "open" | "closed" | "merged";
export type PullRequestListState = "open" | "closed" | "all";
export type PullRequestFilter = "all" | "mine" | "review_requested";
export type PullRequestReviewDecision = "approved" | "changes_requested" | "review_required";
export type PullRequestCheckState = "success" | "failure" | "pending" | "neutral" | "skipped";
export type PullRequestReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
export type PullRequestMergeMethod = "merge" | "squash" | "rebase";

export interface PullRequestLabel {
  name: string;
  /** Hex color without `#`. */
  color: string;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  draft: boolean;
  author: string;
  head: string;
  base: string;
  /** `owner/name` of the head branch's repository. Empty when the fork was deleted. */
  headRepo: string;
  crossRepo: boolean;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  comments: number;
  reviewDecision: PullRequestReviewDecision | null;
  /** Combined state of all checks, or null when there are none. */
  checks: "success" | "failure" | "pending" | null;
  labels: PullRequestLabel[];
}

export interface GithubIssueList {
  totalCount: number;
  nodes: { number: number; title: string; url: string }[];
}

export interface PullRequestList {
  owner: string;
  repo: string;
  account: string;
  pulls: PullRequestSummary[];
  total: number;
  truncated: boolean;
  /** Set when pull requests cannot be shown, such as a non-GitHub origin or no sign-in. */
  notice: string | null;
}

export interface PullRequestCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
  url: string;
}

export interface PullRequestFile {
  path: string;
  previousPath: string | null;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  /** GitHub sent no patch, for example for a binary or very large file. */
  noPatch: boolean;
}

export interface PullRequestCheck {
  name: string;
  state: PullRequestCheckState;
  description: string;
  url: string | null;
}

export interface PullRequestTimelineItem {
  id: string;
  kind: "comment" | "review";
  author: string;
  body: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed" | null;
  createdAt: string;
  url: string;
}

export interface PullRequestDetail {
  pull: PullRequestSummary;
  body: string;
  /** Null while GitHub is still working out whether the PR can merge. */
  mergeable: boolean | null;
  /** GitHub's `mergeable_state`, such as `clean`, `dirty`, `blocked`, `behind`, or `unstable`. */
  mergeableState: string;
  headSha: string;
  mergedBy: string | null;
  mergedAt: string | null;
  commits: PullRequestCommit[];
  commitsTruncated: boolean;
  files: PullRequestFile[];
  filesTruncated: boolean;
  checks: PullRequestCheck[];
  timeline: PullRequestTimelineItem[];
  account: string;
  viewerIsAuthor: boolean;
  sameRepo: boolean;
  allowMerge: boolean;
  allowSquash: boolean;
  allowRebase: boolean;
  /** The head branch is checked out in this repository. */
  checkedOut: boolean;
}

export interface PullRequestCounts {
  path: string;
  open: number;
  /** Open PR whose head is the checked-out branch. */
  currentBranchPr: number | null;
}

export interface CreatePullRequestRequest {
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

export interface CreatedPullRequest {
  number: number;
  url: string;
  message: string;
}

export interface MergePullRequestRequest {
  number: number;
  method: PullRequestMergeMethod;
  commitTitle: string | null;
  commitMessage: string | null;
  headSha: string;
  deleteBranch: boolean;
}

export interface UpdatePullRequestRequest {
  number: number;
  title?: string;
  body?: string;
  state?: "open" | "closed";
}

export interface GithubSyncAuth {
  enabled: boolean;
  persistent: boolean;
}

export interface GitSettings {
  gitAvailable: boolean;
  credentialManager: boolean;
  helperConfigured: boolean;
  name: string;
  email: string;
  defaultBranch: string;
  autocrlf: string;
  accounts: string[];
  accountsError: string | null;
}

export interface AiCommitDraft {
  path: string;
  name: string;
  message: string;
  description: string;
  error: string | null;
  include: boolean;
}

export interface StandaloneDocument {
  path: string;
  file: import("./workbench").TextFile;
}

export interface CliOpen {
  files: string[];
  folders: string[];
  errors: string[];
  mode: WindowMode | null;
  forwarded: boolean;
}

export interface RevealInExplorerOptions {
  openFolder: boolean;
}

/** A folder opened as a project. `id` stays the same when the project is renamed. */
export interface ProjectIdentity {
  id: string;
  previous: string | null;
}

export interface ProjectIdentityRequest {
  path: string;
  expected?: string;
  replace?: string;
}

export interface Project {
  id: string;
  /** Previous settings ID for windows that have not yet migrated their local selection. */
  legacyId?: string;
  name: string;
  path: string;
  paths: { machineGuid: string; path: string }[];
  localPath: boolean;
  pinned: boolean;
  /** Milliseconds since the Unix epoch. Zero when the project has never been opened. */
  lastOpenedAt: number;
}

/**
 * A named group in the projects sidebar.
 * It only organizes projects inside the app. It is not a folder on disk.
 */
export interface ProjectGroup {
  id: string;
  name: string;
  /** Project ids in the order they were added. A project belongs to at most one group. */
  projectIds: string[];
}

export type EditorLineNumbers = "on" | "off" | "relative";
export type EditorWhitespace = "none" | "boundary" | "selection" | "trailing" | "all";
export type EditorCursorStyle = "line" | "block" | "underline";
export type EditorAutoSave = "off" | "afterDelay" | "onFocusChange";

export interface SuggestionIgnoreRequest {
  project: string;
  /** Omit to check only the project-wide wildcard. */
  relativePath?: string;
  alwaysIgnore?: string;
}

export interface EditorSettings {
  /** Empty uses the app's monospace font. */
  fontFamily: string;
  fontSize: number;
  /** Zero uses 1.6 times the font size. */
  lineHeight: number;
  ligatures: boolean;
  tabSize: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  wrapGlobs: string;
  noWrapGlobs: string;
  completionEnabled: boolean;
  completionAlwaysIgnore: string;
  completionModel: string;
  completionDelay: number;
  completionMultiline: boolean;
  completionTokens: number;
  foldLevels: number[];
  foldSubLevels: boolean;
  minimap: boolean;
  lineNumbers: EditorLineNumbers;
  renderWhitespace: EditorWhitespace;
  stickyScroll: boolean;
  bracketPairs: boolean;
  autoCloseTag: boolean;
  autoRenameTag: boolean;
  autoRenameTagLanguages: string;
  cursorStyle: EditorCursorStyle;
  smoothScrolling: boolean;
  autoSave: EditorAutoSave;
  /** Milliseconds. Used when `autoSave` is `afterDelay`. */
  autoSaveDelay: number;
  formatOnSave: boolean;
  languageServersEnabled: boolean;
  /** Built-in servers missing from a saved list are added back on load. */
  languageServers: LanguageServerConfig[];
}

/** A language server the editor starts over stdio for each project. */
export interface LanguageServerConfig {
  id: string;
  label: string;
  /** Monaco language ids this server handles. */
  languages: string[];
  /** Program and arguments. */
  command: string[];
  enabled: boolean;
}

/** A running language server process. */
export interface LspSession {
  id: number;
  serverId: string;
  command: string;
}

/** Whether a language server program can be found on PATH. */
export interface LspDetection {
  program: string;
  found: boolean;
  path: string | null;
}

export interface LspMessageEvent {
  id: number;
  /** One JSON-RPC message. */
  message: string;
}

export interface LspLogEvent {
  id: number;
  line: string;
}

export interface LspExitEvent {
  id: number;
  code: number | null;
}

export interface LspInitializeInfo {
  capabilities: import("./lsp").LspServerCapabilities;
  serverName: string;
}

export interface LspContentChange {
  range?: import("./lsp").LspRange;
  rangeLength?: number;
  text: string;
}

export interface LspDiagnosticsEvent {
  id: number;
  uri: string;
  diagnostics: import("./lsp").LspDiagnostic[];
}

export interface LspProgressEvent {
  id: number;
  text: string | null;
}

export interface LspApplyEditEvent {
  id: number;
  requestId: string;
  edit: import("./lsp").LspWorkspaceEdit;
}

export interface SwarmRecovery {
  worktree?: { settings: NonNullable<SwarmOptions["worktree"]>; branch: string; base: string } | null;
  coding?: boolean;
  turnId: string;
  brief: string;
  updatedAt: number;
  tasks: { role: string; state: "queued" | "done" | "cancelled" }[];
}

export interface SwarmWorktreeTasks {
  check: string[];
  install: string[];
}

export interface SwarmOptions {
  worktree?: { repo: string; check: string; install?: string; autoMerge: boolean; strategy?: string };
  workerBudget?: number;
  repairs?: { role: string; file: string; goal: string; difficulty: number }[];
  validationAttempt?: number;
  coding?: boolean;
  resumable?: boolean;
  resumeFrom?: string;
  preset: "Economy" | "Balanced" | "Performance" | "Custom";
  limit: number;
  review: boolean;
  models: string[];
  pin: string;
  effort: string;
  budget: number;
  brief: string;
}

export interface ActiveSwarm extends SwarmSnapshot {
  brief: string;
  started: number;
  lead: string | null;
  preset: string;
  budget: number;
}

export interface SwarmSnapshot {
  workerBudget?: number;
  validationAttempt?: number;
  revision: number;
  turnId: string;
  phase: string;
  note: string;
  workers: {
    branch?: { name: string; path: string; base: string; commit: string; diff: string; checks: string[] };
    task: { role: string; file?: string | null; files?: string[]; goal: string; difficulty: number; after: number[] };
    routingReason?: string;
    drafts?: { id:string; file:string; status:string; isNew:boolean; edits:{before:string; after:string}[] }[];
    reviewFor?: number | null;
    draft?: {
      status: string;
      isNew: boolean;
      edits: { before: string; after: string }[];
    } | null;
    id: string;
    state: string;
    result: string;
    model: string | null;
    effort: string | null;
    attempt: number;
    previous: string[];
    reportedModel: string | null;
    reportedEffort: string | null;
  }[];
}

export interface SwarmAction {
  kind: "pause" | "resume" | "finish" | "cancel" | "retry" | "redirect" | "budget" | "workerBudget" | "applyDrafts" | "discard" | "reviseDraft" | "promote";
  selected?: string[];
  revision?: number;
  index?: number;
  text?: string;
}

export type AgentPermissionMode =
  | "read-project-strict"
  | "edit-project-ask"
  | "full-access"
  | "policy";

export interface PluginServiceStatus {
  owned: boolean;
  reachable: boolean;
  port: number;
  message: string;
  runtime: string;
}
export interface PluginManifest {
  events?: string[];
  path: string;
  root: string;
  platform: string;
  name: string;
  version: string;
  capabilities: string[];
  requirements: string[];
  error: string | null;
}
export interface PluginPreview {
  manifests: PluginManifest[];
  id: string;
  source: string;
  revision: string;
  skills: string[];
  detected: string[];
  readme: string;
}
export interface PluginRetentionReview {
  bank: string;
  port: number;
  ids: string[];
}
export interface PluginMemory { port: number; bank: string; recall: boolean; capture: boolean; tools:boolean; files:boolean }
export interface PluginCompression { text:string; elapsedMs:number; saved:number|null }
export interface PluginConfig {
  guidance?: Record<string, "first" | "every">;
  sessionOnly?: boolean;
  serverName: string;
  compress: string[];
  memory: Record<string, PluginMemory>;
  enabled: boolean;
  overrides: Record<string, boolean>;
  manual: boolean;
  startup: boolean;
  mcp: boolean;
  endpoints: Record<string, string>;
}
export interface PluginVersion {
  info: PluginPreview;
  selected: string[];
  installed: number;
  directory: string;
}
export interface ManagedPlugin {
  current: PluginVersion;
  previous: PluginVersion | null;
  config: PluginConfig;
}

export interface CustomAgent {
  name: string;
  label: string;
  argv: string[];
}

export type McpTransport = "stdio" | "http" | "sse";

/** A name/value pair for an MCP environment variable or HTTP header. */
export interface McpPair {
  name: string;
  value: string;
}

/** An MCP server the agent can call. Saved in ce-ade.json and passed to the agent service. */
export interface McpServer {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpTransport;
  /** Executable for a stdio server. */
  command: string;
  args: string[];
  env: McpPair[];
  /** Endpoint for an http or sse server. */
  url: string;
  headers: McpPair[];
}

/** Whether a discovered server's command or local endpoint could be found. */
export type McpAvailability = "found" | "missing" | "remote" | "offline";

/** An MCP server found in another app's config or in a saved project. */
export interface DiscoveredMcpServer {
  name: string;
  source: string;
  sourcePath: string;
  transport: McpTransport;
  command: string;
  args: string[];
  env: McpPair[];
  url: string;
  headers: McpPair[];
  enabled: boolean;
  availability: McpAvailability;
  detail: string;
}

/** Result of scanning this machine and saved projects for MCP servers. */
export interface McpDiscovery {
  servers: DiscoveredMcpServer[];
  scanned: string[];
  notes: string[];
}

/** A short sound the app can play. `none` stays quiet. */
export type AgentSoundId = "none" | "chime" | "bell" | "pop" | "ding" | "soft" | "knock" | "alert";

/** Sound and Windows notification for an agent event. */
export interface AgentAlertRule {
  sound: AgentSoundId;
  /** Show a Windows notification. */
  notify: boolean;
}

/**
 * What ce-ade does when an agent needs approval or a turn ends.
 * An older settings file omits this and gets the defaults.
 */
export interface AgentAlerts {
  /** Stay quiet while this window is focused and that chat is on screen. */
  whenBackground: boolean;
  done: AgentAlertRule;
  approval: AgentAlertRule;
  attention: AgentAlertRule;
  failure: AgentAlertRule;
  cancelled: AgentAlertRule;
}

export interface CodeProgress {
  code: string;
  id: string;
  request: string;
  turnId: string;
  operations: string[];
  started: number;
  live?: boolean;
  finished?: number;
  preview?: {
    recovery?: boolean;
    reconcile?: boolean;
    path?: string;
    before?: string;
    after?: string;
    branch?: string;
    message?: string;
    entries?: { path: string; diff: string }[];
  };
}

export type ParallelChats = "share" | "worktree" | "wait";

export interface AgentPreset {
  name: string;
  provider: string;
  model: string;
  thinking: ThinkingMode | null;
  /** Work mode ID. Omit to keep the current chat mode. */
  mode?: string;
}

export interface AgentSettings {
  presets: AgentPreset[];
  defaultAgent: string;
  permissionMode: AgentPermissionMode;
  /** JSON policy applied when `permissionMode` is `policy`. */
  policyJson: string;
  /**
   * Tool names and command heads that are denied even when the permission mode would allow them.
   * Missing from an older settings file, which then uses the defaults. An empty list means they are all off.
   */
  alwaysAsk: string[];
  /** Zero means no turn timeout. */
  timeoutSecs: number;
  codexIdleSecs?: number;
  cacheChatPages?: boolean;
  suggestWorktreeNames?: boolean;
  /** Leaves running turns to the agent service when ce-ade closes. Missing means true. */
  keepRunning?: boolean;
  worktreeNameModel?: string;
  /** What a chat does while another one edits the same project. Missing means `share`. */
  parallelChats?: ParallelChats;
  /** Default Vercel AI Gateway model for Ask AI on an agent approval. */
  approvalAskModel?: string;
  /** Default thinking level for Ask AI. Empty leaves thinking to the model. */
  approvalAskThinking?: ThinkingMode | "";
  /** Agent name to model id. A missing agent uses the adapter default. */
  models: Record<string, string>;
  /** Agent name to default thinking level. A missing agent uses the adapter default. */
  thinking: Record<string, ThinkingMode>;
  /** Agent name to model ids left out of the composer model picker. */
  hiddenModels: Record<string, string[]>;
  /** Agent name to model id to default thinking level. Wins over `thinking` for that model. */
  modelFast: Record<string, Record<string, boolean>>;
  modelThinking: Record<string, Record<string, ThinkingMode>>;
  alerts: AgentAlerts;
  /**
   * Agents offered in the editor agent menu.
   * `null` means every agent, which is what a settings file saved before this list means.
   */
  enabledAgents: string[] | null;
  /**
   * Agent names in menu order. Empty means the built-in order, which is what a settings file saved before this list means.
   */
  agentOrder: string[];
  /** When a provider runs out of usage, continue the chat on the next enabled provider. Missing means off. */
  autoContinue?: boolean;
  customAgents: CustomAgent[];
  /** MCP servers sent to the agent. */
  mcpServers: McpServer[];
  /** Expose the built-in computer use MCP server (`ce-ade-computer`) to agents. */
  computerUse: boolean;
  codeMode: "off" | "readOnly" | "full";
  /** What runs new chats. */
  chatRuntime: "daemon";
  codeGraph?: boolean;
  /** Commands and tools the user allowed for every project. Missing from an older settings file. */
  permissionAllow: AgentPermissionRule[];
  /** Saved work-mode overlays and custom modes. Missing or empty means the built-in catalog. */
  workModes?: ModeDefinition[];
}

export type ModeEngine = "turn" | "pipeline" | "cheap" | "swarm";
export type ModeNodeKind = "turn" | "route" | "jev" | "parallel" | "join" | "review" | "verify" | "engine" | "finish";
export type ModeEdgeWhen = "always" | "on-escalate" | "on-fix" | "on-fail";
export type ModePermission = "inherit" | AgentPermissionMode;
export type ModeToolId = "browser" | "questions" | "tasks" | "computer" | "codemode" | string;

export interface ModeContextFlags {
  rules: boolean;
  skills: boolean;
  mcp: boolean;
  taskGuidance: boolean;
  allModels: boolean;
}

export interface ModeNode {
  id: string;
  kind: ModeNodeKind;
  title: string;
  instruction: string;
  provider: string | null;
  model: string | null;
  thinking: ThinkingMode | null;
  permission: ModePermission;
  tools: ModeToolId[] | null;
  isolate: boolean;
  engine?: "cheap" | "swarm";
}

export interface ModeEdge {
  from: string;
  to: string;
  when: ModeEdgeWhen;
}

export interface ModeGraph {
  nodes: ModeNode[];
  edges: ModeEdge[];
}

/** One Agent Chat work mode: built-in overlay or a user-created mode. */
export interface ModeDefinition {
  id: string;
  label: string;
  hint: string;
  builtin: boolean;
  hidden: boolean;
  slash?: string;
  permission: ModePermission;
  context: ModeContextFlags;
  provider: string | null;
  model: string | null;
  thinking: ThinkingMode | null;
  tools: ModeToolId[] | null;
  graph: ModeGraph;
}

/** Resolved turn policy sent with a prompt. Rust uses this when present. */
export interface ModeSpec {
  id: string;
  engine: ModeEngine;
  simple: boolean;
  permission: AgentPermissionMode | null;
  tools: ModeToolId[] | null;
  graph?: ModeGraph;
  jevAllModels?: boolean;
}

export interface SecurityFinding {
  severity: "Critical" | "High" | "Medium" | "Low";
  title: string;
  confidence: string;
  file: string;
  line: number | null;
  evidence: string;
  impact: string;
  remediation: string;
  agreement: string;
}

export interface SecurityList {
  summary: string;
  findings: SecurityFinding[];
  limitations: string;
}

export interface SecurityReport {
  scope: { branch: string; base: string; head: string; ancestor: string; files: string[]; omitted: number };
  repo: string;
  focus: string;
  providers: string[];
  reviews: (SecurityList | null)[];
  draft: SecurityList | null;
  errors: string[];
  stale: boolean;
  retry: string | null;
}

/** One remembered agent permission. `key` is the match used on later requests. */
export interface AgentPermissionRule {
  key: string;
  label: string;
}

/** Where http(s) links from the terminal, markdown, docs, and settings open. */
export type LinkTarget = "internal" | "default";

/** Which keyboard shortcut submits a message in the agent chat composer. */
export type ChatSendKey = "enter" | "ctrl-enter";

export interface ChatSettings {
  sendKey: ChatSendKey;
  autoLists: boolean;
  spellCheck: boolean;
}

export type AiChatProvider = "vercel" | "openrouter" | "cloudflare" | "requesty" | "litellm";

export type AiChatRegion = "global" | "eu";

export interface AiChatAlertRule {
  sound: AgentSoundId;
  notify: boolean;
}

export interface AiChatAlerts {
  whenBackground: boolean;
  done: AiChatAlertRule;
  failure: AiChatAlertRule;
  cancelled: AiChatAlertRule;
}

/** Read-only AI Chat. Provider keys stay in the credential manager. */
export interface AiChatSettings {
  fast: boolean;
  provider: AiChatProvider;
  models: Record<string, string>;
  /** Provider ID to model IDs hidden from Gateway pickers across the app. */
  hiddenModels: Record<string, string[]>;
  /** Reasoning effort for the next request. Empty leaves the provider default. */
  thinking: string;
  cloudflareAccountId: string;
  requestyRegion: AiChatRegion;
  litellmBaseUrl: string;
  alerts: AiChatAlerts;
}

export interface AiChatKeyState {
  provider: AiChatProvider;
  configured: boolean;
}

export interface AiChatStatus {
  provider: AiChatProvider;
  configured: boolean;
  keys: AiChatKeyState[];
}

export interface AiChatModel extends ModelDates, ModelCapabilities {
  id: string;
  name: string;
  /** Optional when the SDK fallback or a saved ID has no Gateway catalog entry. */
  provider?: string;
  noTraining?: string;
  zdr?: string;
  regions?: string[];
  tags?: string[];
  /** Vercel advertises Fast routing on this model in its /v1/models catalog. */
  fast?: boolean;
  /** Provider priority processing is a separate option from Gateway Fast routing. */
  priority?: boolean;
  /** USD per million input tokens, when the gateway or catalog reports a price. */
  inputPerMillion?: number;
  /** USD per million output tokens, when the gateway or catalog reports a price. */
  outputPerMillion?: number;
}

export interface AiChatAttachment {
  path: string;
  folder: boolean;
  selection: string | null;
  /** True when `path` is an absolute file the user dropped, pasted, or chose. */
  absolute?: boolean;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  createdAt: number;
  attachments: AiChatAttachment[];
}

export interface AiChatSummary {
  revision?: string | null;
  sourceDevice?: string | null;
  id: string;
  title: string;
  project: string;
  provider: AiChatProvider;
  model: string;
  updatedAt: number;
  unread: boolean;
}

export interface AiChatConversation {
  revision?: string | null;
  sourceDevice?: string | null;
  id: string;
  title: string;
  project: string;
  provider: AiChatProvider;
  model: string;
  createdAt: number;
  updatedAt: number;
  unread: boolean;
  messages: AiChatMessage[];
}

export interface ChatProject { id: string; name: string }
export interface ChatModelChoice {
  model: string;
  thinking: string;
}

export interface ChatTabOptions {
  model?: string;
  thinking?: string;
  fast?: boolean;
  arena?: ChatModelChoice[];
}

export interface ChatModeTab {
  key: string;
  options?: ChatTabOptions;
  arenaLabel?: string;
  draftTitle?: string;
  editedAt?: number;
  project: string;
  id?: string;
  draft: string;
  attachments: AiChatAttachment[];
}
export type ChatModeGroup = "chats" | "files";

export interface ChatModeState {
  tabs: ChatModeTab[];
  closedDrafts?: ChatModeTab[];
  lastUsed?: Record<string, number>;
  appearance?: { size: number; spacing: number; width: number; bubbles: boolean };
  active: string;
  sidebar: number;
  toolsWidth?: number;
  editor: number;
  collapsed: string[];
  collapsedGroups?: Record<string, ChatModeGroup[]>;
}
export type ChatModeOperation =
  | { kind: "sharedDirectory" }
  | { kind: "fileDirectory"; project: string; name: string }
  | { kind: "projectDirectory"; project: string }
  | { kind: "open" }
  | { kind: "searchChats"; query: string }
  | { kind: "persist"; state: ChatModeState }
  | { kind: "createProject"; name: string }
  | { kind: "renameProject"; project: string; name: string }
  | { kind: "files" | "pasteFiles"; project: string }
  | { kind: "importFile"; project: string; name: string; data: string }
  | { kind: "previewImage"; project: string; name: string }
  | { kind: "createFile" | "readFile"; project: string; name: string }
  | { kind: "applyEdit"; project: string; conversation: string; grant: string; name: string; original: string; text: string; saved?: string }
  | { kind: "saveFile"; project: string; name: string; original: string; text: string };

export interface AiChatSend {
  chatFolder?: string;
  editFiles?: boolean;
  fast?: boolean;
  conversationId: string;
  project: string;
  text: string;
  model: string;
  thinking?: string;
  attachments: AiChatAttachment[];
}

export interface AiChatTurn {
  turnId: string;
  conversation: AiChatConversation;
}

export interface AiChatPromptImage {
  mime: string;
  data: string;
}

export interface AiChatPromptMessage {
  role: "system" | "user" | "assistant";
  text: string;
  images?: AiChatPromptImage[];
}

/** User message is saved. The frontend streams the reply through the Vercel AI Gateway SDK. */
export interface AiChatPrepared {
  fast: boolean;
  turnId: string;
  conversation: AiChatConversation;
  model: string;
  thinking: string;
  messages: AiChatPromptMessage[];
  editableFiles?: EditableChatFile[];
}

export interface EditableChatFile {
  grant: string;
  path: string;
  original: string;
}

export interface ChatFileEdit extends EditableChatFile {
  text: string;
}

export interface AiChatComplete {
  turnId: string;
  conversationId: string;
  kind: "done" | "cancelled" | "error";
  text: string;
  message?: string;
}

export interface AiChatGatewayFetch {
  id: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface AiChatGatewayStart {
  status: number;
  headers: Record<string, string>;
}

export interface AiChatGatewayChunk {
  id: string;
  kind: "chunk" | "end" | "error";
  data?: string | null;
  message?: string | null;
}

export interface AiChatEvent {
  turnId: string;
  conversationId: string;
  kind: "delta" | "done" | "error" | "cancelled";
  text: string;
  message: string | null;
}

/** Commands that run the file open in the editor. */
export interface CodeRunnerSettings {
  /** Language id to the command that runs a file of that language. */
  executorMap: Record<string, string>;
  /** Extension, including the dot, used when the language has no command. */
  executorMapByFileExtension: Record<string, string>;
}

export interface SettingsBackupRequest {
  settingsFolder: string;
}

/** Machine profile only. Missing switches are off. A patch inherits omitted fields. */
export interface TabStyle {
  width: number; // Zero sizes tabs to their content.
  showTitle: boolean;
  textSize: number;
  padding: number;
  verticalPadding: number;
}

export type DecisionProvider = "jev" | "gemini-decisions";
export type DecisionKeyRequest = { action: "status" | "remove" } | { action: "save"; key: string };

export type StatusBarTasksView = "all" | "popover";

export interface StatusBarAiUsageSettings {
  display: "popover" | "all";
  metric: "used" | "remaining";
}

export interface AppSettingsPatch {
  theme?: AppSettings["theme"];
  colorMode?: AppSettings["colorMode"];
  projectsBottomPadding?: number;
  tabStyle?: TabStyle;
  statusBarTasksView?: StatusBarTasksView;
  hiddenStatusBarItems?: string[];
  statusBarAiUsage?: StatusBarAiUsageSettings;
  defaultProjectsFolder?: string;
  keepAwake?: KeepAwakeSettings;
}

export interface CodeGraphStatus {
  progress: { total:number; processed:number; reused:number; changed:number; skipped:number; failed:number; elapsed:number };
  project: string;
  state: "waiting" | "indexing" | "updating" | "ready" | "failed" | "stale" | "disabled";
  generation: number | null;
  files: number;
  symbols: number;
  edges: number;
  updated: number | null;
  error: string | null;
}

export interface AgentHistoryCursor {
  message: number;
  part: number;
  id: string;
}

export interface AgentHistoryPage {
  entries: unknown[];
  older?: AgentHistoryCursor | null;
  cacheHit?: boolean;
  /** Names this exact saved content. */
  revision?: string | null;
  /** The caller already holds this page, so it is not sent again. */
  unchanged?: boolean;
}

export interface AgentHistoryHit {
  revision: string;
  recordId: string;
  name: string;
  seq: number | null;
}

export interface AgentHistoryMatch {
  seq: number;
  kind: "user" | "message";
  text: string;
}

export interface ReviewEntry {
  path: string;
  previousPath: string | null;
  scope: "Staged" | "Unstaged" | "Untracked" | "Conflicts" | "Observed" | "Tool";
  status: string;
  additions: number | null;
  deletions: number | null;
}
export type ReviewPair = { before: string | null; after: string | null };
export type TurnCapture = {
  partial: boolean;
  files: { repo: string; path: string; pair: ReviewPair | null; error: string | null }[];
};

export interface ExchangeFile { path: string; size: number; hash: string }
export interface ComputerSelection { token: string; files: ExchangeFile[] }
export type ComputerMode = "status" | "clone" | "pull" | "fresh" | "code" | "check" | "commit" | "publish";
export interface ComputerBase { remote: string; github?: string; branch: string; head: string; dirty: boolean }
export interface ComputerTask { mode: ComputerMode; base: ComputerBase; retry?: string }
export interface ComputerReport {
  head: string; branch: string; behind?: number; check?: string; review?: string; ready?: boolean; attempts?: number
}
export interface RemoteTurnConfiguration {
  provider: string;
  model: string;
  thinking: ThinkingMode | null;
  fast: boolean;
  workMode: "simple" | "agent" | "ask" | "plan";
  permissionMode: "read-project-strict" | "edit-project-ask";
  capabilityRevision: number;
  copy: boolean;
}
export type RemoteDecision = {id:string;prompt?:string;questions?:import("./agents").AgentQuestionItem[]};
export interface ComputerEvent { decision?:RemoteDecision; withdraw?:string; overflow?:boolean; delta?: string; token?: string; text?: string; stage?: string; turn?: string; model?: string; edit?: boolean }
export type WorkspacePackage = {
  remote: string; branch: string; base: string; head: string; index: string; work: string;
  size: number; hash: string; files: number; commits: number; excluded: number;
};
export type WorkspaceContext = { project: string; inbox: string; peer: string; slot: string; agent: boolean; limit: number; count: number };
export type WorkspaceMethod = "apply" | "ff" | "merge" | "squash" | "pick";
export type WorkspaceAction =
  | { op:"info" } | { op:"status"; since?:string }
  | { op:"list"; path:string; offset:number } | { op:"preview"; path:string; view:string }
  | { op:"export"; transfer:string; base:string } | { op:"read"; transfer:string; offset:number }
  | { op:"begin"; transfer:string; package:WorkspacePackage } | { op:"write"; transfer:string; offset:number; data:string }
  | { op:"import"; transfer:string }
  | { op:"review"; transfer:string; method:WorkspaceMethod; commit?:string; paths?:string[] }
  | { op:"inspect"; transfer:string; token:string; path:string }
  | { op:"resolve"; transfer:string; token:string; path:string; text:string|null }
  | { op:"hunks"; transfer:string; token:string; path:string; selected:number[] }
  | { op:"verify"; transfer:string; token:string; check:string }
  | { op:"apply"; transfer:string; token:string };
export type WorkspaceInfo = {remote:string; head:string; branch:string; history:string[]; format:string; origin?:string; ahead?:string; behind?:string};
export type WorkspaceChange = {path:string; code:string; old?:string|null; stamp:string};
export type WorkspaceStatus = Omit<WorkspaceInfo,"history"> & {revision:string; changes:WorkspaceChange[]; excluded:number; base?:string; committed?:string[]};
export type WorkspacePage = {more:boolean; entries:{path:string; directory:boolean; size:number}[]};
export type WorkspacePreview = {text:string|null; conflict?:boolean; base?:string|null; controller?:string|null; agent?:string|null};
export type WorkspaceReview = {token:string; branch:string; target:string; head:string; tree?:string; method:WorkspaceMethod; paths:string[]; conflicts:string[]; folder:string};
export type WorkspaceImport = {head:string; branch:string; paths:string[]; commits?:string[]; dirty?:boolean};
export interface ComputerSession {
  linked?: string;
  config?: RemoteTurnConfiguration;
  id: string;
  model?: string;
  workflow?: ComputerTask & { project: string; check?: string; additionalChecks?: string[]; reviewer?: string; remoteUrl?: string; githubOwners?: string[] };
}
export interface ComputerDiff { files: string[]; diff: string; commits: string; head: string; index: number; page: number; pages: number }
export interface ComputerChange { before:string|null; after:string|null }
export interface ComputerResult { deleted?:string[]; report?: ComputerReport; workspace: string; changed: ExchangeFile[]; conflicts: string[] }

/** Keep the exchange protocol usable without loading the desktop Tauri client types. */
export interface ExchangeNative {
  workspace?(context:WorkspaceContext,action:WorkspaceAction):Promise<unknown>;
  prepare(project:string|null, selections:string[]):Promise<ComputerSelection>;
  decide?(workspace:string,turn:string,request:string,choice:"once"|"deny"|"answer",answers?:Array<string|null>):Promise<void>;
  models?(provider:string):Promise<SessionModelCatalog>;
  access?(provider: string): Promise<{ available: boolean; edit: boolean }>;
  reuse?(token:string, source:string):Promise<number[]>;
  resume?(turn:string,workspace:string,update:(event:ComputerEvent)=>void):Promise<void>;
  read(token: string, index: number, offset: number): Promise<string>;
  receive(inbox: string, peer: string, files: ExchangeFile[], limit: number, count: number): Promise<string>;
  write(token: string, index: number, offset: number, data: string): Promise<void>;
  finish(token: string): Promise<string>;
  abort(token: string): Promise<void>;
  run(
    token: string, project: string | null, provider: string, edit: boolean,
    prompt: string, update: (event: ComputerEvent) => void, session?: ComputerSession,
  ): Promise<ComputerResult>;
}

export interface KeepAwakeSettings {
  enabled: boolean;
  quietMinutes: number;
  delayMinutes: number;
}

export interface AppSettings {
  settingsFolder: string;
  settingsFile: string;
  /** `~/.ce-ade`. Used when `settingsFolder` is blank. */
  defaultSettingsFolder: string;
  shared: boolean;
  warning: string | null;
  projects: Project[];
  machineGuid: string;
  /** Sidebar groups. Missing from a settings file saved before groups existed. */
  projectGroups: ProjectGroup[];
  editor: EditorSettings;
  codeRunner: CodeRunnerSettings;
  agents: AgentSettings;
  removedRepos: string[];
  /** Repository opened most recently. Empty when none has been opened. */
  lastOpenedRepo: string;
  commitVerbosity: CommitVerbosity;
  selectedPrompt: number | null;
  fontZoom: number;
  /** Root font size, in pixels, before the text-size slider scales it. */
  baseFontSize: number;
  theme: string;
  colorMode: "dark" | "light" | "system";
  toolbarLabels: boolean;
  /** `internal` opens links in an editor tab. `default` opens them in the system browser. */
  linkTarget: LinkTarget;
  browserZoom: number;
  devtoolsZoom: number;
  chat: ChatSettings;
  aiChat: AiChatSettings;
  /** Tint each top-level folder and the rows inside it. */
  folderColorBackground: boolean;
  /** Give each top-level folder a different background color. */
  folderColorBackgroundUnique: boolean;
  /** Color the names in each top-level folder. Mutually exclusive with the background tint. */
  folderFontColor: boolean;
  /** Give each top-level folder a different name color. */
  folderFontColorUnique: boolean;
  /** Draw a vertical line beside the children of an expanded folder. */
  folderIndicator: boolean;
  /** Expanding a project in the Projects tree collapses every other project. */
  singleProjectOpen: boolean;
  iconOnlyTabs: boolean;
  /** Reveal hidden tab titles while the pointer or keyboard focus is on the tab. */
  showIconNamesOnHover: boolean;
  tabStyle: TabStyle;
  backupTimeZone: string;
  /** Default parent folder where new projects are created. */
  defaultProjectsFolder: string;
  keepAwake: KeepAwakeSettings;
  /** Height of a row in the projects tree, in pixels. */
  projectsRowHeight: number;
  /** Horizontal inset of a row in the projects tree, in pixels. */
  projectsPadding: number;
  projectsBottomPadding: number;
  /** Text size of a row in the projects tree, in pixels. */
  projectsTextSize: number;
  /** Height of a file row in the explorer sidebar, in pixels. */
  explorerRowHeight: number;
  /** Horizontal inset of a file row in the explorer sidebar, in pixels. */
  explorerPadding: number;
  /** Text size of a file row in the explorer sidebar, in pixels. */
  explorerTextSize: number;
  /** Height of a search result row, in pixels. */
  searchRowHeight: number;
  /** Space between items in a search result row, in pixels. */
  searchSpacing: number;
  /** Text size of a search result row, in pixels. */
  searchTextSize: number;
  skillsRowHeight: number;
  skillsHeaderSize: number;
  skillsDescriptionSize: number;
  /** Text size of the integrated terminal, in pixels. */
  terminalFontSize: number;
  /** Terminal line height as a percent of the font size. 100 is normal spacing. */
  terminalLineHeight: number;
  /** Text size of the bar along the bottom of the window, in pixels. */
  statusBarTextSize: number;
  /** Space between groups of items on the status bar, in pixels. */
  statusBarGroupGap: number;
  /** Space between task items on the status bar, in pixels. */
  statusBarTaskGap: number;
  /** How project tasks appear on the status bar: `all` or `popover`. */
  statusBarTasksView: StatusBarTasksView;
  hiddenStatusBarItems: string[];
  statusBarAiUsage: StatusBarAiUsageSettings;
  /** Text size of agent chat messages, in pixels. */
  chatTextSize: number;
  /** Agent chat line height as a percent of the font size. 160 is the relaxed spacing. */
  chatLineHeight: number;
  /** Space between agent chat messages, in pixels. */
  chatMessageGap: number;
  /** Width of the agent chat column, in pixels. */
  chatWidth: number;
  model: string;
  thinking: ThinkingMode;
  /** Agent that writes commit messages. Empty until one is saved, then the default agent is used. */
  commitAgent: string;
  prompts: AiPrompts;
  /**
   * Command id to shortcut override. An empty string removes the shortcut.
   * A missing id uses the built-in shortcut.
   */
  keybindings: Record<string, string>;
}

export type GraphRefKind = "head" | "branch" | "remote" | "tag";

export interface GraphRef {
  name: string;
  kind: GraphRefKind;
}

export interface GraphCommit {
  hash: string;
  parents: string[];
  subject: string;
  author: string;
  date: string;
  refs: GraphRef[];
}

export interface RepoGraph {
  head: string | null;
  commits: GraphCommit[];
  truncated: boolean;
}

export interface AppRelease {
  version: string;
  notes: string;
}

/** One commit that changed a file. */
export interface FileCommit {
  hash: string;
  subject: string;
  author: string;
  date: string;
  /** The file's path in this commit, from the repository root. It differs before a rename. */
  path: string;
}

export interface CommitDiff {
  hash: string;
  message: string;
  files: FileChange[];
  patch: string;
  truncated: boolean;
}

export type BrowserReference = { url: string; text: string };
export type BrowserCapabilities = { supported: boolean; enabled: boolean; reopen: boolean };
export type BrowserDownload = {
  label: string;
  id: number;
  name: string;
  path: string | null;
  status: "downloading" | "complete" | "failed";
};

export type BrowserClearTarget = "cache" | "site" | "mediaPermissions";
export type BrowserRequest = {
  project: string;
  id: string;
  action: string;
  url?: string | null;
  key?: string | null;
  options?: Record<string, unknown>;
};
export type BrowserMobile = {
  cutout: boolean; homeBar: boolean; installed: boolean; keyboard: boolean;
};
export type BrowserViewport = Partial<BrowserMobile> & {
  sourceId?: string;
  presetId: string | null; width: number; height: number; scale: "fit" | number;
};
export type BrowserEnvironment = BrowserMobile & {
  style: "none" | "island" | "notch" | "punch";
  platform: "ios" | "android" | "tablet";
  top: number; bottom: number; left: number; right: number;
  topMax: number; bottomMax: number; leftMax: number; rightMax: number;
  landscape: boolean;
  pixelRatio: number;
};
export type BrowserSurfaceBounds = { x: number; y: number; width: number; height: number };
export type BrowserWindowRequest = { label: string; detach: boolean; empty: boolean };

export type BrowserSurfaceLayout = {
  page: BrowserSurfaceBounds;
  inspector: (BrowserSurfaceBounds & { zoom: number }) | null;
  viewport: { width: number; height: number; scale: number; x: number; y: number; environment?: BrowserEnvironment } | null;
  zoom: number;
  visible: boolean;
  revision: number;
};


export interface DeleteAgentSession {
  project: string;
  agent: string;
  name: string;
  recordId: string;
}

export interface PortableTranscript {
  createdAt?: string | null;
  replacedRecords?: string[];
  localRecord?: string;
  runningOn?: string[];
  parentId?: string;
  sourceDevice?: string | null;
  receivedBy?: string[];
  id: string;
  title: string;
  projectId: string;
  agent: string;
  archived: boolean;
  updatedAt: string | null;
  messages: { role: string; text: string }[];
}


export interface SavedChatSummaryRequest {
  project: string;
  projectId: string;
  agent: string;
  transcriptId: string;
  destination: string;
  contextChars: number;
}

export interface TranscriptSettings { path: string; autoTranscripts: boolean; contextChars: number }
export interface MigrationStatus { message: string; token?: string; both: boolean }
export type ComponentSelection = {
  element: string;
  components: string[];
  source: string | null;
};

export type PickRect = { x: number; y: number; width: number; height: number };
export type WindowSelection = {
  x: number;
  y: number;
  rect: PickRect | null;
  crop: PickRect;
  tree: { role: string; name: string; id: string; className: string; enabled: boolean }[];
  capture: {
    process: string; title: string; image: string;
    originX: number; originY: number; windowWidth: number; windowHeight: number;
  };
};

export type PageSelection = {
  image?: string;
  crop?: PickRect;
  tree: string[];
  rect?: PickRect;
  viewport: { width: number; height: number };
  styles: Record<string, string> | null;
};

export interface GraphSymbol {
  path:string; id:string; name:string; kind:string; signature:string; docs:string; line:number; column:number;
}
export interface GraphLink {
  source:GraphSymbol; target:GraphSymbol|null; candidates:GraphSymbol[];
  relation:string; spelling:string; line:number; column:number;
  confidence:"exact"|"inferred"|"ambiguous"|"unresolved";
}
export interface GraphActivity {
  reads?:number;
  unique?:number;
  time:number; agent:string; session:string; turn:string; op:string; target:string;
  count:number; bytes:number; baseline:number|null; ms:number; outcome:string;
  generation:number|null; fresh:boolean|null; truncated:boolean|null;
}
export interface GraphRequest {
  op:"search"|"links"|"statistics"|"activity"|"clear"|"location";
  term?:string; path?:string; id?:string; offset?:number; direction?:string;
  language?:string; kind?:string; relation?:string;
}
export interface GraphReply {
  generation?:number; items?:GraphSymbol[]; links?:GraphLink[]; next?:number;
  activity?:GraphActivity[]; stale?:boolean; unavailable?:boolean;
  stats?:Record<string,Record<string,number>>; size?:number;
}
