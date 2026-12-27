import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { fileName } from "@/lib/paths";
import { dirtyFile, forgetFile, openFiles, useFiles } from "@/lib/standalone";
import { FileIcon } from "./Editor/FileIcon";

const action = "rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40";
export function RecentFiles({ onOpened }: { onOpened?: () => void }) {
  const recent = useFiles(s => s.recent);
  const active = useFiles(s => s.agentPath);
  const docs = useFiles(s => s.docs);
  if (!recent.length) return null;
  return <div id="recent-files" className="max-h-52 shrink-0 overflow-auto border-b border-zinc-800 p-1">
    {recent.map((path, i) => {
      const doc = docs.get(path);
      return <div id={`recent-file-${i}`} key={path} className={cn("flex items-center rounded", path === active && "bg-sky-500/15")}>
        <button id={`recent-open-${i}`} className={cn(action,"flex min-w-0 flex-1 items-center gap-2")} title={path} onClick={() => void openFiles([path], "agent", onOpened)}>
          <FileIcon id={`recent-icon-${i}`} path={path} />
          <span id={`recent-name-${i}`} className="truncate">{doc && dirtyFile(doc) ? "● " : ""}{fileName(path)}</span>
        </button>
        <button id={`recent-remove-${i}`} className={action} title="Remove from recent files" onClick={() => void forgetFile(path)}><X id={`recent-x-${i}`} size={12}/></button>
      </div>;
    })}
  </div>;
}
