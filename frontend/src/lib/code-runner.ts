/**
 * Commands that run the file open in the editor.
 * Keep the default maps in sync with `default_executor_map` in `src-tauri/src/app_settings.rs`.
 */

import type { CodeRunnerSettings } from "../../../types/git";

export type { CodeRunnerSettings };

export type ShellKind = "powershell" | "cmd" | "posix";

export type RunFile = {
  path: string;
  directory: string;
  workspace: string;
  shell: ShellKind;
};

const MAX_COMMANDS = 200;
const MAX_COMMAND_LENGTH = 4000;

/** Monaco ids that share a Code Runner language. */
const LANGUAGE_ALIAS: Record<string, string> = {
  javascriptreact: "javascript",
  typescriptreact: "typescript",
  shell: "shellscript",
  bash: "shellscript",
  coffee: "coffeescript",
};

/**
 * Extension to language id. Used when the file's language has no command and
 * the extension map has none either.
 */
const EXTENSION_LANGUAGE: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  m: "objective-c",
  mm: "objective-c",
  php: "php",
  py: "python",
  pyw: "python",
  pl: "perl",
  pm: "perl",
  rb: "ruby",
  go: "go",
  lua: "lua",
  ps1: "powershell",
  psm1: "powershell",
  bat: "bat",
  cmd: "bat",
  sh: "shellscript",
  bash: "shellscript",
  cs: "csharp",
  fs: "fsharp",
  fsx: "fsharp",
  rs: "rust",
  swift: "swift",
  groovy: "groovy",
  gvy: "groovy",
  clj: "clojure",
  cljs: "clojure",
  coffee: "coffeescript",
  r: "r",
  lisp: "lisp",
  lsp: "lisp",
  cl: "lisp",
};

export const DEFAULT_EXECUTOR_MAP: Record<string, string> = {
  javascript: "node",
  java: "cd $dir && javac $fileName && java $fileNameWithoutExt",
  c: "cd $dir && gcc $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  zig: "zig run",
  cpp: "cd $dir && g++ $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  "objective-c": "cd $dir && gcc -framework Cocoa $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  php: "php",
  python: "python -u",
  perl: "perl",
  perl6: "perl6",
  ruby: "ruby",
  go: "go run",
  lua: "lua",
  groovy: "groovy",
  powershell: "powershell -ExecutionPolicy ByPass -File",
  bat: "cmd /c",
  shellscript: "bash",
  fsharp: "fsi",
  csharp: "scriptcs",
  vbscript: "cscript //Nologo",
  typescript: "tsx",
  coffeescript: "coffee",
  scala: "scala",
  swift: "swift",
  julia: "julia",
  crystal: "crystal",
  ocaml: "ocaml",
  r: "Rscript",
  applescript: "osascript",
  clojure: "lein exec",
  haxe: "haxe --cwd $dirWithoutTrailingSlash --run $fileNameWithoutExt",
  rust: "cd $dir && rustc $fileName && $dir$fileNameWithoutExt",
  racket: "racket",
  scheme: "csi -script",
  ahk: "autohotkey",
  autoit: "autoit3",
  dart: "dart",
  pascal: "cd $dir && fpc $fileName && $dir$fileNameWithoutExt",
  d: "cd $dir && dmd $fileName && $dir$fileNameWithoutExt",
  haskell: "runghc",
  nim: "nim compile --verbosity:0 --hints:off --run",
  lisp: "sbcl --script",
  kit: "kitc --run",
  v: "v run",
  sass: "sass --style expanded",
  scss: "scss --style expanded",
  less: "cd $dir && lessc $fileName $fileNameWithoutExt.css",
  FortranFreeForm: "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  "fortran-modern": "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  "fortran_fixed-form": "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  fortran: "cd $dir && gfortran $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  sml: "cd $dir && sml $fileName",
  mojo: "mojo run",
  erlang: "escript",
  spwn: "spwn build",
  pkl: "cd $dir && pkl eval -f yaml $fileName -o $fileNameWithoutExt.yaml",
  gleam: "gleam run -m $fileNameWithoutExt",
};

