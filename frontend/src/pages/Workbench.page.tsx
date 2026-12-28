import { ConnectRuntime } from "../components/Panels/ConnectPanel/ConnectPanel";
import { initialMode } from "../lib/window-state";
import { LocalFileEditor } from "../components/ChatMode/LocalFileEditor";
import type { ExplorerChat } from "@/lib/explorer-selection";
import { ChatMode } from "../components/ChatMode/ChatMode";
import { KnowledgeMode } from "../components/KnowledgeMode/KnowledgeMode";
import type { KnowledgePaletteMode } from "../components/KnowledgeMode/KnowledgePalette";
import { CommandViewer } from "../components/Agent/CommandViewer";
import { taskConfigChanged } from "../lib/runtime/task-config";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { FsChanged, IndexStatus } from "../../../types/workbench";
import { ActionConfirmDialog } from "../components/Dialogs/ActionConfirmDialog";
import { NewProjectDialog, useNewProjectDialog } from "../components/Dialogs/NewProjectDialog";
import { focusedCodeEditor } from "../components/Editor/CodeEditor";
import { applyFoldLevel, foldCommands } from "../lib/fold-level";
import { useEndpointerIndex } from "../lib/Endpointer";
import { EditorArea, EditorDropOverlay } from "../components/Editor/EditorArea";
import { EditorPrompts } from "../components/Editor/EditorPrompts";
import { TextFind } from "../components/Find/TextFind";
import { InternetDownBar } from "../components/InternetDownBar";
import { ToastHost } from "../components/Toast";
import { QuickOpen, type QuickOpenPicker } from "../components/QuickOpen/QuickOpen";
import { GitDialogs } from "../components/Panels/SourceControlPanel/GitDialogs";
import { cn } from "../lib/cn";
import { ActivityRail, RailDragGhost } from "../components/ActivityRail";
import { BottomPanel, ClosedBottomPanelDropTarget } from "../components/Panels/BottomPanel/BottomPanel";
import { SidePanel } from "../components/Panels/SidePanel/SidePanel";
import { ProjectsFilesPanel, resolveProjectsExplorerTarget } from "../components/Panels/ProjectsFilesPanel/ProjectsFilesPanel";
import { Splitter } from "../components/Splitter";
import { Dashboard } from "../components/DashboardTab/DashboardTab";
import { ProjectFocusVisible } from "../components/Panels/ProjectsPanel/ProjectsPanel";
import { TopBar, type WorkspaceMode } from "../components/TopBar";
import { WelcomeView } from "../components/WelcomeView";
import { WorkbenchStatusBar } from "../components/StatusBar/WorkbenchStatusBar";
import { AGENT_CONTEXT_EVENT, AGENT_FOCUS_EVENT, type AgentContextRequest } from "../lib/agent-context";
import { openNewAgentChat } from "../lib/reuse-editor-tab";
import { startBrowserAgent } from "../lib/browser-agent";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { chooseFile, closeAgentFile, saveFile, confirmFileExit, dirtyFile, leaveFile, openFiles, restoreFiles, useFiles } from "../lib/standalone";
import { useKeybindings, type Command } from "../lib/commands";
import { applyShortcut } from "../lib/shortcuts";
import { useDevFeedback } from "../lib/dev-feedback";
import { gitChanges } from "../lib/runtime/git-changes";
import { runEditorFile } from "../lib/run-file";
import {
  closeActiveTab,
  closeAllTabs,
  closeAndArchiveActiveTab,
  closeSavedTabs,
  confirmLeaveProject,
  cycleTab,
  requestNewFile,
  revertActive,
  saveActive,
  saveAll,
} from "../lib/editor-actions";
import { disposeDocument, documentsChangedOnDisk } from "../lib/monaco/documents";
import { watchMonacoTheme } from "../lib/monaco/theme";
import { fileName, filePath, joinPath, projectKey, relativeTo, repoForPath, sameProject } from "../lib/paths";
import { useModesWindow } from "../lib/modes-window";
import { useSettingsWindow } from "../lib/settings-window";
import { sessionKey, startAgentEventPump, stopProjectAgents, useAgents } from "../lib/stores/agents";
import { installWindowClose, newWindowCommand } from "../lib/window-lifecycle";
import { startAiChatPump } from "../lib/stores/ai-chat";
import { useProjectIndex } from "../lib/stores/project-index";
import { startTaskPump, useTasks } from "../lib/stores/tasks";
import { activeTabOf, closeProjectTerminals, dirtyPaths, useEditor } from "../lib/stores/editor";
import { LAYOUT_LIMITS, useLayout } from "../lib/stores/layout";
import { useSkills } from "../lib/stores/skills";
import { usePlugins } from "../lib/stores/plugins";
import { CheckoutConflict } from "../components/Dialogs/CheckoutConflict";
import { followSkillsLibrary, useActiveProject, useAllProjectsActive, onProjectClose, useProjects } from "../lib/stores/projects";
import { useSettings } from "../lib/stores/settings";
import { useTranscriptSync } from "../lib/use-transcript-sync";
import { toggleTagRename } from "../lib/monaco/tag-pairs";
import { toggleFileWrap } from "../lib/word-wrap";
import { dismissToast, showToast } from "../lib/stores/toasts";
import { useTerminals } from "../lib/stores/terminals";
import { equalSettings, refreshQueue, withPreferences } from "../lib/settings-sync";
import { appSettings, newWindow, setWindowMode, stopProjectRuntime, takeCliOpen } from "../lib/git-client";
import { addProjectFolders, bindProjectState, openCommandFolders, openSavedProject } from "../lib/open-project";
import { messageOf, missingFolderError } from "../lib/tree";
import { useAppUpdate } from "../lib/use-app-update";
import { useOnline } from "../lib/use-online";
import { useGitUi } from "../lib/use-git-ui";
import { useWorkspace } from "../lib/use-workspace";
import { allProjectsWorkspace, deleteProjectPath, projectGroupWorkspace, indexProject, statPath } from "../lib/workbench-client";
import { acquireProjectWatch, indexWatchedRoots } from "../lib/project-watch";
import { documentChanges } from "../lib/runtime/document-changes";
import { finishInteraction } from "../lib/interaction-metrics";
import { loadWorkspaceState, secondaryWindow } from "../lib/workspace-state";


type QuickOpenState = { open: boolean; initial: string; nonce: number; picker: QuickOpenPicker };
type DeleteFileTarget = { workspace: string; root: string; path: string; absolute: string };

/** The physical Control key. On Windows and Linux that is `Mod`. */
const CTRL = /mac/i.test(navigator.platform) ? "Ctrl" : "Mod";

function useSharedRefresh(ready: boolean, report: (error: string | null) => void) {
  useEffect(() => {
    if (!ready) return;
    const queue = refreshQueue(appSettings, incoming => {
      if (incoming.warning || !incoming.shared) {
        report(incoming.warning ?? "Shared settings are unavailable.");
        return;
      }
      const current = useSettings.getState();
      const agents = withPreferences(current.agents, incoming.agents);
      const settings = current.settings ? {
        ...incoming, agents, projects: incoming.projects, projectGroups: incoming.projectGroups,
        settingsFile: incoming.settingsFile, settingsFolder: incoming.settingsFolder,
        warning: null, shared: true,
      } : incoming;
      if (agents !== current.agents || !equalSettings(current.settings, settings)) {
        current.apply(settings);
        window.dispatchEvent(new Event("config-applied"));
      }
      useProjects.getState().reconcile(incoming.projects, incoming.projectGroups);
      report(null);
    }, error => report(messageOf(error)));
    const stopSettings = useSettings.subscribe((current, previous) => {
      if (current.settings !== previous.settings) queue.invalidate();
    });
    const stopProjects = useProjects.subscribe((current, previous) => {
      if (current.groups !== previous.groups || current.projects !== previous.projects) queue.invalidate();
    });
    const focus = () => { void queue.refresh(); };
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
      queue.invalidate();
      stopProjects();
      stopSettings();
    };
  }, [ready, report]);
}

function useBootstrap() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useSharedRefresh(ready, setError);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await loadWorkspaceState();
        useLayout.getState().hydrate();
        const settings = await useSettings.getState().load();
        if (cancelled) return;
        useProjects.getState().hydrate(settings.projects ?? [], settings.projectGroups, settings.machineGuid);
        if (!secondaryWindow()) {
          await followSkillsLibrary(settings.settingsFolder).catch(error => {
            if (!cancelled) setError(messageOf(error));
          });
        }
        const { projects, activeId } = useProjects.getState();
        const active = projects.find(project => project.id === activeId);
        const sample = import.meta.env.DEV && !secondaryWindow() && import.meta.env.DEV_SAMPLE_PROJECT;
        if (sample) {
          await useProjects.getState().add(sample).catch(error => {
            if (!cancelled) setError(messageOf(error));
          });
        } else if (active?.localPath) {
          await useProjects.getState().ensure(active.path).catch(error => {
            if (!cancelled) setError(messageOf(error));
          });
        }
      } catch (caught) {
        if (cancelled) return;
        setError(messageOf(caught));
        useProjects.getState().hydrate([], undefined);
      } finally {
        if (!cancelled) setReady(true);
      }
      await useAgents.getState().refreshRuntime();
    })();
    const stopPump = startAgentEventPump();
    const stopChat = startAiChatPump();
    const stopTasks = startTaskPump();
    const stopBrowsers = startBrowserAgent();
    const stopTheme = watchMonacoTheme();
    return () => {
      cancelled = true;
      stopPump();
      stopChat();
      stopTasks();
      stopBrowsers();
      stopTheme();
    };
  }, []);

  return { ready, error };
}

