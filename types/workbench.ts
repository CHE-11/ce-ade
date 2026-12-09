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
