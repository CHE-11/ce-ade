import { FileInput, FolderGit2, FolderPlus, GitBranchPlus, Pin, Sparkles } from "lucide-react";
import type { Project } from "../../../types/git";
import { cn } from "../lib/cn";
import { shortcutLabel } from "../lib/shortcuts";
import { useSettings } from "../lib/stores/settings";
import { orderedProjects, useProjects } from "../lib/stores/projects";
import { useEditor } from "../lib/stores/editor";
import { useAgents } from "../lib/stores/agents";
import { useOnline } from "../lib/use-online";
import { dirName, fileName } from "../lib/paths";
import { domId } from "../lib/tree";
import { AppLogo } from "./AppLogo";
import { Button } from "./Button";
import { chooseFile } from "../lib/standalone";
import { FileIcon } from "./Editor/FileIcon";

const SHORTCUTS: [string, string][] = [
  ["Go to file", "quick-open"],
  ["Run a command", "command-palette"],
  ["Search in files", "search-files"],
  ["Ask the agent", "agent-focus"],
  ["Open browser", "open-browser"],
  ["Open terminal", "open-terminal"],
  ["Toggle terminal", "toggle-terminal"],
  ["Toggle side panel", "toggle-side"],
];

type Props = {
  project: Project | null;
  onOpenProject: (id: string) => void;
  onAddProject: () => void;
  onCloneProject: () => void;
  onCommand: (id: string) => void;
  isCommandDisabled: (id: string) => boolean;
};