export const DEFAULT_EXECUTOR_MAP_BY_EXTENSION: Record<string, string> = {
  ".vb": "cd $dir && vbc /nologo $fileName && $dir$fileNameWithoutExt",
  ".vbs": "cscript //Nologo",
  ".scala": "scala",
  ".jl": "julia",
  ".cr": "crystal",
  ".ml": "ocaml",
  ".zig": "zig run",
  ".exs": "elixir",
  ".hx": "haxe --cwd $dirWithoutTrailingSlash --run $fileNameWithoutExt",
  ".rkt": "racket",
  ".scm": "csi -script",
  ".ahk": "autohotkey",
  ".au3": "autoit3",
  ".kt": "cd $dir && kotlinc $fileName -include-runtime -d $fileNameWithoutExt.jar && java -jar $fileNameWithoutExt.jar",
  ".kts": "kotlinc -script",
  ".dart": "dart",
  ".pas": "cd $dir && fpc $fileName && $dir$fileNameWithoutExt",
  ".pp": "cd $dir && fpc $fileName && $dir$fileNameWithoutExt",
  ".d": "cd $dir && dmd $fileName && $dir$fileNameWithoutExt",
  ".hs": "runhaskell",
  ".nim": "nim compile --verbosity:0 --hints:off --run",
  ".csproj": "dotnet run --project",
  ".fsproj": "dotnet run --project",
  ".lisp": "sbcl --script",
  ".kit": "kitc --run",
  ".v": "v run",
  ".vsh": "v run",
  ".sass": "sass --style expanded",
  ".cu": "cd $dir && nvcc $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt",
  ".ring": "ring",
  ".sml": "cd $dir && sml $fileName",
  ".mojo": "mojo run",
  ".erl": "escript",
  ".spwn": "spwn build",
  ".pkl": "cd $dir && pkl eval -f yaml $fileName -o $fileNameWithoutExt.yaml",
  ".gleam": "gleam run -m $fileNameWithoutExt",
};

export function defaultCodeRunner(): CodeRunnerSettings {
  return {
    executorMap: { ...DEFAULT_EXECUTOR_MAP },
    executorMapByFileExtension: { ...DEFAULT_EXECUTOR_MAP_BY_EXTENSION },
  };
}

/** A language id that can be stored. Empty when the text cannot be a language id. */
export function acceptedLanguageKey(value: string) {
  const key = value.trim();
  if (!key || key.length > 64) return "";
  if (!/^[A-Za-z][A-Za-z0-9_+.-]*$/.test(key)) return "";
  return key;
}

/** An extension, including the dot, that can be stored. Empty when it cannot. */
export function acceptedExtensionKey(value: string) {
  const key = value.trim().toLowerCase();
  const withDot = key.startsWith(".") ? key : key ? `.${key}` : "";
  if (!/^\.[a-z0-9_+-]{1,20}$/.test(withDot)) return "";
  return withDot;
}

export function normalizeCodeRunner(value: Partial<CodeRunnerSettings> | null | undefined): CodeRunnerSettings {
  if (!value?.executorMap && !value?.executorMapByFileExtension) return defaultCodeRunner();
  return {
    executorMap: cleanMap(value.executorMap, false),
    executorMapByFileExtension: cleanMap(value.executorMapByFileExtension, true),
  };
}

function cleanMap(map: Record<string, string> | null | undefined, extension: boolean) {
  const next: Record<string, string> = {};
  if (!map) return next;
  const keys = Object.keys(map).sort((left, right) => left.localeCompare(right));
  for (const key of keys) {
    const name = extension ? acceptedExtensionKey(key) : acceptedLanguageKey(key);
    if (!name || next[name] !== undefined) continue;
    next[name] = cleanCommand(map[key] ?? "");
    if (Object.keys(next).length >= MAX_COMMANDS) break;
  }
  return next;
}

function cleanCommand(value: string) {
  return value
    .replace(/[\u0000\r\n]/g, "")
    .trim()
    .slice(0, MAX_COMMAND_LENGTH);
}

