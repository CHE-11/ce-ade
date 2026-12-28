import {
  File,
  FileArchive,
  FileCode,
  FileCog,
  FileImage,
  FileJson,
  FileLock,
  Shapes,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  Folder,
  FolderOpen,
  type LucideProps,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { extension, fileName } from "../../lib/paths";

type IconSpec = { icon: React.ComponentType<LucideProps>; color: string };

// https://www.postgresql.org/media/img/about/press/elephant.png
const postgresLogo = new URL("./postgresql.png", import.meta.url).href;

function PostgresIcon({ id, size, className }: LucideProps) {
  return <img id={id} src={postgresLogo} alt="" width={size} height={size} className={className} draggable={false} />;
}

const BY_NAME: Record<string, IconSpec> = {
  "package.json": { icon: FileJson, color: "text-green-400" },
  "pnpm-lock.yaml": { icon: FileLock, color: "text-amber-400" },
  "package-lock.json": { icon: FileLock, color: "text-red-400" },
  "yarn.lock": { icon: FileLock, color: "text-sky-400" },
  "cargo.lock": { icon: FileLock, color: "text-orange-400" },
  "cargo.toml": { icon: FileCog, color: "text-orange-400" },
  dockerfile: { icon: FileCog, color: "text-sky-400" },
  ".gitignore": { icon: FileCog, color: "text-orange-500" },
  ".gitattributes": { icon: FileCog, color: "text-orange-500" },
  ".env": { icon: FileLock, color: "text-yellow-400" },
  "tsconfig.json": { icon: FileCog, color: "text-sky-400" },
  "vite.config.ts": { icon: FileCog, color: "text-violet-400" },
  license: { icon: FileText, color: "text-yellow-300" },
};

const BY_EXTENSION: Record<string, IconSpec> = {
  ts: { icon: FileCode, color: "text-sky-400" },
  tsx: { icon: FileCode, color: "text-cyan-400" },
  mts: { icon: FileCode, color: "text-sky-400" },
  cts: { icon: FileCode, color: "text-sky-400" },
  js: { icon: FileCode, color: "text-yellow-400" },
  jsx: { icon: FileCode, color: "text-cyan-300" },
  mjs: { icon: FileCode, color: "text-yellow-400" },
  cjs: { icon: FileCode, color: "text-yellow-400" },
  rs: { icon: FileCode, color: "text-orange-400" },
  py: { icon: FileCode, color: "text-blue-400" },
  go: { icon: FileCode, color: "text-cyan-400" },
  java: { icon: FileCode, color: "text-red-400" },
  kt: { icon: FileCode, color: "text-violet-400" },
  cs: { icon: FileCode, color: "text-violet-400" },
  c: { icon: FileCode, color: "text-blue-300" },
  h: { icon: FileCode, color: "text-blue-300" },
  cpp: { icon: FileCode, color: "text-blue-400" },
  hpp: { icon: FileCode, color: "text-blue-400" },
  swift: { icon: FileCode, color: "text-orange-400" },
  rb: { icon: FileCode, color: "text-red-400" },
  php: { icon: FileCode, color: "text-indigo-300" },
  vue: { icon: FileCode, color: "text-emerald-400" },
  svelte: { icon: FileCode, color: "text-orange-500" },
  html: { icon: FileCode, color: "text-orange-400" },
  css: { icon: FileCode, color: "text-sky-300" },
  scss: { icon: FileCode, color: "text-pink-400" },
  less: { icon: FileCode, color: "text-indigo-300" },
  json: { icon: FileJson, color: "text-yellow-300" },
  excalidraw: { icon: Shapes, color: "text-violet-300" },
  jsonc: { icon: FileJson, color: "text-yellow-300" },
  yaml: { icon: FileCog, color: "text-rose-300" },
  yml: { icon: FileCog, color: "text-rose-300" },
  toml: { icon: FileCog, color: "text-zinc-300" },
  ini: { icon: FileCog, color: "text-zinc-300" },
  xml: { icon: FileCode, color: "text-orange-300" },
  md: { icon: FileText, color: "text-sky-300" },
  mdc: { icon: FileText, color: "text-sky-300" },
  mdx: { icon: FileText, color: "text-amber-300" },
  txt: { icon: FileText, color: "text-zinc-400" },
  pdf: { icon: FileText, color: "text-red-400" },
  sh: { icon: FileTerminal, color: "text-green-400" },
  bash: { icon: FileTerminal, color: "text-green-400" },
  ps1: { icon: FileTerminal, color: "text-blue-400" },
  bat: { icon: FileTerminal, color: "text-zinc-300" },
  cmd: { icon: FileTerminal, color: "text-zinc-300" },
  sql: { icon: FileSpreadsheet, color: "text-pink-300" },
  pgsql: { icon: PostgresIcon, color: "" },
  csv: { icon: FileSpreadsheet, color: "text-green-300" },
  png: { icon: FileImage, color: "text-purple-300" },
  jpg: { icon: FileImage, color: "text-purple-300" },
  jpeg: { icon: FileImage, color: "text-purple-300" },
  gif: { icon: FileImage, color: "text-purple-300" },
  webp: { icon: FileImage, color: "text-purple-300" },
  svg: { icon: FileImage, color: "text-amber-300" },
  ico: { icon: FileImage, color: "text-purple-300" },
  zip: { icon: FileArchive, color: "text-amber-500" },
  gz: { icon: FileArchive, color: "text-amber-500" },
  tar: { icon: FileArchive, color: "text-amber-500" },
  lock: { icon: FileLock, color: "text-zinc-400" },
};

export function fileIconSpec(path: string): IconSpec {
  const name = fileName(path).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith(".env")) return BY_NAME[".env"];
  return BY_EXTENSION[extension(path)] ?? { icon: File, color: "text-zinc-400" };
}

export function FileIcon({ id, path, folder, open, size = 14, className }: { id: string; path: string; folder?: boolean; open?: boolean; size?: number | string; className?: string }) {
  if (folder) {
    const Icon = open ? FolderOpen : Folder;
    return <Icon id={id} size={size} strokeWidth={1.75} className={cn("shrink-0 text-sky-300/80", className)} />;
  }
  const spec = fileIconSpec(path);
  const Icon = spec.icon;
  return <Icon id={id} size={size} strokeWidth={1.75} className={cn("shrink-0", spec.color, className)} />;
}
