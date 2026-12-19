import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { fileName } from "../../lib/paths";
import { domId } from "../../lib/tree";
import { FileIcon } from "./FileIcon";

type Props = {
  groupId: string;
  projectName: string;
  path: string;
  onReveal: (path: string) => void;
  actions?: ReactNode;
};

export function Breadcrumbs({ groupId, projectName, path, onReveal, actions }: Props) {
  const parts = path.split("/").filter(Boolean);
  return (
    <div id={`breadcrumbs-${groupId}`} className="@container flex h-10 shrink-0 items-center gap-1 border-b border-zinc-800/60 bg-zinc-900 px-3 text-[11px] text-zinc-500">
      <nav id={`breadcrumbs-path-${groupId}`} aria-label="File path" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
        <button
          id={`breadcrumbs-root-${groupId}`}
          type="button"
          onClick={() => onReveal("")}
          className="shrink-0 rounded px-1 hover:bg-zinc-800 hover:text-zinc-200"
        >
          {projectName}
        </button>
        {parts.map((part, index) => {
          const partial = parts.slice(0, index + 1).join("/");
          const last = index === parts.length - 1;
          return (
            <span id={domId(`breadcrumb-${groupId}`, partial)} key={partial} className="flex min-w-0 items-center gap-0.5">
              <ChevronRight id={domId(`breadcrumb-sep-${groupId}`, partial)} size={11} className="shrink-0 text-zinc-600" />
              <button
                id={domId(`breadcrumb-button-${groupId}`, partial)}
                type="button"
                onClick={() => onReveal(partial)}
                className={
                  last
                    ? "flex min-w-0 items-center gap-1 truncate rounded px-1 text-zinc-300 hover:bg-zinc-800"
                    : "shrink-0 truncate rounded px-1 hover:bg-zinc-800 hover:text-zinc-200"
                }
              >
                {last ? <FileIcon id={domId(`breadcrumb-icon-${groupId}`, partial)} path={partial} size={11} /> : null}
                <span id={domId(`breadcrumb-label-${groupId}`, partial)} className="truncate">
                  {last ? fileName(partial) : part}
                </span>
              </button>
            </span>
          );
        })}
      </nav>
      {actions ? (
        <div id={`breadcrumbs-actions-${groupId}`} className="flex shrink-0 items-center gap-1">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
