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

export interface IndexStatus {
  /** Lowercased with forward slashes on Windows. Compare with `projectKey`. */
  project: string;
  ready: boolean;
  count: number;
  truncated: boolean;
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
  isDefault: boolean;
  detail: string;
  /** Hidden from the Tasks panel. It can still run as a dependency. */
  hide: boolean;
  /** Absolute working directory. */
  cwd: string;
  env: TaskEnvVar[];
  dependsOn: string[];
  dependsOrder: "parallel" | "sequence";
  isBackground: boolean;
  /** A background task counts as ready once its output matches this pattern. */
  readyPattern: string;
  presentation: TaskPresentation;
}

/** An MCP server declared in `<project>/.ce-ade/mcp.json`. Secrets stay on disk. */
export interface ProjectMcp {
  name: string;
  transport: string;
  enabled: boolean;
}

export interface TaskRun {
  name: string;
  running: boolean;
  exitCode: number | null;
  error: string | null;
}

/** `project` is `<project>/.ce-ade/skills`; `always` is `<settings folder>/skills`. */
export type SkillScope = "project" | "always";

export interface SkillRoots {
  always: string;
  /** Null when no project is open. The folder may not exist yet. */
  project: string | null;
}

/** One skill folder. `name` and `description` come from its SKILL.md front matter. */
export interface SkillEntry {
  scope: SkillScope;
  folder: string;
  /** Absolute path of the skill folder. */
  path: string;
  name: string;
  description: string;
  hasSkillFile: boolean;
  error: string | null;
}

export interface SkillListing {
  roots: SkillRoots;
  skills: SkillEntry[];
}

export interface SkillBody {
  name: string;
  description: string;
  /** SKILL.md without its front matter. */
  body: string;
  path: string;
}

/** `.ce-ade` tasks and MCP for one project, plus tasks started in this session. */
export interface ProjectAde {
  tasks: ProjectTask[];
  tasksError: string | null;
  /** Problems with single tasks or keys. The rest of the file still loads. */
  tasksWarnings: string[];
  tasksFile: boolean;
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

export interface TaskStatusEvent {
  project: string;
  name: string;
  running: boolean;
  exitCode: number | null;
  error: string | null;
}
