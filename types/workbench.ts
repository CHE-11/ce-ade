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
}

export interface TerminalChunk {
  id: number;
  /** Base64 bytes. */
  data: string;
}

export interface TerminalExit {
  id: number;
}

/** A shell task from `<project>/.ce-ade/tasks.yml`. */
export interface ProjectTask {
  name: string;
  command: string;
  color: string;
  /** Older tasks.yml files may set this. Every task is shown on the status bar. */
  statusBar: boolean;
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

/** `.ce-ade` tasks and MCP for one project, plus tasks started in this session. */
export interface ProjectAde {
  tasks: ProjectTask[];
  tasksError: string | null;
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
