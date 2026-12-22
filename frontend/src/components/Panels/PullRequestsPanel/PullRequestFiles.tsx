import { useMemo, useState } from "react";
import type { PullRequestFile } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { domId } from "../../../lib/tree";
import { useResizableWidth } from "../../../lib/use-resizable-width";
import { DiffPanelView } from "../SourceControlPanel/DiffPanelView";
import { PaneResizer } from "../../PaneResizer";

type PullRequestFilesProps = {
  files: PullRequestFile[];
  truncated: boolean;
};

const STATUS_MARKS: Record<string, { letter: string; className: string; label: string }> = {
  added: { letter: "A", className: "text-emerald-400", label: "Added" },
  removed: { letter: "D", className: "text-red-400", label: "Deleted" },
  modified: { letter: "M", className: "text-amber-300", label: "Modified" },
  renamed: { letter: "R", className: "text-sky-400", label: "Renamed" },
  copied: { letter: "C", className: "text-sky-400", label: "Copied" },
  changed: { letter: "T", className: "text-amber-300", label: "Type changed" },
};

function splitPath(path: string) {
  const index = path.lastIndexOf("/");
  return index < 0 ? { name: path, folder: "" } : { name: path.slice(index + 1), folder: path.slice(0, index) };
}

export function PullRequestFiles({ files, truncated }: PullRequestFilesProps) {
  const pane = useResizableWidth({
    storageKey: "ce-ade.pr-files-width",
    defaultWidth: 280,
    minWidth: 180,
    maxWidth: 700,
    maxFraction: 0.5,
    paneId: "pr-files-pane",
  });
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => (needle ? files.filter((file) => file.path.toLowerCase().includes(needle)) : files), [files, needle]);
  const selected = files.find((file) => file.path === selectedPath) ?? visible[0] ?? null;

  if (files.length === 0) {
    return (
      <p id="pr-files-empty" className="px-4 py-4 text-sm text-zinc-500">
        No changed files.
      </p>
    );
  }

  return (
    <div id="pr-files" className="flex min-h-0 flex-1">
      <section id="pr-files-pane" style={{ width: pane.width }} className="relative flex min-h-0 shrink-0 flex-col border-r border-zinc-800">
        <div id="pr-files-search-wrap" className="border-b border-zinc-800 px-2 py-1.5">
          <input
            id="pr-files-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter files"
            aria-label="Filter changed files"
            className="h-7 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-200 placeholder:text-zinc-600"
          />
        </div>
        <ul id="pr-files-list" className="min-h-0 flex-1 overflow-auto">
          {visible.map((file) => {
            const mark = STATUS_MARKS[file.status] ?? { letter: "?", className: "text-zinc-400", label: file.status };
            const { name, folder } = splitPath(file.path);
            const active = file.path === selected?.path;
            return (
              <li id={domId("pr-file-item", file.path)} key={file.path}>
                <button
                  id={domId("pr-file", file.path)}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                  onClick={() => setSelectedPath(file.path)}
                  className={cn("flex w-full items-center gap-2 px-2 py-1 text-left text-sm hover:bg-zinc-800/80", active && "bg-sky-950/70 hover:bg-sky-950/70")}
                >
                  <span id={domId("pr-file-status", file.path)} title={mark.label} className={cn("w-4 shrink-0 text-center text-xs font-semibold", mark.className)}>
                    {mark.letter}
                  </span>
                  <span id={domId("pr-file-name", file.path)} className="shrink-0 truncate text-zinc-200">
                    {name}
                  </span>
                  {folder ? (
                    <span id={domId("pr-file-folder", file.path)} className="min-w-0 truncate text-xs text-zinc-500">
                      {folder}
                    </span>
                  ) : null}
                  <span id={domId("pr-file-counts", file.path)} className="ml-auto shrink-0 text-[10px] tabular-nums">
                    <span className="text-emerald-400">+{file.additions}</span> <span className="text-red-400">−{file.deletions}</span>
                  </span>
                </button>
              </li>
            );
          })}
          {visible.length === 0 ? (
            <li id="pr-files-no-match" className="px-3 py-2 text-xs text-zinc-500">
              No files match “{query.trim()}”.
            </li>
          ) : null}
          {truncated ? (
            <li id="pr-files-truncated" className="px-3 py-2 text-xs text-zinc-500">
              GitHub returned only the first {files.length} files.
            </li>
          ) : null}
        </ul>
        <PaneResizer id="pr-files-resizer" label="Resize changed files" resizable={pane} />
      </section>
      <DiffPanelView
        patch={selected?.patch ?? ""}
        truncated={false}
        filePath={selected?.path ?? null}
        placeholder={selected?.noPatch ? "GitHub does not show a diff for this file. It may be binary or too large." : undefined}
      />
    </div>
  );
}
