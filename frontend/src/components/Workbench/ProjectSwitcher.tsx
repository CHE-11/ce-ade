import { Check, ChevronDown, FolderGit2, FolderOpen, FolderPlus, Pin, PinOff, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import type { Project } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { orderedProjects, useProjects } from "../../lib/stores/projects";
import { domId } from "../../lib/tree";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";

type Props = {
  active: Project | null;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onClone: () => void;
  onClose: () => void;
};

export function ProjectSwitcher({ active, onOpen, onAdd, onClone, onClose }: Props) {
  const projects = useProjects((state) => state.projects);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [rowMenu, setRowMenu] = useState<{ project: Project; x: number; y: number } | null>(null);

  const toggle = () => {
    if (menu) {
      setMenu(null);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setMenu({ x: rect.left, y: rect.bottom + 4 });
  };

  const run = (work: () => void) => () => {
    setMenu(null);
    setRowMenu(null);
    work();
  };

  return (
    <>
      <button
        id="project-switcher"
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        title={active ? active.path : "Open a project"}
        onClick={toggle}
        className="flex h-7 max-w-64 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-zinc-200 hover:bg-zinc-800"
      >
        <FolderGit2 id="project-switcher-icon" size={15} strokeWidth={1.75} className="shrink-0 text-sky-400" />
        <span id="project-switcher-name" className="truncate font-medium">
          {active ? active.name : "No project"}
        </span>
        <ChevronDown id="project-switcher-chevron" size={13} className="shrink-0 text-zinc-500" />
      </button>
      {menu ? (
        <ContextMenu id="project-menu" label="Projects" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-80">
          {projects.length > 0 ? (
            <div id="project-menu-list" className="max-h-80 overflow-auto">
              {orderedProjects(projects).map((project) => {
                const current = project.id === active?.id;
                return (
                  <button
                    id={domId("project-menu-item", project.id)}
                    key={project.id}
                    type="button"
                    role="menuitem"
                    onClick={run(() => onOpen(project.id))}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setRowMenu({ project, x: event.clientX, y: event.clientY });
                    }}
                    className={cn(
                      "group flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-none",
                      current && "bg-zinc-800/60",
                    )}
                  >
                    <span id={domId("project-menu-check", project.id)} className="flex size-3.5 shrink-0 items-center justify-center text-sky-400">
                      {current ? <Check size={13} /> : project.pinned ? <Pin size={11} className="text-zinc-500" /> : null}
                    </span>
                    <span id={domId("project-menu-text", project.id)} className="flex min-w-0 flex-1 flex-col">
                      <span id={domId("project-menu-name", project.id)} className="truncate text-xs font-medium text-zinc-100">
                        {project.name}
                      </span>
                      <span id={domId("project-menu-path", project.id)} className="truncate text-[11px] text-zinc-500" title={project.path}>
                        {project.path}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p id="project-menu-empty" className="px-2 py-2 text-xs text-zinc-500">
              No projects yet.
            </p>
          )}
          <ContextMenuSeparator id="project-menu-separator" />
          <ContextMenuItem id="project-menu-add" icon={<FolderPlus />} label="Add project folder…" onClick={run(onAdd)} />
          <ContextMenuItem id="project-menu-clone" icon={<FolderOpen />} label="Clone repository…" onClick={run(onClone)} />
          {active ? <ContextMenuItem id="project-menu-close" icon={<X />} label="Close project" onClick={run(onClose)} /> : null}
        </ContextMenu>
      ) : null}
      {rowMenu ? (
        <ContextMenu id="project-row-menu" label="Project actions" x={rowMenu.x} y={rowMenu.y} onClose={() => setRowMenu(null)}>
          <ContextMenuItem
            id="project-row-pin"
            icon={rowMenu.project.pinned ? <PinOff /> : <Pin />}
            label={rowMenu.project.pinned ? "Unpin" : "Pin to top"}
            onClick={run(() => void useProjects.getState().togglePin(rowMenu.project.id))}
          />
          <ContextMenuItem
            id="project-row-remove"
            icon={<Trash2 />}
            label="Remove from list"
            danger
            onClick={run(() => {
              if (rowMenu.project.id === active?.id) onClose();
              void useProjects.getState().remove(rowMenu.project.id);
            })}
          />
        </ContextMenu>
      ) : null}
    </>
  );
}