export function WelcomeView({ project, onOpenProject, onAddProject, onCloneProject, onCommand, isCommandDisabled }: Props) {
  const projects = useProjects((state) => state.projects);
  const recent = useEditor((state) => state.recent);
  const keybindings = useSettings((state) => state.keybindings);
  const runtimeReady = useAgents((state) => state.runtime?.ready ?? false);
  const online = useOnline();
  const newAgentShortcut = shortcutLabel("agent-new-chat", keybindings);
  const newAgentDisabled = isCommandDisabled("agent-new-chat");
  const newAgentTitle = !project ? "Open a project to start an agent" : !runtimeReady ? "The agent runtime is not ready" : "Start a new agent chat";

  return (
    <div id="welcome-view" data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto p-6">
      <div id="welcome-content" className="@container m-auto flex w-full max-w-2xl shrink-0 flex-col gap-6">
        <div id="welcome-header" className="flex items-center gap-4">
          <AppLogo id="welcome-logo" className="size-14 shrink-0" />
          <div id="welcome-heading" className="min-w-0">
            <h1 id="welcome-title" title={project?.name} className="truncate text-2xl font-semibold tracking-tight text-zinc-100">
              {project ? project.name : "ce-ade"}
            </h1>
            <p id="welcome-subtitle" title={project?.path} className="truncate text-sm text-zinc-400">
              {project ? project.path : "Agentic development environment"}
            </p>
          </div>
        </div>

        <div id="welcome-actions" className="grid grid-cols-1 gap-2.5 @min-[360px]:grid-cols-2">
          {!project ? (
            <>
              <Button id="welcome-add-project" variant="primary" className="h-11 gap-2" onClick={onAddProject}>
                <FolderPlus id="welcome-add-project-icon" size={16} />
                Add project folder
              </Button>
              <Button id="welcome-clone" className="h-11 gap-2" onClick={onCloneProject} disabled={!online} title={!online ? "Requires an internet connection" : undefined}>
                <GitBranchPlus id="welcome-clone-icon" size={16} />
                Clone repository
              </Button>
            </>
          ) : null}
          <Button id="welcome-open-file" className="h-11 gap-2" onClick={() => void chooseFile()}>
            <FileInput id="welcome-open-file-icon" size={16} />
            Open file…
          </Button>
          <Button
            id="welcome-new-agent"
            variant={newAgentDisabled ? "secondary" : "primary"}
            disabled={newAgentDisabled}
            title={newAgentTitle}
            onClick={() => onCommand("agent-new-chat")}
            className="h-11 gap-2"
          >
            <Sparkles id="welcome-new-agent-icon" size={16} />
            New agent
            {newAgentShortcut ? (
              <kbd id="welcome-new-agent-kbd" className="truncate rounded border border-current/30 px-1.5 py-0.5 font-sans text-xs">
                {newAgentShortcut}
              </kbd>
            ) : null}
          </Button>
        </div>

        <div id="welcome-columns" className="grid grid-cols-1 gap-6 border-t border-zinc-700/60 pt-5 @min-[440px]:grid-cols-2">
          {project ? (
            <section id="welcome-recent-files" aria-labelledby="welcome-recent-files-title" className="flex flex-col gap-2">
              <h2 id="welcome-recent-files-title" className="text-xs font-semibold tracking-widest text-zinc-400 uppercase">
                Recent files
              </h2>
              {recent.length === 0 ? (
                <p id="welcome-recent-files-empty" className="text-xs text-zinc-500">
                  Files you open show up here.
                </p>
              ) : (
                <ul id="welcome-recent-files-list" className="flex flex-col">
                  {recent.slice(0, 8).map((path) => (
                    <li id={domId("welcome-recent-file", path)} key={path}>
                      <button
                        id={domId("welcome-recent-file-button", path)}
                        title={path}
                        type="button"
                        onClick={() => useEditor.getState().openFile(path)}
                        className="flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-zinc-800/70"
                      >
                        <FileIcon id={domId("welcome-recent-file-icon", path)} path={path} />
                        <span id={domId("welcome-recent-file-name", path)} className="max-w-[70%] shrink-0 truncate text-sky-300">
                          {fileName(path)}
                        </span>
                        <span id={domId("welcome-recent-file-dir", path)} className="truncate text-zinc-500">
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
              <h2 id="welcome-projects-title" className="text-xs font-semibold tracking-widest text-zinc-400 uppercase">
                Projects
              </h2>
              {projects.length === 0 ? (
                <p id="welcome-projects-empty" className="text-xs text-zinc-500">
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
                          title={item.path}
                          type="button"
                          onClick={() => onOpenProject(item.id)}
                          className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-zinc-800/70"
                        >
                          <FolderGit2 id={domId("welcome-project-icon", item.id)} size={18} className="shrink-0 text-sky-400" />
                          <span id={domId("welcome-project-details", item.id)} className="flex min-w-0 flex-col gap-0.5">
                            <span id={domId("welcome-project-name", item.id)} className="truncate text-sm font-medium text-sky-300">
                              {item.name}
                            </span>
                            <span id={domId("welcome-project-path", item.id)} className="truncate text-xs text-zinc-400">
                              {item.path}
                            </span>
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
            <h2 id="welcome-shortcuts-title" className="text-xs font-semibold tracking-widest text-zinc-400 uppercase">
              Shortcuts
            </h2>
            <ul id="welcome-shortcuts-list" className="flex flex-col">
              {SHORTCUTS.map(([label, id]) => {
                const binding = shortcutLabel(id, keybindings);
                const disabled = isCommandDisabled(id);
                return (
                  <li id={`welcome-shortcut-item-${id}`} key={id}>
                    <button
                      id={`welcome-shortcut-${id}`}
                      type="button"
                      disabled={disabled}
                      onClick={() => onCommand(id)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-800/70",
                        "disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent",
                      )}
                    >
                      <span id={`welcome-shortcut-${id}-label`}>{label}</span>
                      {binding ? (
                        <kbd id={`welcome-shortcut-${id}-kbd`} className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-sans text-xs text-zinc-400">
                          {binding}
                        </kbd>
                      ) : (
                        <span id={`welcome-shortcut-${id}-unbound`} className="text-xs text-zinc-500">
                          No shortcut
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