function commandAt(map: Record<string, string>, key: string) {
  if (!key) return "";
  const direct = map[key]?.trim();
  if (direct) return direct;
  const lower = key.toLowerCase();
  for (const [name, value] of Object.entries(map)) {
    if (name.toLowerCase() === lower && value.trim()) return value.trim();
  }
  return "";
}

function canonicalLanguage(languageId: string) {
  const id = languageId.trim();
  if (!id || id.toLowerCase() === "plaintext") return "";
  return LANGUAGE_ALIAS[id.toLowerCase()] ?? id;
}

/** The command for this language or extension. Empty when nothing is configured. */
export function resolveExecutor(languageId: string, fileExtension: string, settings: CodeRunnerSettings) {
  const fromLanguage = commandAt(settings.executorMap, canonicalLanguage(languageId));
  if (fromLanguage) return fromLanguage;
  const extension = acceptedExtensionKey(fileExtension);
  const fromExtension = extension ? commandAt(settings.executorMapByFileExtension, extension) : "";
  if (fromExtension) return fromExtension;
  const mapped = extension ? EXTENSION_LANGUAGE[extension.slice(1)] : "";
  return (mapped && commandAt(settings.executorMap, mapped)) || "";
}

export function extensionOf(path: string) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return acceptedExtensionKey(name.slice(dot));
}

/** The shell line that runs `executor` against `file`. */
export function buildRunCommand(executor: string, file: RunFile) {
  const name = baseName(file.path);
  const stem = fileNameWithoutExt(name);
  const directory = stripTrailing(file.directory);
  const workspace = stripTrailing(file.workspace);
  let command = executor.trim();
  const appendFile = !hasPlaceholder(command);
  if (file.shell === "powershell") command = powershellChain(command);
  command = substitute(command, "$dir$fileNameWithoutExt", binaryToken(stem, file.shell));
  const quote = (value: string) => quoteFor(file.shell, value);
  const maybe = (value: string) => (needsQuote(value) ? quote(value) : value);
  command = substitute(command, "$fileNameWithoutExt", maybe(stem));
  command = substitute(command, "$fullFileName", quote(file.path));
  command = substitute(command, "$fileName", maybe(name));
  command = substitute(command, "$dirWithoutTrailingSlash", quote(directory));
  command = substitute(command, "$workspaceRoot", quote(workspace));
  const drive = driveLetter(file.path);
  if (drive) command = substitute(command, "$driveLetter", drive);
  command = substitute(command, "$dir", quote(directory));
  if (appendFile) command = `${command} ${quote(file.path)}`.trim();
  return command.trim();
}

function hasPlaceholder(executor: string) {
  return (
    executor.includes("$fileName") ||
    executor.includes("$fullFileName") ||
    executor.includes("$dir") ||
    executor.includes("$workspaceRoot") ||
    executor.includes("$driveLetter")
  );
}

/** PowerShell 5.1 has no `&&`. Each later part runs only when the earlier part succeeded. */
function powershellChain(executor: string) {
  if (!executor.includes(" && ")) return executor;
  let command = executor.replace("&&", "; if ($?) {");
  command = command.replace(/&&/g, "} ; if ($?) {");
  return `${command} }`;
}

function binaryToken(name: string, shell: ShellKind) {
  const relative = shell === "posix" ? `./${name}` : `.\\${name}`;
  return needsQuote(name) ? quoteFor(shell, relative) : relative;
}

function needsQuote(value: string) {
  return /[\s"'&|<>^()]/.test(value);
}

function quoteFor(shell: ShellKind, value: string) {
  if (shell === "powershell") return `'${value.replaceAll("'", "''")}'`;
  if (shell === "cmd") return `"${value.replaceAll('"', '""')}"`;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function substitute(command: string, token: string, value: string) {
  return command.split(token).join(value);
}

function baseName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function fileNameWithoutExt(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function stripTrailing(path: string) {
  return path.replace(/[\\/]+$/, "");
}

function driveLetter(path: string) {
  const match = /^([A-Za-z]:)/.exec(path);
  return match?.[1] ?? "";
}