export function WorkbenchPage({ launches }: { launches: Awaited<ReturnType<typeof takeCliOpen>> }) {
  const pendingLaunches = useRef(launches);
  const openingDumb = useRef(false);
  const openingKnowledge = useRef(false);
  const openingWorkspace = useRef(false);
  const boot = useBootstrap();
  const active = useActiveProject();
  const projects = useProjects((state) => state.projects);
  const savedProjectCount = projects.length;
  const allProjects = useAllProjectsActive();
  const allProjectsPath = useProjects((state) => state.allProjectsPath);
  const group = useProjects((state) => state.groups.find((item) => item.id === state.activeId) ?? null);
  const groups = useProjects((state) => state.groups);
  const groupPaths = useProjects((state) => state.groupPaths);
  const groupPath = group ? groupPaths[group.id] ?? null : null;
  const projectPath = active?.path ?? groupPath ?? (allProjects ? allProjectsPath : null);
  useEndpointerIndex(projectPath);
  const multiProject = allProjects || group !== null;
  const memberProjects = useMemo(() => group ? projects.filter((project) => group.projectIds.includes(project.id)) : projects, [group, projects]);
  const projectName = active?.name ?? group?.name ?? (allProjects ? "ALL PROJECTS" : "");
  const zen = useLayout((state) => state.zen);
  const leftPane = useLayout(useShallow((state) => ({ open: state.left.open, active: state.left.active, width: state.left.width, count: state.left.order.length })));
  const rightPane = useLayout(useShallow((state) => ({ open: state.right.open, active: state.right.active, width: state.right.width, count: state.right.order.length })));
  const projectsExplorerProjectId = useLayout((state) => state.projectsExplorerProjectId);
  const projectsExplorerWidthStored = useLayout((state) => state.projectsExplorerWidth);
  const projectsExplorerSync = useLayout((state) => state.projectsExplorerSync);
  const activeProjectId = useProjects((state) => state.activeId);
  const bottomOpen = useLayout((state) => state.bottomOpen);
  const bottomDock = useLayout((state) => state.bottomDock);
  const bottomInRail = useLayout((state) => state.bottomInRail);
  const bottomCollapsed = useLayout((state) => state.bottomCollapsed);
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    setMaximized(false);
  }, [bottomOpen, bottomCollapsed, bottomDock]);
  const bottomHeightStored = useLayout((state) => state.bottomHeight);
  const editorProject = useEditor((state) => state.project);
  const idleGroup = useEditor((state) => (projectPath ? "" : state.activeGroup));
  const agentProject = useAgents((state) => state.project);
  const utilityOpen = useEditor((state) => !projectPath && Object.values(state.tabs).some((tab) => tab.kind === "view"));
  const agentCommand = useAgents(
    useShallow((state) => {
      const session = state.states[sessionKey(state.active.agent, state.active.name)];
      return { running: Boolean(session?.running), hasItems: (session?.items.length ?? 0) > 0, hasSession: session !== undefined };
    }),
  );
  const online = useOnline();
  const terminalCount = useTerminals((state) => state.terminals.length);
  const [mode, setMode] = useState<WorkspaceMode>(() => {
    const launch = launches[0]?.mode;
    if (launch === "chat" || launch === "knowledge" || launch === "dashboard" || launch === "agent") return launch;
    return initialMode(getCurrentWindow().label);
  });
  const agentMode = mode === "agent";
  const dashboardMode = mode === "dashboard";
  const chatMode = mode === "chat";
  const knowledgeMode = mode === "knowledge";
  const [chatStarted, setChatStarted] = useState(chatMode);
  const modeRef = useRef(mode);
  const showWorkspace = useCallback((next: "agent" | "chat" | "dashboard") => {
    if (next === "chat") setChatStarted(true);
    modeRef.current = next;
    setMode(next);
  }, []);
  useEffect(() => {
    void setWindowMode(mode).catch(() => {});
  }, [mode]);
  const [localRoot, setLocalRoot] = useState<string>();
  const localRootRef = useRef<string | undefined>(undefined);
  const [localFileScope, setLocalFileScope] = useState<string>();
  const localFileScopeRef = useRef(localFileScope);
  localFileScopeRef.current = localFileScope;
  const [knowledgeRoot, setKnowledgeRoot] = useState<string | undefined>(() => {
    const launch = launches[0];
    // Without a root, Knowledge mode opens the last vault, so a launch with only a file needs its folder here.
    return launch?.mode === "knowledge" ? launch.folders[0] ?? launch.files[0]?.replace(/[\\/][^\\/]+$/, "") : undefined;
  });
  const knowledgeRootRef = useRef(knowledgeRoot);
  knowledgeRootRef.current = knowledgeRoot;
  const [knowledgeFiles, setKnowledgeFiles] = useState<string[]>([]);
  const [knowledgeFileNonce, setKnowledgeFileNonce] = useState(0);
  const [knowledgePalette, setKnowledgePalette] = useState<KnowledgePaletteMode | null>(null);
  const settingsFolder = useSettings(state => state.settings?.settingsFolder);
  useTranscriptSync(active?.localPath && active.path === agentProject ? active.path : null, settingsFolder);
  const [knowledgeStarted, setKnowledgeStarted] = useState(knowledgeMode);
  const [explorerChat, setExplorerChat] = useState<ExplorerChat>();
  useEffect(() => {
    const open = (event: Event) => {
      setExplorerChat((event as CustomEvent<ExplorerChat>).detail);
      showWorkspace("chat");
    };
    window.addEventListener("ce-ade-open-explorer-chat", open);
    return () => window.removeEventListener("ce-ade-open-explorer-chat", open);
  }, [showWorkspace]);
  const [gitToken, setGitToken] = useState("0");
  const [quick, setQuick] = useState<QuickOpenState>({ open: false, initial: "", nonce: 0, picker: null });
  const [pendingDelete, setPendingDelete] = useState<DeleteFileTarget | null>(null);
  const [deletingFile, setDeletingFile] = useState(false);
  const [explorerReveal, setExplorerReveal] = useState<{ path: string; nonce: number; expand?: boolean } | null>(null);
  const [searchSeed, setSearchSeed] = useState<{ text: string; nonce: number } | null>(null);
  const [agentFocus, setAgentFocus] = useState(0);
  const [leftWidth, setLeftWidth] = useState(leftPane.width);
  const [rightWidth, setRightWidth] = useState(rightPane.width);
  const [projectsExplorerWidth, setProjectsExplorerWidth] = useState(projectsExplorerWidthStored);
  const [bottomHeight, setBottomHeight] = useState(bottomHeightStored);

  const roots = useMemo(() => multiProject ? memberProjects.filter((project) => project.localPath).map((project) => project.path) : projectPath ? [projectPath] : [], [multiProject, memberProjects, projectPath]);
  const rootsKey = JSON.stringify(roots);
  useEffect(() => { finishInteraction("project"); }, [projectPath]);
  const addProject = useCallback(async (path: string, source?: "picker") => {
    if (source === "picker") return addProjectFolders([path]);
    const current = useProjects.getState();
    const existing = current.projects.find((project) => project.localPath && sameProject(project.path, path));
    if (existing && existing.id === current.activeId) return;
    if (!(await confirmLeaveProject())) return;
    await useProjects.getState().add(path);
  }, []);
  const workspace = useWorkspace({ roots, onAddProject: addProject });
  const agentPath = useFiles(s => s.agentPath);
  useEffect(() => {
    if (agentPath) useLayout.getState().showTool("projects");
  }, [agentPath]);
  const standalone = useFiles(s => s.active);
  const fileOpenNonce = useFiles(s => s.openNonce);
  useEffect(() => {
    if (!standalone) return;
    const root = localRootRef.current;
    if (root && relativeTo(root, standalone) === null) {
      localRootRef.current = undefined;
      setLocalRoot(undefined);
    }
    if (!localRootRef.current) {
      localFileScopeRef.current = standalone;
      setLocalFileScope(standalone);
    }
    showWorkspace("chat");
  }, [standalone, fileOpenNonce, showWorkspace]);
  useEffect(() => {
    let disposed = false;
    const stop = getCurrentWebview().onDragDropEvent(({payload}) => {
      if (disposed || payload.type !== "drop" || document.querySelector("[aria-modal=true]")) return;
      const target = document.elementFromPoint(payload.position.x / window.devicePixelRatio, payload.position.y / window.devicePixelRatio);
      if (target?.closest("#local-chat-editor, #welcome-view, #editor-area") && !target.closest("[id*='composer'],[id*='chat-panel'],[id*='projects-tree'],[id*='explorer-panel']")) {
        void openFiles(payload.paths);
      }
    });
    return () => { disposed = true; void stop.then(fn => fn()); };
  }, []);
  const ui = useGitUi(workspace);
  const updates = useAppUpdate();

  useEffect(() => {
    if (!boot.ready || projects.length < 2) return;
    let current = true;
    void allProjectsWorkspace(projects.filter((project) => project.localPath).map((project) => project.path))
      .then((path) => {
        if (current) useProjects.getState().setAllProjectsPath(path);
      })
      .catch((caught) => {
        const message = messageOf(caught);
        if (current && !missingFolderError(message)) workspace.reportError(message);
      });
    return () => { current = false; };
  }, [boot.ready, projects]);

  useEffect(() => {
    if (!boot.ready) return;
    for (const item of groups) {
      const paths = item.projectIds.flatMap((id) => {
        const project = projects.find((entry) => entry.id === id);
        return project?.localPath ? [project.path] : [];
      });
      void projectGroupWorkspace(item.id, paths)
        .then((path) => useProjects.getState().setGroupPath(item.id, path))
        .catch((caught) => workspace.reportError(messageOf(caught)));
    }
  }, [boot.ready, groups, projects]);

  useEffect(() => setLeftWidth(leftPane.width), [leftPane.width]);
  useEffect(() => setRightWidth(rightPane.width), [rightPane.width]);
  useEffect(() => setProjectsExplorerWidth(projectsExplorerWidthStored), [projectsExplorerWidthStored]);
  useEffect(() => {
    if (!projectsExplorerSync || !projectsExplorerProjectId || !activeProjectId) return;
    if (projectsExplorerProjectId === activeProjectId) return;
    useLayout.getState().syncProjectsExplorer(activeProjectId);
  }, [projectsExplorerSync, projectsExplorerProjectId, activeProjectId]);
  useEffect(() => setBottomHeight(bottomHeightStored), [bottomHeightStored]);

  useEffect(() => {
    const local = chatMode ? localRoot ?? localFileScope : knowledgeMode ? knowledgeRoot : undefined;
    const name = dashboardMode ? "Dashboard" : knowledgeMode ? (knowledgeRoot ? fileName(knowledgeRoot) || knowledgeRoot : "Knowledge") : local ? fileName(local) || local : projectName;
    const base = name ? `ce-ade - ${name}` : "ce-ade";
    document.title = import.meta.env.DEV ? `${base} (DEV MODE)` : base;
  }, [dashboardMode, chatMode, knowledgeMode, knowledgeRoot, localRoot, localFileScope, projectName]);

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  useEffect(() => {
    if (!boot.ready) return;
    let cancel = false;
    let unlisten: (() => void) | null = null;
    let applying = Promise.resolve();
    let restored = false;
    const apply = () => {
      applying = applying.then(async () => {
        if (cancel) return;
        const incoming = await takeCliOpen();
        pendingLaunches.current.push(...incoming);
        if (cancel) return;
        const requests = pendingLaunches.current.splice(0);
        if (!restored) {
          restored = true;
          const previousFile = restoreFiles();
          if (!requests.length && previousFile && modeRef.current !== "dashboard") await openFiles([previousFile]);
        }
        for (const { folders, files, errors, forwarded, mode } of requests) {
          if (cancel) return;
          if (mode === "dumb") {
            await newWindow("dumb", { folders, files, errors, mode, forwarded: false });
            continue;
          }
          if (errors.length) workspaceRef.current.reportError(errors.join(" "));
          if (mode === "knowledge") {
            const roots = folders.length ? folders : files[0] ? [files[0].replace(/[\\/][^\\/]+$/, "")] : [];
            if (!roots.length) {
              if (forwarded && modeRef.current !== "knowledge") {
                await newWindow("knowledge", { folders: [], files: [], errors: [], mode: "knowledge", forwarded: false });
                continue;
              }
              modeRef.current = "knowledge";
              setMode("knowledge");
              setKnowledgeStarted(true);
              continue;
            }
            for (const [index, folder] of roots.entries()) {
              if (index > 0 || (forwarded && (modeRef.current !== "knowledge" || knowledgeRootRef.current))) {
                await newWindow("knowledge", { folders: folder ? [folder] : [], files: index === 0 ? files : [], errors: [], mode: "knowledge", forwarded: false });
                continue;
              }
              if (folder) {
                knowledgeRootRef.current = folder;
                setKnowledgeRoot(folder);
              }
              modeRef.current = "knowledge";
              setMode("knowledge");
              setKnowledgeStarted(true);
              if (files.length) {
                setKnowledgeFiles(files);
                setKnowledgeFileNonce(nonce => nonce + 1);
              }
            }
            continue;
          }
          if (mode && !folders.length && !files.length) {
            showWorkspace(mode);
            continue;
          }
          if (folders.length && mode !== "chat") {
            showWorkspace("agent");
            await openCommandFolders(folders);
          }
          if (files.length && mode === "agent") {
            showWorkspace("agent");
            await openFiles(files, "agent");
            continue;
          }
          const targets = (mode === "chat" ? folders : []).map(root => ({ folders: [root], files: [] as string[] }));
          if (files.length) targets.push({ folders: [], files });
          for (const [index, target] of targets.entries()) {
            if (index > 0 || (forwarded && (modeRef.current !== "chat" || localRootRef.current || localFileScopeRef.current))) {
              await newWindow("chat", { ...target, mode: "chat", errors: [], forwarded: false });
              continue;
            }
            leaveFile();
            localRootRef.current = target.folders[0];
            setLocalRoot(localRootRef.current);
            showWorkspace("chat");
            if (target.files.length) {
              await openFiles(target.files);
              localFileScopeRef.current = useFiles.getState().active || undefined;
              setLocalFileScope(localFileScopeRef.current);
            }
          }
        }
      }).catch(caught => {
        if (!cancel) workspaceRef.current.reportError(messageOf(caught));
      });
    };
    void listen("cli-open", () => {
      void apply();
    }, { target: getCurrentWindow().label })
      .then((stop) => {
        if (cancel) stop();
        else {
          unlisten = stop;
          void apply();
        }
      })
      .catch((caught) => {
        if (!cancel) workspaceRef.current.reportError(messageOf(caught));
        void apply();
      });
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [boot.ready, showWorkspace]);

  useEffect(() => onProjectClose(project => {
    const shutdown = Promise.all([
      stopProjectAgents(project),
      stopProjectRuntime(project),
    ]);
    void shutdown.catch(error => workspaceRef.current.reportError(messageOf(error)));
    closeProjectTerminals(project);
    const panel = useTerminals.getState();
    for (const tab of panel.terminals) {
      if (tab.project === projectKey(project)) panel.remove(tab.key);
    }
  }), []);

  useEffect(() => installWindowClose(
    () => Object.values(useAgents.getState().states).some(s => s.running || s.queue.length),
    async () => {
      if (![...useFiles.getState().docs.values()].some(doc => dirtyFile(doc) || doc.saving) &&
          !dirtyPaths(useEditor.getState().docs).length) return true;
      return await confirmFileExit() && await confirmLeaveProject("close this window");
    },
    message => workspaceRef.current.reportError(message),
  ), []);

  useEffect(() => {
    if (!boot.ready) return;
    useSkills.getState().setProject(multiProject ? null : projectPath);
  }, [boot.ready, projectPath, multiProject]);

  useLayoutEffect(() => {
    if (!boot.ready) return;
    bindProjectState(projectPath);
  }, [boot.ready, projectPath, editorProject, agentProject]);

  useEffect(() => {
    useProjectIndex.getState().setStatus(null);
    if (!projectPath) return;
    let current = true;
    const watched = [...new Map((multiProject ? roots : [projectPath]).map(root => [projectKey(root), root])).values()];
    const leases = new Map(watched.map((root) => [root, acquireProjectWatch(root)]));
    const ensureIndex = async (root: string) => {
      await leases.get(root)?.ready;
      if (!current) {
        return { project: projectKey(root), ready: false, count: 0, truncated: false };
      }
      return indexProject(root);
    };
    if (multiProject) {
      void indexWatchedRoots(watched, () => current, ensureIndex).then(({ indexed, errors }) => {
        if (!current) return;
        if (errors.length) workspaceRef.current.reportError(messageOf(errors[0]));
        useProjectIndex.getState().setStatus({ project: projectKey(projectPath), ready: !errors.length && indexed.every((item) => item.ready), count: indexed.reduce((sum, item) => sum + item.count, 0), truncated: indexed.some((item) => item.truncated) });
      });
    } else {
      void ensureIndex(projectPath)
        .then((status) => {
          if (current) useProjectIndex.getState().setStatus(status);
        })
        .catch((caught) => {
          const message = messageOf(caught);
          if (current && !missingFolderError(message)) workspaceRef.current.reportError(message);
        });
    }
    return () => {
      current = false;
      for (const lease of leases.values()) lease.release();
    };
  }, [projectPath, multiProject, rootsKey]);

  const listenerTargetRef = useRef({ projectPath, multiProject, roots });
  listenerTargetRef.current = { projectPath, multiProject, roots };
  const resetListenersRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let active = true;
    let generation = 0;
    let ignoreRevision = 0;
    const documents = documentChanges(paths => {
      const target = listenerTargetRef.current.projectPath;
      if (active && target) void documentsChangedOnDisk(target, paths);
    });
    const indexTimers = new Map<string, number>();
    const indexing = new Set<string>();
    const indexDirty = new Set<string>();
    const changes = gitChanges(() => {
      // Ordinary saves can change a patch without changing HEAD or the index.
      const editor = useEditor.getState();
      if (editor.groups.some(group => {
        const tab = group.active && editor.tabs[group.active];
        return tab && tab.kind === "changes" && tab.mode === "git";
      })) setGitToken(String(Date.now()));
      return workspaceRef.current.checkForChanges();
    });
    let tasksTimer = 0;

    const resetPending = () => {
      generation += 1;
      documents.reset();
      changes.reset();
      window.clearTimeout(tasksTimer);
      tasksTimer = 0;
      for (const timer of indexTimers.values()) window.clearTimeout(timer);
      indexTimers.clear();
      indexing.clear();
      indexDirty.clear();
    };
    resetListenersRef.current = resetPending;

    const onIndex = (status: IndexStatus) => {
      const targetProject = listenerTargetRef.current.projectPath;
      if (targetProject && status.project === projectKey(targetProject)) {
        useProjectIndex.getState().setStatus(status);
      }
    };

    const scheduleIndex = (root: string, gen: number) => {
      if (indexing.has(root)) {
        indexDirty.add(root);
        return;
      }
      const existing = indexTimers.get(root);
      if (existing) window.clearTimeout(existing);
      indexTimers.set(
        root,
        window.setTimeout(() => {
          indexTimers.delete(root);
          if (!active || gen !== generation) return;
          indexing.add(root);
          void indexProject(root)
            .catch((caught) => workspaceRef.current.reportError(messageOf(caught)))
            .finally(() => {
              indexing.delete(root);
              if (active && gen === generation && indexDirty.delete(root)) scheduleIndex(root, gen);
            });
        }, 1500),
      );
    };

    const scheduleTasksLoad = (delayMs: number) => {
      if (tasksTimer) window.clearTimeout(tasksTimer);
      const targetProject = listenerTargetRef.current.projectPath;
      const gen = generation;
      if (!targetProject) return;
      tasksTimer = window.setTimeout(() => {
        tasksTimer = 0;
        if (!active || gen !== generation) return;
        void useTasks.getState().load(targetProject).catch((caught) => {
          const message = messageOf(caught);
          if (!missingFolderError(message)) workspaceRef.current.reportError(message);
        });
      }, delayMs);
    };

    const stops = [
      listen("browser-new-tab", () => {
        if (!active) return;
        const command = commandsRef.current.find((item) => item.id === "new-tab");
        if (command && !command.disabled && command.keybinding === "Mod+Shift+N") command.run();
      }),
      listen("browser-quick-open", () => {
        if (!active) return;
        const command = commandsRef.current.find((item) => item.id === "quick-open");
        if (command && !command.disabled) command.run();
      }),
      listen<IndexStatus>("index-progress", (event) => onIndex(event.payload)),
      listen<IndexStatus>("index-ready", (event) => onIndex(event.payload)),
      listen("index-ignore-changed", () => {
        const { projectPath: currentProject, multiProject: currentMulti, roots: currentRoots } = listenerTargetRef.current;
        if (!currentProject) return;
        const key = projectKey(currentProject);
        const gen = generation;
        useProjectIndex.getState().setStatus({ project: key, ready: false, count: 0, truncated: false });
        const revision = ++ignoreRevision;
        const current = () => active && gen === generation && revision === ignoreRevision;
        void indexWatchedRoots(currentRoots, current, root => indexProject(root)).then(({ indexed, errors }) => {
          if (!current()) return;
          if (errors.length) workspaceRef.current.reportError(messageOf(errors[0]));
          if (currentMulti) {
            useProjectIndex.getState().setStatus({ project: key, ready: indexed.length === currentRoots.length && indexed.every((item) => item.ready), count: indexed.reduce((sum, item) => sum + item.count, 0), truncated: indexed.some((item) => item.truncated) });
          } else if (indexed[0]) {
            useProjectIndex.getState().setStatus(indexed[0]);
          }
        });
      }),
      listen<FsChanged>("fs-changed", (event) => {
        const { projectPath: currentProject, multiProject: currentMulti, roots: currentRoots } = listenerTargetRef.current;
        if (!currentProject) return;
        const payload = event.payload;
        if (!currentMulti && !sameProject(payload.project, currentProject)) return;
        if (currentMulti && !currentRoots.some((root) => sameProject(root, payload.project))) return;
        if (payload.overflow) {
          scheduleIndex(payload.project, generation);
          documents.append(null);
        } else {
          const paths = currentMulti ? payload.paths.map((path) => joinPath(payload.project, path)) : payload.paths;
          documents.append(paths);
        }
        changes.schedule();
        if (payload.git) setGitToken(String(Date.now()));
        if (!currentMulti) {
          const tasksTouched = taskConfigChanged(payload.paths);
          if (tasksTouched) scheduleTasksLoad(150);
          else if (payload.overflow) scheduleTasksLoad(1500);
        }
      }),
    ];
    return () => {
      active = false;
      resetListenersRef.current = null;
      resetPending();
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => () => {
    resetListenersRef.current?.();
  }, [projectPath, multiProject, rootsKey]);

  useEffect(() => {
    if (!boot.ready || !projectPath || multiProject) return;
    void useTasks.getState().load(projectPath).catch((caught) => {
      const message = messageOf(caught);
      if (!missingFolderError(message)) workspaceRef.current.reportError(message);
    });
  }, [boot.ready, projectPath, multiProject]);

  useEffect(() => {
    if (!projectPath || multiProject || workspace.activePath || workspace.repos.length === 0) return;
    const root = workspace.repos.find((repo) => sameProject(repo.path, projectPath)) ?? workspace.repos[0];
    workspace.selectRepo(root.path, "replace");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath, multiProject, workspace.activePath, workspace.repos]);

  const focusAgent = useCallback(() => {
    const { agent, name } = useAgents.getState().active;
    useEditor.getState().openAgent(agent, name);
    setAgentFocus((nonce) => nonce + 1);
  }, []);

  useEffect(() => {
    const onContext = (event: Event) => {
      const detail = (event as CustomEvent<AgentContextRequest>).detail;
      if (!detail?.contexts.length) return;
      const agents = useAgents.getState();
      if (detail.newChatForProject) {
        if (!agents.project || !sameProject(agents.project, detail.newChatForProject)) return;
        if (!openNewAgentChat(agents.active.agent)) return;
      }
      const { agent, name: session } = useAgents.getState().active;
      for (const context of detail.contexts) agents.addContext(context, undefined, { agent, session });
      if (!detail.newChatForProject) focusAgent();
    };
    window.addEventListener(AGENT_CONTEXT_EVENT, onContext);
    return () => window.removeEventListener(AGENT_CONTEXT_EVENT, onContext);
  }, [focusAgent]);

  useEffect(() => {
    const onFocusRequest = () => setAgentFocus((nonce) => nonce + 1);
    window.addEventListener(AGENT_FOCUS_EVENT, onFocusRequest);
    return () => window.removeEventListener(AGENT_FOCUS_EVENT, onFocusRequest);
  }, []);

  const repoPaths = useMemo(() => workspace.repos.map((repo) => repo.path), [workspace.repos]);
  const projectPathRef = useRef(projectPath);
  projectPathRef.current = projectPath;
  const repoPathsRef = useRef(repoPaths);
  repoPathsRef.current = repoPaths;
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const commandsRef = useRef<Command[]>([]);

  const openQuick = (initial: string, picker: QuickOpenPicker = null) =>
    setQuick((current) => ({ open: true, initial, nonce: current.nonce + 1, picker }));
  const revealInExplorer = useCallback((path: string, expand = false) => {
    useLayout.getState().showTool("explorer");
    setExplorerReveal((current) => ({ path, expand, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  const searchInFiles = (text?: string) => {
    useLayout.getState().showTool("search");
    let seed = text;
    if (seed === undefined) {
      const editor = focusedCodeEditor();
      const selection = editor?.getSelection();
      const model = editor?.getModel();
      const selected = selection && model && !selection.isEmpty() ? model.getValueInRange(selection) : "";
      seed = selected.includes("\n") ? "" : selected;
    }
    setSearchSeed((current) => ({ text: seed ?? "", nonce: (current?.nonce ?? 0) + 1 }));
  };
  const openTerminal = useCallback((cwd?: string) => {
    const target = projectPathRef.current;
    if (!target) return;
    useTerminals.getState().add(target, cwd);
    useLayout.getState().showTool("terminal");
  }, []);
  const openDiffForAgent = useCallback((path: string) => {
    const target = projectPathRef.current;
    if (!target) return;
    const match = repoForPath(repoPathsRef.current, target, path);
    if (match) useEditor.getState().openDiff(match.repo, { path: match.path, status: "modified" });
    else useEditor.getState().openFile(path);
  }, []);
  const switchProject = useCallback(async (id: string) => {
    await openSavedProject(id);
  }, []);
  const handleAddProject = useCallback(() => {
    void workspaceRef.current.chooseFolder();
  }, []);
  useSettingsWindow({
    project: editorProject,
    selectedPrompt: workspace.selectedPrompt,
    lastCheck: updates.lastCheck,
    checkingUpdates: updates.checking || updates.installing,
    onSaved(settings) {
      void workspace.applyAppSettings(settings);
      ui.bumpSecurityPlan();
      useSettings.getState().apply(settings);
      useProjects.getState().reconcile(settings.projects, settings.projectGroups);
    },
    onAiSaved: () => void workspace.refreshAi(),
    settingsDialog: updates.settingsDialog,
    onCheck: updates.checkForUpdate,
    onDismissUpdate: updates.dismiss,
    onInstallUpdate: updates.install,
    report: workspace.reportError,
  });
  useModesWindow({
    onSaved(settings) {
      void workspace.applyAppSettings(settings);
      useSettings.getState().apply(settings);
    },
    report: workspace.reportError,
  });
  const handleOpenAgentSettings = useCallback(() => {
    uiRef.current.openSettings("agents");
  }, []);
  const handleCloneProject = useCallback(() => {
    uiRef.current.setCloneRepoOpen(true);
  }, []);
  const closeProject = async () => {
    if (!(await confirmLeaveProject("close the project"))) return;
    useProjects.getState().close();
  };
  const runEditorAction = (actionId: string) => {
    const editor = focusedCodeEditor();
    if (!editor) return;
    editor.focus();
    void editor.getAction(actionId)?.run();
  };

  const busy = ui.busy;
  const hasProject = projectPath !== null;
  const hasSingleProject = active !== null;
  const hasActive = !multiProject && workspace.activePath !== null;
  const hasRepos = !multiProject && workspace.repos.length > 0;
  const hasTabs = useEditor((state) => Object.keys(state.tabs).length > 0);
  const activeFilePath = useEditor((state) => {
    const tab = activeTabOf(state);
    return tab?.kind === "file" ? tab.path : null;
  });
  const canRunFile = activeFilePath !== null;
  const wrapPath = useEditor(state => {
    const tab = activeTabOf(state);
    return tab?.kind === "file" || tab?.kind === "diff" || tab?.kind === "skill" ? tab.path : null;
  });
  const activeFileAbsolute = projectPath && activeFilePath ? filePath(projectPath, activeFilePath) : null;
  const deleteLocation = projectPath && activeFileAbsolute && repoForPath(
    roots.filter((root) => projectKey(activeFileAbsolute).startsWith(`${projectKey(root)}/`)),
    projectPath,
    activeFileAbsolute,
  );
  const deleteTarget = pendingDelete && pendingDelete.workspace === projectPath ? pendingDelete : null;
  const deleteHasEdits = useEditor((state) => Boolean(deleteTarget && state.project === deleteTarget.workspace &&
    Object.values(state.docs).some((doc) => doc.dirty && sameProject(filePath(deleteTarget.workspace, doc.path), deleteTarget.absolute))));
  const keybindings = useSettings((state) => state.keybindings);

  const confirmDeleteFile = async () => {
    if (!deleteTarget || deletingFile || useEditor.getState().project !== deleteTarget.workspace) return;
    setPendingDelete(null);
    setDeletingFile(true);
    try {
      const stat = await statPath(deleteTarget.root, deleteTarget.path);
      if (stat.folder) throw new Error("The selected path is now a folder.");
      await deleteProjectPath(deleteTarget.root, deleteTarget.path);
      const editor = useEditor.getState();
      if (editor.project !== deleteTarget.workspace) return;
      const matchesFile = (path: string) => sameProject(filePath(deleteTarget.workspace, path), deleteTarget.absolute);
      const tabs = Object.values(editor.tabs).filter((tab) =>
        (tab.kind === "file" && matchesFile(tab.path)) ||
        (tab.kind === "diff" && matchesFile(joinPath(tab.repo, tab.path))),
      );
      editor.closeTabs(tabs.map((tab) => tab.id));
      for (const path of Object.keys(editor.docs)) {
        if (matchesFile(path)) disposeDocument(deleteTarget.workspace, path);
      }
    } catch (caught) {
      workspace.reportError(messageOf(caught));
    } finally {
      setDeletingFile(false);
    }
  };

  const openWindow = newWindowCommand(mode, message => workspace.reportError(message));
  const commands: Command[] = ([
    openWindow,
    ...foldCommands.map(({ id, label, group, level }) => ({
      id, label, group, disabled: !canRunFile,
      run: () => void applyFoldLevel(focusedCodeEditor(), level, useSettings.getState().editor.foldSubLevels),
    })),
    { id: "show-connect", label: "Show Connect", group: "View", keywords: "mobile chat phone pair QR relay", run: () => useLayout.getState().toggleTool("connect") },
    { id: "show-endpointer", label: "Show Endpointer", group: "View", keywords: "routes api endpoints", run: () => useLayout.getState().toggleTool("endpointer") },
    { id: "quick-open", label: "Go to file", group: "Go", keybinding: "Mod+P", global: true, disabled: !hasProject, run: () => openQuick("") },
    { id: "command-palette", label: "Show all commands", group: "View", keybinding: "Mod+Shift+P", global: true, run: () => openQuick(">") },
    { id: "go-to-line", label: "Go to line", group: "Go", keybinding: "Mod+G", disabled: !hasTabs, run: () => openQuick(":") },
    { id: "go-to-symbol", label: "Go to symbol in file", group: "Go", keybinding: "Mod+Shift+O", disabled: !hasTabs, run: () => openQuick("@") },
    { id: "next-tab", label: "Next tab", group: "Go", keybinding: `${CTRL}+Tab`, global: true, run: () => cycleTab(1) },
    { id: "previous-tab", label: "Previous tab", group: "Go", keybinding: `${CTRL}+Shift+Tab`, global: true, run: () => cycleTab(-1) },
    { id: "next-tab-page", label: "Next tab (page)", group: "Go", keybinding: "Mod+PageDown", global: true, run: () => cycleTab(1) },
    { id: "previous-tab-page", label: "Previous tab (page)", group: "Go", keybinding: "Mod+PageUp", global: true, run: () => cycleTab(-1) },

    { id: "new-tab", label: "New tab", group: "File", keybinding: "Mod+Shift+N", global: true, disabled: !hasProject, run: () => {
      const trigger = document.getElementById(`editor-tab-new-${useEditor.getState().activeGroup}-chevron`);
      if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
    } },
    { id: "new-file", label: "New file", group: "File", global: true, disabled: !hasSingleProject, run: () => requestNewFile(false) },
    { id: "new-folder", label: "New folder", group: "File", disabled: !hasSingleProject, run: () => requestNewFile(true) },
    { id: "delete-file", label: "Delete file", group: "File", keywords: "remove trash recycle bin", disabled: !deleteLocation || deletingFile, run: () => {
      if (!projectPath || !activeFileAbsolute || !deleteLocation || useEditor.getState().project !== projectPath) return;
      setPendingDelete({ workspace: projectPath, root: deleteLocation.repo, path: deleteLocation.path, absolute: activeFileAbsolute });
    } },
    { id: "save", label: "Save", group: "File", keybinding: "Mod+S", global: true, disabled: !agentPath && !hasTabs, run: () => agentPath ? void saveFile(agentPath) : void saveActive() },
    { id: "save-all", label: "Save all", group: "File", keybinding: "Mod+K S", global: true, disabled: !hasTabs, run: () => void saveAll() },
    { id: "revert", label: "Revert file", group: "File", keywords: "discard reload undo changes", disabled: !hasTabs, run: () => void revertActive() },
    { id: "close-tab", label: "Close tab", group: "File", keybinding: "Mod+W", global: true, disabled: !agentPath && !hasTabs, run: agentPath ? closeAgentFile : closeActiveTab },
    { id: "close-archive-tab", label: "Close and archive tab", group: "File", keybinding: "Mod+Shift+W", global: true, disabled: !hasTabs, run: closeAndArchiveActiveTab },
    { id: "close-saved", label: "Close saved tabs", group: "File", keybinding: "Mod+K U", disabled: !hasTabs, run: () => void closeSavedTabs() },
    { id: "close-all", label: "Close all tabs", group: "File", keybinding: "Mod+K W", disabled: !hasTabs, run: () => void closeAllTabs() },

    { id: "format", label: "Format document", group: "Edit", keybinding: "Shift+Alt+F", disabled: !hasTabs, run: () => runEditorAction("editor.action.formatDocument") },
    { id: "find", label: "Find in file", group: "Edit", disabled: !hasTabs, run: () => runEditorAction("actions.find") },
    { id: "replace", label: "Replace in file", group: "Edit", disabled: !hasTabs, run: () => runEditorAction("editor.action.startFindReplaceAction") },
    { id: "search-files", label: "Search in files", group: "Edit", keybinding: "Mod+Shift+F", global: true, disabled: savedProjectCount === 0, run: () => searchInFiles() },
    { id: "replace-files", label: "Replace in files", group: "Edit", keybinding: "Mod+Shift+H", global: true, disabled: savedProjectCount === 0, run: () => searchInFiles() },

    { id: "split-editor", label: "Split editor right", group: "View", keybinding: "Mod+Backslash", disabled: !hasTabs, run: () => useEditor.getState().splitRight() },
    { id: "toggle-auto-rename-tag", label: "Toggle Auto Rename Tag", group: "Edit", keywords: "paired tags linked editing html xml jsx tsx", run: () => {
      const { editor, saveEditor } = useSettings.getState();
      void saveEditor({ ...editor, ...toggleTagRename(editor) })
        .catch(caught => workspace.reportError(messageOf(caught)));
    } },
    { id: "toggle-word-wrap", label: "Toggle word wrap", group: "View", keywords: "wrap lines editor extension", disabled: !wrapPath, run: () => {
      if (!wrapPath) return;
      const { editor, saveEditor } = useSettings.getState();
      void saveEditor({ ...editor, ...toggleFileWrap(editor, wrapPath) })
        .catch(caught => workspace.reportError(messageOf(caught)));
    } },
    { id: "open-browser", label: "Open browser", group: "View", keywords: "web url page preview site", keybinding: "Mod+Shift+B", global: true, run: () => useEditor.getState().openBrowser("") },
    { id: "open-terminal", label: "Open terminal", group: "View", keywords: "shell console pty tab", disabled: !hasProject, run: () => { if (projectPath) useEditor.getState().openTerminal(projectPath); } },
    { id: "toggle-side", label: "Toggle primary side bar", group: "View", keybinding: "Mod+B", global: true, run: () => useLayout.getState().toggleSide("left") },
    { id: "toggle-bottom", label: "Toggle bottom panel", group: "View", keybinding: "Mod+J", global: true, run: () => useLayout.getState().toggleBottom() },
    { id: "toggle-right", label: "Toggle secondary side bar", group: "View", keybinding: "Mod+Alt+B", global: true, run: () => useLayout.getState().toggleSide("right") },
    { id: "zen", label: "Toggle zen mode", group: "View", keywords: "focus distraction free", keybinding: "Mod+K Z", global: true, run: () => useLayout.getState().toggleZen() },
    { id: "show-projects", label: "Show Projects", group: "View", run: () => useLayout.getState().toggleTool("projects") },
    { id: "show-explorer", label: "Show Explorer", group: "View", keybinding: "Mod+Shift+E", global: true, run: () => useLayout.getState().toggleTool("explorer") },
    { id: "show-search", label: "Show Search", group: "View", run: () => useLayout.getState().showTool("search") },
    { id: "show-scm", label: "Show Source Control", group: "View", keybinding: "Mod+Shift+G", global: true, run: () => useLayout.getState().toggleTool("scm") },
    { id: "show-tasks", label: "Show Tasks", group: "View", disabled: !hasProject, run: () => useLayout.getState().toggleTool("tasks") },
    { id: "show-plugins", label: "Show Plugins", group: "View", keywords: "extensions skills mcp install github", run: () => { usePlugins.getState().setPanelView("plugins"); useLayout.getState().showTool("skills"); } },
    { id: "show-skills", label: "Show Skills", group: "View", keywords: "agent instructions knowledge context", run: () => {
      const layout = useLayout.getState();
      const plugins = usePlugins.getState();
      if (plugins.panelView !== "plugins") return layout.toggleTool("skills");
      plugins.setPanelView("all");
      layout.showTool("skills");
    } },
    { id: "show-history", label: "Show Agent History", group: "View", keywords: "chats sessions conversations", run: () => useLayout.getState().toggleTool("history") },
    { id: "show-commands", label: "Show Commands", group: "View", keywords: "running agent shell terminal output", run: () => { const layout = useLayout.getState(); layout.update({ sidekickView: "Commands" }); layout.showTool("sidekick"); } },
    { id: "show-code-graph", label: "Show Code Graph", group: "View", keywords: "symbols dependencies references callers", run: () => useLayout.getState().showTool("codeGraph") },
    { id: "show-sidekick", label: "Show Sidekick", group: "View", keywords: "agent sessions workspace rename", run: () => useLayout.getState().toggleTool("sidekick") },
    { id: "show-chat-stats", label: "Show Chat Stats", group: "View", keywords: "tokens usage cost context sources agent chat statistics", run: () => { const layout = useLayout.getState(); layout.update({ sidekickView: "Chat Stats" }); layout.showTool("sidekick"); } },
    { id: "show-logs", label: "Show Logs", group: "View", keywords: "completion focus agent ce-ade daemon test runtime sessions cpu gpu memory processes performance resources", run: () => useLayout.getState().toggleTool("logs") },
    { id: "show-usage", label: "Show resource usage in Logs", group: "View", keywords: "cpu gpu memory performance lag diagnostics resources", run: () => { const layout = useLayout.getState(); layout.update({ logsTab: "usage" }); layout.showTool("logs"); } },
    { id: "show-ai-usage", label: "Show AI Usage", group: "View", keywords: "providers quotas limits credits tokens costs reset weekly", run: () => useLayout.getState().toggleTool("usage") },
    { id: "show-models", label: "Show Models", group: "View", keywords: "models.dev catalog llm pricing context enabled", run: () => useLayout.getState().toggleTool("models") },
    { id: "show-dashboard", label: "Open Dashboard", group: "View", keywords: "projects overview board chats insights", run: () => showWorkspace("dashboard") },
    { id: "show-modes", label: "Open Modes", group: "View", keywords: "work mode builder flowchart prompt instruction pipeline window", run: () => useEditor.getState().openModes() },
    { id: "settings-shortcuts", label: "Keyboard shortcuts", group: "View", keywords: "keybindings hotkeys settings shortcuts", run: () => useEditor.getState().openShortcuts() },
    { id: "reveal-active", label: "Reveal active file in Explorer", group: "View", disabled: !hasTabs, run: () => {
      const tab = activeTabOf(useEditor.getState());
      if (tab?.kind === "file") revealInExplorer(tab.path);
    } },

    { id: "select-project", label: "Select a project by name", group: "Project", keywords: "switch open recent workspace folder", disabled: savedProjectCount === 0, run: () => openQuick("", "projects") },
    { id: "open-standalone", label: "Open File…", group: "File", global: true, keybinding: "Mod+O", run: () => void chooseFile() },
    { id: "new-project", label: "New project", group: "Project", keywords: "create git folder init", disabled: busy, run: () => useNewProjectDialog.getState().openDialog() },
    { id: "add-project", label: "Add project folder", group: "Project", keywords: "open folder", disabled: busy, run: () => void workspace.chooseFolder() },
    { id: "clone-project", label: "Clone repository", group: "Project", keywords: "git clone", disabled: busy || !online, run: () => ui.setCloneRepoOpen(true) },
    { id: "clone-gist", label: "Clone gist", group: "Project", disabled: busy || !online, run: () => ui.setCloneGistOpen(true) },
    { id: "create-repo", label: "Create repository", group: "Project", keywords: "new repo", disabled: busy, run: () => ui.setCreateRepoOpen(true) },
    { id: "create-gist", label: "Create gist", group: "Project", disabled: busy || !online, run: () => ui.setCreateGistOpen(true) },
    { id: "close-project", label: "Close project", group: "Project", disabled: !hasProject, run: () => void closeProject() },
    { id: "reindex", label: "Rebuild file index", group: "Project", keywords: "quick open refresh", disabled: !hasSingleProject, run: () => {
      if (projectPath) void indexProject(projectPath, true).then((status) => useProjectIndex.getState().setStatus(status)).catch((caught) => workspace.reportError(messageOf(caught)));
    } },
    { id: "reveal-project", label: "Reveal project in file manager", group: "Project", disabled: !hasSingleProject, run: () => {
      if (projectPath) void workspace.revealInExplorer(projectPath);
    } },

    { id: "refresh", label: "Refresh repositories", group: "Git", keywords: "scan reload fetch", disabled: busy || !hasSingleProject, run: () => void workspace.refresh() },
    { id: "pull-active", label: "Pull", group: "Git", disabled: busy || !hasActive || !online, run: () => workspace.requestPullActive() },
    { id: "push-active", label: "Push", group: "Git", disabled: busy || !hasActive || !online, run: () => workspace.requestPushActive() },
    { id: "pull-all", label: "Pull all repositories", group: "Git", disabled: busy || !hasRepos || !online, run: () => workspace.requestPullAll() },
    { id: "push-all", label: "Push all repositories", group: "Git", disabled: busy || !hasRepos || ui.pushCount === 0 || !online, run: () => workspace.requestPushAll() },
    { id: "show-pull-requests", label: "Show Pull Request", group: "View", run: () => useLayout.getState().toggleTool("pullRequests") },
    { id: "show-issues", label: "Show Issues", group: "View", run: () => useLayout.getState().toggleTool("issues") },
    { id: "switch-branch", label: "Switch or create branch", group: "Git", keywords: "checkout", disabled: busy || !hasActive, run: () => {
      if (workspace.activePath) ui.openBranches(workspace.activePath);
    } },
    { id: "commit-graph", label: "Show commit graph", group: "Git", keywords: "history log older commit", disabled: !hasActive, run: () => ui.openGraph() },
    { id: "view-prs", label: "View pull requests", group: "Git", keywords: "github review", disabled: !hasActive || !ui.activeOnGithub || !online, run: () => ui.openPullRequests(null) },
    { id: "create-pr", label: "Create pull request", group: "Git", disabled: busy || !hasActive || !ui.activePrs.canCreate || !online, run: ui.openCreatePullRequest },
    { id: "undo-last", label: workspace.undo ? `Undo: ${workspace.undo.label}` : "Undo last git action", group: "Git", disabled: busy || !hasActive || !workspace.undo, run: () => {
      if (workspace.activePath) void workspace.undoLast(workspace.activePath);
    } },
    { id: "undo-commit", label: "Undo last commit", group: "Git", keywords: "uncommit reset soft", disabled: busy || !hasActive || !workspace.headCommit?.canUncommit || workspace.headCommit.pushed, run: () => void workspace.uncommitActive() },
    { id: "match-remote", label: "Make branch match GitHub", group: "Git", keywords: "reset hard origin", disabled: busy || !hasActive || !workspace.activeStatus?.upstream || !online, run: () => {
      if (workspace.activePath) ui.openMatchRemote(workspace.activePath);
    } },
    { id: "restore-hidden", label: "Restore hidden repositories", group: "Git", disabled: busy || workspace.hiddenItems.length === 0, run: () => ui.setRestoreOpen(true) },
    { id: "clear-commits", label: "Clear commit messages", group: "Git", keywords: "drafts", disabled: busy, run: () => ui.setClearOpen(true) },
    ...([1, 2, 3] as const).flatMap((slot) => {
      const prompt = workspace.commitPrompts[slot - 1]?.trim();
      if (!prompt) return [];
      return [
        {
          id: `ai-prompt-${slot}`,
          label: `AI commit with prompt ${slot}`,
          group: "Git" as const,
          keywords: prompt,
          disabled: busy || workspace.generating || workspace.generatingBox || !hasRepos || ui.dirtyCount === 0 || !online,
          run: () => workspace.startAiForDirty(slot),
        },
      ];
    }),

    { id: "agent-focus", label: "Ask the agent", group: "Agent", keybinding: "Mod+I", global: true, disabled: !hasProject, run: focusAgent },
    { id: "agent-focus-alt", label: "Ask the agent", group: "Agent", keybinding: "Mod+Shift+A", global: true, disabled: !hasProject, run: focusAgent },
    { id: "agent-open-editor", label: "Open agent in editor", group: "Agent", keywords: "chat tab center", disabled: !hasProject, run: () => {
      const { agent, name } = useAgents.getState().active;
      useEditor.getState().openAgent(agent, name);
      setAgentFocus((nonce) => nonce + 1);
    } },
    { id: "agent-add-selection", label: "Add selection to agent", group: "Agent", keybinding: "Mod+L", disabled: !hasTabs, run: () => runEditorAction("ce-ade.addSelectionToAgent") },
    { id: "agent-new-chat", label: "New agent chat", group: "Agent", keybinding: "Mod+N", global: true, disabled: !hasProject, run: () => {
      openNewAgentChat(useAgents.getState().active.agent);
    } },
    { id: "agent-cancel", label: "Stop the agent", group: "Agent", disabled: !agentCommand.running, run: () => void useAgents.getState().cancel() },
    { id: "agent-clear", label: "Clear agent transcript", group: "Agent", disabled: !agentCommand.hasSession || !agentCommand.hasItems, run: () => useAgents.getState().clearTranscript() },
    { id: "agent-check", label: "Test ce-ade runtime", group: "Agent", keywords: "daemon runtime test diagnostics debug", run: () => { const layout = useLayout.getState(); layout.update({ logsTab: "daemonTest" }); layout.showTool("logs"); } },

    { id: "new-terminal", label: "New terminal", group: "Terminal", keybinding: "Mod+Shift+Backquote", global: true, disabled: !hasProject, run: () => openTerminal() },
    { id: "run-file", label: "Run file", group: "Terminal", keybinding: "Mod+Alt+N", keywords: "code runner execute script", global: true, disabled: !hasProject || !canRunFile, run: () => { if (projectPath) void runEditorFile(projectPath); } },
    { id: "toggle-terminal", label: "Toggle terminal", group: "Terminal", keybinding: `${CTRL}+Backquote`, global: true, run: () => useLayout.getState().toggleBottom("terminal") },
    { id: "clear-terminal", label: "Clear terminal", group: "Terminal", disabled: terminalCount === 0 || !projectPath, run: () => {
      const key = projectPath ? useTerminals.getState().active[projectKey(projectPath)] : undefined;
      if (key) useTerminals.getState().clear(key);
    } },

    { id: "settings", label: "Open settings", group: "Settings", keybinding: "Mod+Comma", global: true, disabled: busy, run: () => ui.openSettings("app") },
    { id: "settings-appearance", label: "Appearance settings", group: "Settings", keywords: "theme zoom color mode text size", disabled: busy, run: () => ui.openSettings("appearance") },
    { id: "settings-editor", label: "Editor settings", group: "Settings", keywords: "font tab size minimap word wrap autosave", disabled: busy, run: () => ui.openSettings("editor") },
    { id: "settings-runner", label: "Code Runner settings", group: "Settings", keywords: "run execute code runner command language extension", disabled: busy, run: () => ui.openSettings("runner") },
    { id: "settings-chat", label: "Chat settings", group: "Settings", keywords: "chat enter ctrl submit composer list bullet numbered", disabled: busy, run: () => ui.openSettings("chat") },
    { id: "settings-ai-chat", label: "AI Chat settings", group: "Settings", keywords: "gateway vercel openrouter cloudflare requesty litellm key models", disabled: busy, run: () => ui.openSettings("aichat") },
    { id: "settings-agent-providers", label: "AI Agent providers and models", group: "Settings", keywords: "provider model thinking price codex claude copilot opencode pi antigravity grok", disabled: busy, run: () => ui.openSettings("agents") },
    { id: "settings-agents", label: "AI Agent settings", group: "Settings", keywords: "ce-ade daemon codex claude permissions security doppler provider model", disabled: busy, run: () => ui.openSettings("agents") },
    { id: "settings-notifications", label: "Notifications & Alerts settings", group: "Settings", keywords: "notifications alerts sound windows background", disabled: busy, run: () => ui.openSettings("notifications") },
    { id: "settings-mcp", label: "MCP settings", group: "Settings", keywords: "mcp server tools stdio", disabled: busy, run: () => ui.openSettings("mcp") },
    { id: "settings-git", label: "Git settings", group: "Settings", keywords: "name email sign in agent prompt commit", disabled: busy, run: () => ui.openSettings("git") },
    { id: "settings-browser", label: "Browser settings", group: "Settings", keywords: "links internal default browser url", disabled: busy, run: () => ui.openSettings("browser") },
    { id: "settings-ai", label: "AI commit settings", group: "Settings", keywords: "agent prompt commit", disabled: busy, run: () => ui.openSettings("git") },
    { id: "check-updates", label: "Check for updates", group: "Settings", disabled: updates.checking || updates.installing, run: () => void updates.checkForUpdate() },
  ] satisfies Command[]).map((command: Command): Command => ({
    ...command,
    keybinding: applyShortcut(command.id, command.keybinding, keybindings),
  }));

  commandsRef.current = agentMode ? commands : [];
  useKeybindings(agentMode ? commands : commands.filter(c => c.id === "new-window"), boot.ready);

  const reportErrorRef = useRef(workspace.reportError);
  reportErrorRef.current = workspace.reportError;

  useEffect(() => {
    if (!boot.error) {
      dismissToast("boot-error");
      return;
    }
    showToast({
      id: "boot-error",
      title: "Settings could not be read",
      message: boot.error,
      tone: "error",
      duration: null,
    });
  }, [boot.error]);

  useEffect(() => {
    if (!workspace.error) {
      dismissToast("workspace-error");
      return;
    }
    showToast({
      id: "workspace-error",
      message: workspace.error,
      tone: "error",
      duration: null,
      onClose: () => reportErrorRef.current(""),
    });
  }, [workspace.error]);

  useDevFeedback({
    rootPaths: workspace.rootPaths,
    repoCount: workspace.repos.length,
    selectedPaths: workspace.selectedPaths,
    activePath: workspace.activePath,
    activeStatus: workspace.activeStatus,
    statuses: workspace.statuses,
    busyAction: workspace.busyAction,
    error: workspace.error,
    discovering: workspace.discovering,
    statusLoading: workspace.statusLoading,
    diffLoading: workspace.diffLoading,
    gitReady: workspace.gitReady,
    diffFiles: workspace.diff?.files ?? [],
    diffTruncated: workspace.diff?.truncated ?? false,
    logs: workspace.logs,
    dialogs: {
      settings: null,
      docs: null,
      createRepo: ui.createRepoOpen,
      createGist: ui.createGistOpen,
      cloneRepo: ui.cloneRepoOpen,
      cloneGist: ui.cloneGistOpen,
      restore: ui.restoreOpen,
      clearCommits: ui.clearOpen,
      publish: ui.publishOpen,
      createPullRequest: ui.createPrRepo,
      branch: ui.branchRepo,
      matchRemote: ui.matchRepo,
      aiReview: workspace.aiOpen,
      pullConfirm: workspace.pullDialogOpen && workspace.pullPaths !== null,
      pushConfirm: workspace.pushDialogOpen && workspace.pushPaths !== null,
      update: updates.open,
      quickOpen: quick.open ? (quick.picker === "projects" ? "projects" : quick.initial || "files") : null,
    },
  });

  const showsWithoutProject = (tool: typeof leftPane.active) => tool === "codeGraph" || tool === "projects" || tool === "search" || tool === "skills" || tool === "history" || tool === "sidekick" || tool === "logs" || tool === "usage" || tool === "models" || tool === "connect";
  const showLeft = leftPane.open && !zen && leftPane.count > 0 && (hasProject || showsWithoutProject(leftPane.active));
  const showRight = rightPane.open && rightPane.count > 0 && !zen && (hasProject || showsWithoutProject(rightPane.active));
  const hasProjectsExplorerTarget = useMemo(
    () => resolveProjectsExplorerTarget(projectsExplorerProjectId, projects, groups) !== null,
    [projectsExplorerProjectId, projects, groups],
  );
  const showLeftProjectsExplorer = showLeft && leftPane.active === "projects" && hasProjectsExplorerTarget;
  const showRightProjectsExplorer = showRight && rightPane.active === "projects" && hasProjectsExplorerTarget;
  const showBottom = bottomOpen && !zen;
  const bottomExpanded = showBottom && !bottomCollapsed;
  const fillCenter = bottomExpanded && maximized;
  const dockLeft = bottomInRail && bottomDock.side === "left";
  const dockWidth = dockLeft ? leftWidth : rightWidth;
  const limits = dockLeft ? LAYOUT_LIMITS.side : bottomInRail ? LAYOUT_LIMITS.right : LAYOUT_LIMITS.bottom;
  const editorBound = projectPath !== null && editorProject === projectPath;
  const showEditor = editorBound || (editorProject === null && hasTabs);

  const welcome = useMemo(
    () => (
      <WelcomeView
        project={active}
        onOpenProject={(id) => void switchProject(id)}
        onAddProject={handleAddProject}
        onCloneProject={handleCloneProject}
        onCommand={(id) => {
          const command = commandsRef.current.find((item) => item.id === id);
          if (command && !command.disabled) command.run();
        }}
        isCommandDisabled={(id) => {
          const command = commandsRef.current.find((item) => item.id === id);
          return !command || command.disabled === true;
        }}
      />
    ),
    [active, switchProject, handleAddProject, handleCloneProject],
  );

  if (!boot.ready) {
    return <div id="app-shell" className="flex h-full items-center justify-center bg-zinc-950 text-sm text-zinc-500"><CheckoutConflict /></div>;
  }

  return (
    <div id="app-shell" className="flex h-full flex-col bg-zinc-950 text-zinc-100">
      <ConnectRuntime />
      {(agentMode || dashboardMode) && <TextFind />}
      <CheckoutConflict />
      <TopBar
        onNewWindow={openWindow.run}
        mode={mode}
        onModeChange={(next) => {
          if (next === "dumb") {
            if (openingDumb.current) return;
            openingDumb.current = true;
            void newWindow("dumb").catch(error => workspace.reportError(messageOf(error)))
              .finally(() => { openingDumb.current = false; });
            return;
          }
          if (next === "knowledge") {
            if (modeRef.current === "knowledge" || openingKnowledge.current) return;
            openingKnowledge.current = true;
            void newWindow("knowledge").catch(error => workspace.reportError(messageOf(error)))
              .finally(() => { openingKnowledge.current = false; });
            return;
          }
          if (modeRef.current === "knowledge") {
            if (openingWorkspace.current) return;
            openingWorkspace.current = true;
            void newWindow(next).catch(error => workspace.reportError(messageOf(error)))
              .finally(() => { openingWorkspace.current = false; });
            return;
          }
          showWorkspace(next);
        }}
        active={active ?? (multiProject && projectPath ? { id: group?.id ?? "all-projects", name: projectName, path: projectPath, paths: [], localPath: true, pinned: false, lastOpenedAt: 0 } : null)}
        hasVault={!!knowledgeRoot}
        onQuickOpen={() => knowledgeMode ? setKnowledgePalette("files") : openQuick("")}
        onDeepSearch={() => openQuick("", "deep-search")}
        canDeepSearch={projects.some((item) => item.localPath && item.path)}
        onCommands={() => knowledgeMode ? setKnowledgePalette("commands") : openQuick(">")}
      />
      {dashboardMode && <Dashboard onAddProject={handleAddProject} onShowAgent={() => showWorkspace("agent")} />}
      {chatStarted && <ChatMode key={settingsFolder} folder={settingsFolder} visible={chatMode} workspace={workspace}
        explorerChat={explorerChat} localRoot={localRoot} localFileScope={localFileScope} localPath={standalone || undefined}
        showStatusBar={!zen} updates={updates} onOpenEditorSettings={() => ui.openSettings("editor")} />}
      {knowledgeStarted && <KnowledgeMode visible={knowledgeMode} root={knowledgeRoot} files={knowledgeFiles}
        fileNonce={knowledgeFileNonce} palette={knowledgePalette} setPalette={setKnowledgePalette}
        workspace={workspace} showStatusBar={!zen} updates={updates}
        onOpenEditorSettings={() => ui.openSettings("editor")}
        onRootChange={folder => { knowledgeRootRef.current = folder; setKnowledgeRoot(folder); setKnowledgeFiles([]); }} />}
      <ProjectFocusVisible value={!dashboardMode}>
      <div id="agent-workspace" inert={!agentMode} className={agentMode ? "contents" : "hidden"}>
      {!workspace.gitReady ? (
        <p id="git-missing" className="border-b border-amber-900 bg-amber-950/50 px-3 py-1.5 text-xs text-amber-200">
          Install Git and make sure `git` is on your PATH, then restart ce-ade. Editing and agents still work.
        </p>
      ) : null}
      <InternetDownBar />

      <div id="workbench" className="flex min-h-0 flex-1">
        {!zen ? (
          <ActivityRail side="left" changedFiles={ui.changedFiles} onOpenSettings={() => ui.openSettings("app")} onOpenDocs={() => ui.openDocs("home")} />
        ) : null}

        {showLeft ? (
          <>
            <div id="side-panel-container" className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden border-r border-zinc-800", leftPane.active !== "skills" && "shrink-0")} style={{ width: leftWidth }}>
              <SidePanel
                side="left"
                project={projectPath}
                projectName={projectName}
                allProjects={multiProject}
                workspace={workspace}
                ui={ui}
                explorerReveal={explorerReveal}
                searchSeed={searchSeed}
                onOpenTerminal={openTerminal}
                onAddProject={handleAddProject}
              />
            </div>
            <Splitter
              id="side-splitter"
              orientation="vertical"
              size={leftWidth}
              min={LAYOUT_LIMITS.side.min}
              max={LAYOUT_LIMITS.side.max}
              onResize={(size) => {
                const panel = document.getElementById("side-panel-container");
                if (panel) panel.style.width = `${size}px`;
              }}
              onCommit={(size) => {
                setLeftWidth(size);
                useLayout.getState().setSideWidth("left", size);
              }}
              onReset={() => useLayout.getState().setSideWidth("left", LAYOUT_LIMITS.side.initial)}
              label="Resize primary side bar"
            />
            {showLeftProjectsExplorer && projectsExplorerProjectId ? (
              <>
                <div id="project-files-panel-container" className="flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-r border-zinc-800" style={{ width: projectsExplorerWidth }}>
                  <ProjectsFilesPanel
                    targetId={projectsExplorerProjectId}
                    activeProjectPath={projectPath}
                    activeMultiProject={multiProject}
                    workspace={workspace}
                    visible
                    onOpenTerminal={openTerminal}
                    onClose={() => useLayout.getState().closeProjectsExplorer()}
                    instance="project-files"
                  />
                </div>
                <Splitter
                  id="project-files-splitter"
                  orientation="vertical"
                  size={projectsExplorerWidth}
                  min={LAYOUT_LIMITS.side.min}
                  max={LAYOUT_LIMITS.side.max}
                  onResize={(size) => {
                    const panel = document.getElementById("project-files-panel-container");
                    if (panel) panel.style.width = `${size}px`;
                  }}
                  onCommit={(size) => {
                    setProjectsExplorerWidth(size);
                    useLayout.getState().setProjectsExplorerWidth(size);
                  }}
                  onReset={() => useLayout.getState().setProjectsExplorerWidth(LAYOUT_LIMITS.side.initial)}
                  label="Resize project files explorer"
                />
              </>
            ) : null}
          </>
        ) : null}

        <main id="center-column" className={cn("relative flex min-h-0 min-w-0 flex-1", dockLeft ? "flex-row-reverse" : !bottomInRail && "flex-col")}>
          <div id="center-editor-content" className={fillCenter ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
          {agentPath ? (
            <LocalFileEditor agentMode key={agentPath} path={agentPath} close={closeAgentFile} />
          ) : showEditor && projectPath ? (
            <EditorArea
              project={projectPath}
              projectName={projectName}
              workspace={workspace}
              ui={ui}
              repos={repoPaths}
              gitToken={gitToken}
              onReveal={revealInExplorer}
              agentFocus={agentFocus}
              onOpenDiff={openDiffForAgent}
              onOpenAgentSettings={handleOpenAgentSettings}
              explorerReveal={explorerReveal}
              searchSeed={searchSeed}
              onOpenTerminal={openTerminal}
              onAddProject={handleAddProject}
              welcome={welcome}
            />
          ) : !projectPath && utilityOpen ? (
            <EditorArea
              key="utility"
              project=""
              projectName=""
              workspace={workspace}
              ui={ui}
              repos={repoPaths}
              gitToken={gitToken}
              onReveal={revealInExplorer}
              agentFocus={agentFocus}
              onOpenDiff={openDiffForAgent}
              onOpenAgentSettings={handleOpenAgentSettings}
              explorerReveal={explorerReveal}
              searchSeed={searchSeed}
              onOpenTerminal={openTerminal}
              onAddProject={handleAddProject}
              welcome={welcome}
            />
          ) : (
            <div id="editor-area" data-editor-body={idleGroup} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900">
              {welcome}
              <EditorDropOverlay groupId={idleGroup} />
            </div>
          )}
          </div>
          {bottomExpanded && !fillCenter ? (
            <Splitter
              id="bottom-splitter"
              orientation={bottomInRail ? "vertical" : "horizontal"}
              size={bottomInRail ? dockWidth : bottomHeight}
              min={limits.min}
              max={limits.max}
              invert={!dockLeft}
              onResize={(size) => {
                const panel = document.getElementById("bottom-panel-container");
                if (panel) panel.style[bottomInRail ? "width" : "height"] = `${size}px`;
              }}
              onCommit={(size) => {
                if (bottomInRail) {
                  (dockLeft ? setLeftWidth : setRightWidth)(size);
                  useLayout.getState().setSideWidth(bottomDock.side, size);
                  return;
                }
                setBottomHeight(size);
                useLayout.getState().update({ bottomHeight: size });
              }}
              onReset={() => bottomInRail ? useLayout.getState().setSideWidth(bottomDock.side, limits.initial) : useLayout.getState().update({ bottomHeight: limits.initial })}
              label={bottomInRail ? "Resize side panel" : "Resize bottom panel"}
            />
          ) : null}
          <div
            id="bottom-panel-container"
            className={!showBottom ? "hidden" : fillCenter ? "flex min-h-0 min-w-0 flex-1 flex-col" : bottomInRail
              ? `flex min-h-0 min-w-0 max-w-[80%] shrink-0 flex-col overflow-hidden border-zinc-800 ${dockLeft ? "border-r" : "border-l"}`
              : "flex min-h-0 shrink-0 flex-col border-t border-zinc-800"}
            style={fillCenter ? undefined : bottomInRail ? { width: dockWidth } : { height: bottomCollapsed ? undefined : bottomHeight }}
          >
            <BottomPanel project={projectPath} visible={showBottom} maximized={fillCenter} onMaximize={setMaximized}>
              <SidePanel
                side="bottom"
                project={projectPath}
                projectName={projectName}
                allProjects={multiProject}
                workspace={workspace}
                ui={ui}
                explorerReveal={explorerReveal}
                searchSeed={searchSeed}
                onOpenTerminal={openTerminal}
                onAddProject={handleAddProject}
              />
            </BottomPanel>
          </div>
          {!showBottom && <ClosedBottomPanelDropTarget />}
        </main>

        {showRight ? (
          <>
            <Splitter
              id="side-splitter-right"
              orientation="vertical"
              size={rightWidth}
              min={LAYOUT_LIMITS.right.min}
              max={LAYOUT_LIMITS.right.max}
              invert
              onResize={(size) => {
                const panel = document.getElementById("side-panel-container-right");
                if (panel) panel.style.width = `${size}px`;
              }}
              onCommit={(size) => {
                setRightWidth(size);
                useLayout.getState().setSideWidth("right", size);
              }}
              onReset={() => useLayout.getState().setSideWidth("right", LAYOUT_LIMITS.right.initial)}
              label="Resize secondary side bar"
            />
            <div id="side-panel-container-right" className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-zinc-800", rightPane.active !== "skills" && "shrink-0")} style={{ width: rightWidth }}>
              <SidePanel
                side="right"
                project={projectPath}
                projectName={projectName}
                allProjects={multiProject}
                workspace={workspace}
                ui={ui}
                explorerReveal={explorerReveal}
                searchSeed={searchSeed}
                onOpenTerminal={openTerminal}
                onAddProject={handleAddProject}
              />
            </div>
            {showRightProjectsExplorer && projectsExplorerProjectId ? (
              <>
                <Splitter
                  id="project-files-splitter"
                  orientation="vertical"
                  size={projectsExplorerWidth}
                  min={LAYOUT_LIMITS.side.min}
                  max={LAYOUT_LIMITS.side.max}
                  invert
                  onResize={(size) => {
                    const panel = document.getElementById("project-files-panel-container");
                    if (panel) panel.style.width = `${size}px`;
                  }}
                  onCommit={(size) => {
                    setProjectsExplorerWidth(size);
                    useLayout.getState().setProjectsExplorerWidth(size);
                  }}
                  onReset={() => useLayout.getState().setProjectsExplorerWidth(LAYOUT_LIMITS.side.initial)}
                  label="Resize project files explorer"
                />
                <div id="project-files-panel-container" className="flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-l border-zinc-800" style={{ width: projectsExplorerWidth }}>
                  <ProjectsFilesPanel
                    targetId={projectsExplorerProjectId}
                    activeProjectPath={projectPath}
                    activeMultiProject={multiProject}
                    workspace={workspace}
                    visible
                    onOpenTerminal={openTerminal}
                    onClose={() => useLayout.getState().closeProjectsExplorer()}
                    instance="project-files"
                  />
                </div>
              </>
            ) : null}
          </>
        ) : null}
        {!zen ? (
          <ActivityRail side="right" changedFiles={ui.changedFiles} />
        ) : null}
      </div>

      {!zen && agentMode ? <WorkbenchStatusBar workspace={workspace} ui={ui} updates={updates} hasProject={hasProject} allProjects={multiProject} onFocusAgent={focusAgent} /> : null}

      </div>
      </ProjectFocusVisible>
      <div id="workbench-dialogs" inert={!agentMode && !dashboardMode} className={agentMode || dashboardMode ? "contents" : "hidden"}>
      <EditorPrompts />
      <ActionConfirmDialog
        id="delete-file-dialog"
        title="Delete file"
        copy={deleteTarget
          ? `Move ${deleteTarget.absolute} to the Recycle Bin?${deleteHasEdits ? " Unsaved edits will be lost." : ""}`
          : ""}
        confirmLabel="Delete"
        confirmTone="destructive"
        open={deleteTarget !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => void confirmDeleteFile()}
      />
      <CommandViewer />
      <NewProjectDialog onCreated={(path) => addProject(path)} />
      <GitDialogs workspace={workspace} ui={ui} updates={updates} defaultParent={projectPath ?? ""} />
      <QuickOpen
        open={agentMode && quick.open}
        initial={quick.initial}
        nonce={quick.nonce}
        picker={quick.picker}
        project={projectPath}
        commands={commands}
        onClose={() => setQuick((current) => ({ ...current, open: false }))}
        onSearchInFiles={(text) => searchInFiles(text)}
        onSelectProject={(id) => void switchProject(id)}
      />
      <RailDragGhost />
      <ToastHost />
      </div>
    </div>
  );
}

