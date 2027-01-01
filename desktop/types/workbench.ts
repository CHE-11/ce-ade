export type TextEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";
export type LineEnding = "lf" | "crlf";

export interface TextFile {
  path: string;
  text: string;
  encoding: TextEncoding;
  eol: LineEnding;
  mtimeMs: number;
  size: number;
  /** NUL bytes were found. `text` is empty. */
  binary: boolean;
  /** Larger than the editor limit. `text` is empty. */
  tooLarge: boolean;
}

export interface WriteResult {
  mtimeMs: number;
  size: number;
  /** The file changed on disk after the expected time. Nothing was written. */
  conflict: boolean;
}

export interface BinaryFile {
  path: string;
  base64: string;
  mime: string;
  size: number;
}

export interface FileStat {
  exists: boolean;
  folder: boolean;
  mtimeMs: number;
  size: number;
}

/** Committed text of a file, for the left side of an editor diff. */
export interface HeadFile {
  text: string;
  /** New file, or a repository with no commits. */
  missing: boolean;
  truncated: boolean;
  binary: boolean;
}

export interface ExplorerIndex {
  files: string[];
  hidden: string[];
  truncated: boolean;
}

export interface IndexStatus {
  /** Lowercased with forward slashes on Windows. Compare with `projectKey`. */
  project: string;
  ready: boolean;
  count: number;
  truncated: boolean;
  startedAtMs?: number | null;
  lastIndexedAtMs?: number | null;
  durationMs?: number | null;
  currentFile?: string | null;
}

export interface QuickOpenHit {
  path: string;
  score: number;
  /** Character indices in `path` that matched. */
  indices: number[];
}

/** A file or directory from `@` mention search. */
export interface MentionHit {
  path: string;
  score: number;
  /** Character indices in `path` that matched. */
  indices: number[];
  folder: boolean;
}

/** Which paths `@` mention search lists. */
export type MentionKind = "all" | "files" | "folders";

export interface SearchOptions {
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Comma-separated globs. */
  include: string;
  exclude: string;
}

export interface SearchHit {
  path: string;
  /** Set when a search covers more than one project. Empty for a single-project search. */
  project?: string;
  /** One-based. */
  line: number;
  /** One-based UTF-16 column. */
  column: number;
  preview: string;
  /** UTF-16 `[start, end)` ranges inside `preview`. */
  ranges: [number, number][];
}

export interface SearchBatch {
  token: number;
  hits: SearchHit[];
}

export interface SearchSummary {
  token: number;
  files: number;
  matches: number;
  truncated: boolean;
  cancelled: boolean;
}

export interface ReplaceSummary {
  files: number;
  replacements: number;
  failed: string[];
}

export interface FsChanged {
  project: string;
  /** Project-relative, forward slashes. */
  paths: string[];
  /** Too many paths changed to list. Refresh everything. */
  overflow: boolean;
  /** HEAD, the index, or a ref changed. */
  git: boolean;
}

export interface TerminalInfo {
  id: number;
  cwd: string;
  shell: string;
  /** Windows build behind ConPTY. Null on other platforms. */
  windowsBuild: number | null;
}

/** A shell the terminal menu can start. `id` is sent back when that shell is opened. */
export interface ShellOption {
  id: string;
  label: string;
  detail: string;
  group: string;
  program: string;
  /** The shell opened when the user has not picked one. */
  defaultShell: boolean;
}

export interface TerminalChunk {
  id: number;
  /** Base64 bytes. */
  data: string;
}

export interface TerminalExit {
  id: number;
  /** Exit code of the shell, when it could be read. */
  code: number | null;
}

export interface TaskEnvVar {
  name: string;
  value: string;
}

/** VS Code `presentation` for a task. */
export interface TaskPresentation {
  /** Tasks with the same group share one split terminal. Empty for no group. */
  group: string;
  /** `always`, `silent` (only when the task fails), or `never`. */
  reveal: "always" | "silent" | "never";
  focus: boolean;
  clear: boolean;
  /** Close the terminal when the task exits with code 0. */
  close: boolean;
}

/** A shell task from `<project>/.ce-ade/tasks.yml`. Keys follow VS Code `tasks.json`. */
export interface ProjectTask {
  name: string;
  /** Empty for a compound task that only runs `dependsOn`. */
  command: string;
  color: string;
  /** Shown on the status bar. True unless the file turns it off. */
  statusBar: boolean;
  /** Task group kind such as `build` or `test`. Empty when ungrouped. */
  group: string;
  /** Display settings from the matching entry in Groups, when declared. */
  groupOptions?: { name: string; color: string | null; groupInTaskbar: boolean } | null;
  isDefault: boolean;
  detail: string;
  /** Shown in the Tasks panel unless explicitly disabled. */
  showInPanel: boolean;
  /** Absolute working directory. */
  cwd: string;
  env: TaskEnvVar[];
  dependsOn: string[];
  dependsOrder: "parallel" | "sequence";
  isBackground: boolean;
  /** A background task counts as ready once its output matches this pattern. */
  readyPattern: string;
  /** MCP server this task starts. Empty when the task does not name one. */
  mcpServer: string;
  presentation: TaskPresentation;
}

/** An MCP server declared in `<project>/.ce-ade/mcp.json`. Secrets stay on disk. */
export interface ProjectMcp {
  name: string;
  transport: string;
  enabled: boolean;
}

export type TaskOrigin = "user" | "agent";

export interface TaskTerminalRequest {
  project: string;
  task: ProjectTask;
  runId: number;
  origin: TaskOrigin;
}

export type TaskPhase = "idle" | "starting" | "running" | "ready" | "stopping" | "restarting" | "completed" | "failed" | "stopped" | "partial";

