import { ArrowUpRight, Bot, FolderGit2, Loader2, Play, Send, SquareTerminal, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { startChat } from "../../lib/agent/chat-message";
import { cn } from "../../lib/cn";
import { fileName, projectKey } from "../../lib/paths";
import { useTasks } from "../../lib/stores/tasks";
import { toastInfo } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import { useChatProviders } from "../Agent/useChatProviders";
import { Button } from "../Button";
import { Combobox } from "../Combobox";
import { setQuickLaunchProject, toggleCard, useDashboardState } from "./dashboard-state";
import { writeDashboardView } from "./dashboard-view";
import { IconButton, ProviderIcon, Segmented } from "./DashboardParts";
import type { Dashboard } from "./useDashboard";

type LaunchMode = "chat" | "task";

type Props = {
  id: string;
  data: Dashboard;
  projectId: string | null;
  onClose: () => void;
};

export function DashboardQuickLaunch({ id, data, projectId, onClose }: Props) {
  const preferredProjectId = useDashboardState((state) => state.quickLaunchProjectId);
  const { agents, labelOf } = useChatProviders();
  const [mode, setMode] = useState<LaunchMode>("chat");
  const [chosenProjectId, setChosenProjectId] = useState<string>(() => preferredProjectId || projectId || data.projects[0]?.id || "");
  const [agent, setAgent] = useState<string>(() => agents[0] ?? "");
  const [prompt, setPrompt] = useState("");
  const [taskName, setTaskName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();

  useEffect(() => {
    if (preferredProjectId && data.places.some((p) => p.id === preferredProjectId)) {
      setChosenProjectId(preferredProjectId);
      setQuickLaunchProject(null);
    }
  }, [preferredProjectId, data.places]);

  useEffect(() => {
    if (!chosenProjectId && (projectId || data.projects[0]?.id)) {
      setChosenProjectId(projectId || data.projects[0]?.id || "");
    }
  }, [chosenProjectId, projectId, data.projects]);

  useEffect(() => {
    if ((!agent || !agents.includes(agent)) && agents[0]) {
      setAgent(agents[0]);
    }
  }, [agent, agents]);

  useEffect(() => {
    if (mode === "chat") inputRef.current?.focus();
  }, [mode]);

  const place = useMemo(
    () => data.places.find((p) => p.id === chosenProjectId) ?? data.projects[0] ?? null,
    [data.places, data.projects, chosenProjectId],
  );

  const loadedTasks = useTasks((state) => (place ? state.loaded[projectKey(place.path)] : undefined));

  useEffect(() => {
    if (mode !== "task" || !place) return;
    if (!loadedTasks) void useTasks.getState().load(place.path);
  }, [mode, place, loadedTasks]);

  const projectTasks = loadedTasks?.tasks ?? [];

  useEffect(() => {
    if (mode !== "task") return;
    if (projectTasks.length && !projectTasks.some((t) => t.name === taskName)) {
      setTaskName(projectTasks[0].name);
    } else if (!projectTasks.length) {
      setTaskName("");
    }
  }, [mode, projectTasks, taskName]);

  const launchChat = async (openAfter: boolean) => {
    const text = prompt.trim();
    if (busy || !place || !agent || !text) return;
    setBusy(true);
    setError("");
    try {
      const created = await startChat(place.path, agent, text);
      setPrompt("");
      data.reload(place.id);
      const cardKey = encodeURIComponent([place.id, created.agent, created.session, created.recordId].join("\0"));
      toggleCard(cardKey, true);
      if (openAfter) {
        await data.openChatAt(place.id, created.agent, created.session);
      } else {
        toastInfo(`Started ${labelOf(agent)} in ${place.name || fileName(place.path)}`, "Chat started");
      }
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const launchTask = async () => {
    if (busy || !place || !taskName) return;
    setBusy(true);
    setError("");
    try {
      await useTasks.getState().run(place.path, taskName);
      toastInfo(`Started "${taskName}" in ${place.name || fileName(place.path)}`, "Task running");
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (mode === "chat") void launchChat(false);
    else void launchTask();
  };

  return (
    <section
      id={id}
      aria-label="Quick Launch"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-3.5 py-3"
    >
      <header id={`${id}-header`} className="mb-2.5 flex flex-wrap items-center gap-2">
        <Segmented
          id={`${id}-mode`}
          label="Quick launch mode"
          value={mode}
          options={[
            { value: "chat" as const, label: "New chat" },
            { value: "task" as const, label: "Run task" },
          ]}
          onChange={(next) => {
            setError("");
            setMode(next);
          }}
        />
        <Combobox
          id={`${id}-project`}
          aria-label="Target project"
          searchLabel="Search projects"
          searchable={data.places.length >= 6}
          value={place?.id ?? ""}
          onValueChange={(value) => {
            setChosenProjectId(value);
            setError("");
          }}
          placeholder="Choose project"
          placeholderIcon={<FolderGit2 id={`${id}-project-placeholder-icon`} size={13} className="shrink-0 text-zinc-400" />}
          iconFor={() => <FolderGit2 id={`${id}-project-icon`} size={13} className="shrink-0 text-zinc-400" />}
          className="h-7 max-w-52 border-zinc-800 bg-zinc-950 font-normal text-zinc-200"
        >
          {data.places.map((item) => (
            <option id={`${id}-project-${item.id}`} key={item.id} value={item.id}>
              {data.projects.some((p) => p.id === item.id) ? item.name || fileName(item.path) : "Workspace · " + item.name}
            </option>
          ))}
        </Combobox>
        {mode === "chat" ? (
          <Combobox
            id={`${id}-provider`}
            aria-label="Agent provider"
            value={agent}
            onValueChange={(value) => {
              setAgent(value);
              setError("");
            }}
            placeholder="Choose provider"
            placeholderIcon={<Bot id={`${id}-provider-placeholder-icon`} size={13} className="shrink-0 text-zinc-400" />}
            iconFor={(value) => <ProviderIcon id={`${id}-provider-${value}-icon`} agent={value} className="size-3.5" />}
            className="h-7 max-w-44 border-zinc-800 bg-zinc-950 font-normal text-zinc-200"
          >
            {agents.map((name) => (
              <option id={`${id}-provider-${name}`} key={name} value={name}>{labelOf(name)}</option>
            ))}
          </Combobox>
        ) : (
          <button
            id={`${id}-open-runs`}
            type="button"
            onClick={() => writeDashboardView({ view: "runs" })}
            className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-1 focus-visible:outline-sky-500"
          >
            <SquareTerminal id={`${id}-open-runs-icon`} size={13} />
            <span id={`${id}-open-runs-label`}>All runs & tasks</span>
            <ArrowUpRight id={`${id}-open-runs-arrow`} size={12} />
          </button>
        )}
        <IconButton id={`${id}-close`} icon={X} label="Close Quick Launch (Esc)" className="ml-auto" onClick={onClose} />
      </header>

      {!place ? (
        <p id={`${id}-no-projects`} className="text-xs text-zinc-400">Add a project first to start a chat or task from the Dashboard.</p>
      ) : mode === "chat" ? (
        <form id={`${id}-chat-form`} onSubmit={handleSubmit} className="flex flex-wrap items-end gap-2">
          <textarea
            id={`${id}-prompt`}
            ref={inputRef}
            rows={1}
            value={prompt}
            disabled={busy || !agent}
            aria-label="Prompt for new agent chat"
            aria-describedby={hintId}
            placeholder={agent ? `Ask ${labelOf(agent)} in ${place.name || fileName(place.path)}…` : "Enable an agent provider in Settings to start a chat"}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              if (event.ctrlKey || event.metaKey) {
                event.preventDefault();
                if (!event.repeat) void launchChat(true);
                return;
              }
              if (event.shiftKey) return;
              event.preventDefault();
              if (!event.repeat) void launchChat(false);
            }}
            className={cn(
              "field-sizing-content max-h-36 min-h-8 min-w-[14rem] flex-1 resize-none rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[13px] leading-[18px] text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-sky-500 disabled:opacity-60",
            )}
          />
          <span id={hintId} className="sr-only">Press Enter to start in background, Ctrl+Enter to start and open in Agent, Shift+Enter for a new line.</span>
          <div id={`${id}-chat-actions`} className="flex items-center gap-1.5">
            <Button
              id={`${id}-start`}
              type="submit"
              size="sm"
              variant="primary"
              disabled={busy || !agent || !prompt.trim()}
              title="Start chat in background (Enter)"
            >
              {busy ? <Loader2 id={`${id}-start-busy`} size={13} className="motion-safe:animate-spin" /> : <Send id={`${id}-start-icon`} size={13} />}
              Start
            </Button>
            <Button
              id={`${id}-start-open`}
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || !agent || !prompt.trim()}
              title="Start chat and switch to Agent (Ctrl+Enter)"
              onClick={() => void launchChat(true)}
            >
              <ArrowUpRight id={`${id}-start-open-icon`} size={13} />
              Start & open
            </Button>
          </div>
        </form>
      ) : (
        <form id={`${id}-task-form`} onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
          {projectTasks.length ? (
            <>
              <Combobox
                id={`${id}-task`}
                aria-label="Project task"
                searchLabel="Search tasks"
                searchable={projectTasks.length >= 6}
                value={taskName}
                onValueChange={setTaskName}
                iconFor={() => <SquareTerminal id={`${id}-task-icon`} size={13} className="shrink-0 text-zinc-400" />}
                className="h-8 min-w-[14rem] flex-1 border-zinc-700 bg-zinc-950 font-normal text-zinc-100"
              >
                {projectTasks.map((task) => (
                  <option id={`${id}-task-${encodeURIComponent(task.name)}`} key={task.name} value={task.name}>
                    {task.name}{task.detail ? ` — ${task.detail}` : ""}
                  </option>
                ))}
              </Combobox>
              <Button id={`${id}-run-task`} type="submit" size="sm" variant="primary" disabled={busy || !taskName}>
                {busy ? <Loader2 id={`${id}-run-busy`} size={13} className="motion-safe:animate-spin" /> : <Play id={`${id}-run-icon`} size={13} />}
                Run task
              </Button>
            </>
          ) : (
            <p id={`${id}-no-tasks`} className="text-xs text-zinc-400">
              {loadedTasks ? "No tasks configured in .ce-ade/tasks.yml for this project." : "Loading project tasks…"}
            </p>
          )}
        </form>
      )}

      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-2 text-xs [overflow-wrap:anywhere] text-red-300">{error}</p>
      ) : null}
    </section>
  );
}
