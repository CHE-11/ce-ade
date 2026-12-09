import { FolderGit2, FolderPlus, GitBranchPlus, Pin } from "lucide-react";
import type { Project } from "../../../../types/git";
import { keybindingLabel } from "../../lib/commands";
import { orderedProjects, useProjects } from "../../lib/stores/projects";
import { useEditor } from "../../lib/stores/editor";
import { dirName, fileName } from "../../lib/paths";
import { domId } from "../../lib/tree";
import { AppLogo } from "../AppLogo";
import { Button } from "../Button";
import { FileIcon } from "../Editor/FileIcon";

const SHORTCUTS: [string, string][] = [
  ["Go to file", "Mod+P"],
  ["Run a command", "Mod+Shift+P"],
  ["Search in files", "Mod+Shift+F"],
  ["Ask the agent", "Mod+I"],
  ["Toggle terminal", "Mod+J"],
  ["Toggle side panel", "Mod+B"],
];

type Props = {
  project: Project | null;
  onOpenProject: (id: string) => void;
  onAddProject: () => void;
  onCloneProject: () => void;
};

export function WelcomeView({ project, onOpenProject, onAddProject, onCloneProject }: Props) {
  const projects = useProjects((state) => state.projects);
  const recent = useEditor((state) => state.recent);

  return (
    <div id="welcome-view" className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-10">
      <div id="welcome-content" className="flex w-full max-w-2xl flex-col gap-8">
        <div id="welcome-header" className="flex items-center gap-4">
          <AppLogo id="welcome-logo" className="size-14" />
          <div id="welcome-heading" className="flex flex-col">
            <h1 id="welcome-title" className="text-2xl font-semibold tracking-tight text-zinc-100">
              {project ? project.name : "ce-ade"}
            </h1>
            <p id="welcome-subtitle" className="text-sm text-zinc-500">
              {project ? project.path : "Agentic development environment"}
            </p>
          </div>
        </div>

        {!project ? (
          <div id="welcome-actions" className="flex flex-wrap gap-2">
            <Button id="welcome-add-project" variant="primary" onClick={onAddProject}>
              <FolderPlus id="welcome-add-project-icon" size={15} />
              Add project folder
            </Button>
            <Button id="welcome-clone" onClick={onCloneProject}>
              <GitBranchPlus id="welcome-clone-icon" size={15} />
              Clone repository
            </Button>
          </div>
        ) : null}

        <div id="welcome-columns" className="grid grid-cols-1 gap-8 md:grid-cols-2">
          {project ? (
            <section id="welcome-recent-files" aria-labelledby="welcome-recent-files-title" className="flex flex-col gap-2">
              <h2 id="welcome-recent-files-title" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                Recent files
              </h2>
              {recent.length === 0 ? (
                <p id="welcome-recent-files-empty" className="text-xs text-zinc-600">
                  Files you open show up here.
                </p>
              ) : (
                <ul id="welcome-recent-files-list" className="flex flex-col">
                  {recent.slice(0, 8).map((path) => (
                    <li id={domId("welcome-recent-file", path)} key={path}>
                      <button
                        id={domId("welcome-recent-file-button", path)}
                        type="button"
                        onClick={() => useEditor.getState().openFile(path)}
                        className="flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-zinc-800/70"
                      >
                        <FileIcon id={domId("welcome-recent-file-icon", path)} path={path} />
                        <span id={domId("welcome-recent-file-name", path)} className="shrink-0 text-sky-300">
                          {fileName(path)}
                        </span>
                        <span id={domId("welcome-recent-file-dir", path)} className="truncate text-zinc-600">
                          {dirName(path)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <section id="welcome-projects" aria-labelledby="welcome-projects-title" className="flex flex-col gap-2">
              <h2 id="welcome-projects-title" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                Projects
              </h2>
              {projects.length === 0 ? (
                <p id="welcome-projects-empty" className="text-xs text-zinc-600">
                  Add a folder to start. Each project gets its own editor tabs, terminals, and agent sessions.
                </p>
              ) : (
                <ul id="welcome-projects-list" className="flex flex-col">
                  {orderedProjects(projects)
                    .slice(0, 10)
                    .map((item) => (
                      <li id={domId("welcome-project", item.id)} key={item.id}>
                        <button
                          id={domId("welcome-project-button", item.id)}
                          type="button"
                          onClick={() => onOpenProject(item.id)}
                          className="flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-zinc-800/70"
                        >
                          <FolderGit2 id={domId("welcome-project-icon", item.id)} size={14} className="shrink-0 text-sky-400" />
                          <span id={domId("welcome-project-name", item.id)} className="shrink-0 text-sky-300">
                            {item.name}
                          </span>
                          <span id={domId("welcome-project-path", item.id)} className="truncate text-zinc-600">
                            {item.path}
                          </span>
                          {item.pinned ? <Pin id={domId("welcome-project-pin", item.id)} size={11} className="ml-auto shrink-0 text-zinc-500" /> : null}
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </section>
          )}

          <section id="welcome-shortcuts" aria-labelledby="welcome-shortcuts-title" className="flex flex-col gap-2">
            <h2 id="welcome-shortcuts-title" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Shortcuts
            </h2>
            <dl id="welcome-shortcuts-list" className="flex flex-col gap-1.5">
              {SHORTCUTS.map(([label, binding]) => (
                <div id={domId("welcome-shortcut", label)} key={label} className="flex items-center justify-between gap-4 text-xs">
                  <dt id={domId("welcome-shortcut-label", label)} className="text-zinc-400">
                    {label}
                  </dt>
                  <dd id={domId("welcome-shortcut-keys", label)}>
                    <kbd id={domId("welcome-shortcut-kbd", label)} className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-sans text-[10px] text-zinc-400">{keybindingLabel(binding)}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