export interface TaskRun {
  state: TaskPhase;
  terminalId: number | null;
  runId: number;
  ready: boolean;
  stopped: boolean;
  name: string;
  running: boolean;
  exitCode: number | null;
  error: string | null;
  urls?: string[];
  startedAtMs?: number | null;
}

/** `project` lives in `.ce-ade/skills`. The shared library lives in the settings skills folder. */
export type SkillScope = "project" | "library";

export interface SkillRoots {
  shared: string;
  library: string;
  /** Null when no project is open. The folder may not exist yet. */
  project: string | null;
}

/** One skill folder. `name` and `description` come from its SKILL.md front matter. */
export interface SkillEntry {
  scope: SkillScope;
  /** Slash-separated path relative to this scope's skills folder. */
  folder: string;
  /** Absolute path of the skill folder. */
  path: string;
  name: string;
  description: string;
  creator: string | null;
  importSource: string | null;
  userCreated: boolean;
  enabled: boolean;
  hasSkillFile: boolean;
  error: string | null;
  urls?: string[];
  startedAtMs?: number | null;
}

export interface SkillListing {
  roots: SkillRoots;
  skills: SkillEntry[];
  rootSkills: SkillEntry[];
}

export interface SkillBody {
  name: string;
  description: string;
  /** SKILL.md without its front matter. */
  body: string;
  path: string;
}

/** One skills.sh result. `source` is `owner/repo` on GitHub. */
export interface SkillMarketHit {
  id: string;
  name: string;
  source: string;
  skillId: string;
  installs: number;
}

/** A skill that can be copied into ce-ade. `id` is a repo path, `.`, or an absolute folder. */
export interface SkillMarketSkill {
  id: string;
  folder: string;
  name: string;
  description: string;
  origin: string;
  files: number;
  notice: string | null;
  /** True when the skill is too large or has no SKILL.md. */
  blocked: boolean;
}

/** Skills already installed for another agent on this computer or in the open project. */
export interface SkillMarketGroup {
  platform: string;
  /** `This computer` or `This project`. */
  place: string;
  root: string;
  skills: SkillMarketSkill[];
  notice: string | null;
}

export interface SkillMarketPreview {
  /** `remote` for GitHub and skills.sh, `local` for a folder path. */
  kind: string;
  label: string;
  skills: SkillMarketSkill[];
  notice: string | null;
}

export interface InstalledMarketSkill {
  folder: string;
  name: string;
  path: string;
  scope: SkillScope;
  replaced: boolean;
}

export interface SkillInstallReport {
  installed: InstalledMarketSkill[];
  conflicts: string[];
  errors: string[];
}

/** `.ce-ade` tasks and MCP for one project, plus tasks started in this session. */
export interface ProjectAde {
  tasks: ProjectTask[];
  tasksError: string | null;
  /** Problems with single tasks or keys. The rest of the file still loads. */
  tasksWarnings: string[];
  tasksFile: boolean;
  taskConfigFile: string | null;
  mcp: ProjectMcp[];
  mcpError: string | null;
  mcpFile: boolean;
  /** The project has a `.ce-ade` directory. */
  adeDir: boolean;
  runs: TaskRun[];
}

export interface TaskOutputEvent {
  project: string;
  name: string;
  line: string;
}

export interface TaskProgress {
  name: string;
  runId: number | null;
  state: TaskPhase | "cancelled" | "unknown";
  exitCode: number | null;
  error: string | null;
  log: string[];
}

export interface TaskStatusEvent extends TaskRun {
  projectId?: string | null;
  project: string;
}


export interface WorkspacePackage {
  name: string;
  path: string;
  kind: string;
}

export interface AdeHooksConfig {
  beforeTurnComplete: string[];
  configured: boolean;
}

export interface AdeValidationConfig {
  maxRetries: number;
  timeoutSecs: number;
  autoFix: boolean;
}

export interface DiscoveredTask {
  id: string;
  name: string;
  command: string;
  cwd: string;
  source: string;
  category: string;
  persistent: boolean;
  singleton: boolean;
  filePatterns: string[];
  inBeforeTurnComplete: boolean;
  detail: string;
}

export interface WorkspaceProfile {
  root: string;
  packageManager: string | null;
  frameworks: string[];
  packages: WorkspacePackage[];
  tasks: DiscoveredTask[];
  hooks: AdeHooksConfig;
  validation: AdeValidationConfig;
  ruleFiles: string[];
  configFile: string | null;
  taskConfigFile: string | null;
  warnings: string[];
}

export interface ValidationCheckSpec {
  id: string;
  name: string;
  command: string;
  cwd: string;
  timeoutSecs?: number;
}

export type ValidationCheckStatus = "pending" | "running" | "passed" | "failed" | "cancelled" | "timedOut" | "error";

export interface ValidationCheckResult {
  id: string;
  name: string;
  command: string;
  cwd: string;
  status: ValidationCheckStatus;
  exitCode: number | null;
  durationMs: number;
  output: string;
  summary: string;
  diagnosticCount: number;
}

export interface ValidationRunRequest {
  runId: string;
  project: string;
  checks: ValidationCheckSpec[];
  maxConcurrency?: number;
}

export interface ValidationRunResult {
  runId: string;
  status: "passed" | "failed" | "cancelled" | "inconclusive";
  durationMs: number;
  checks: ValidationCheckResult[];
}

export interface ValidationProgressEvent {
  runId: string;
  project: string;
  check: ValidationCheckResult;
}

export type VerificationStatus = "idle" | "running" | "verified" | "failed" | "inconclusive" | "cancelled" | "skipped";
