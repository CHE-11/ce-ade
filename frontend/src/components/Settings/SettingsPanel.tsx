import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";


import { AgentSettingsTab, agentDraftFrom, agentSettingsFromDraft, type AgentSettingsDraft } from "./AgentSettingsTab";
import { BrowserSettingsTab } from "./BrowserSettingsTab";
import { McpSettingsTab, mcpDraftFrom, mcpSettingsFromDraft, type McpServerDraft } from "./McpSettingsTab";
import { AppearanceSettingsTab } from "./AppearanceSettingsTab";
import { AppSettingsTab } from "./AppSettingsTab";
import { EditorSettingsTab } from "./EditorSettingsTab";
import { GitSettingsTab } from "./GitSettingsTab";
import { SettingsTabSkeleton } from "./SettingsTabSkeleton";
import { ThemeId, ColorMode, readAppearance, applyAppearance, normalizeTheme, normalizeColorMode } from "@/lib/appearance";
import { cn } from "@/lib/cn";
import { withDefaultPrompts } from "@/lib/commit-prompts";
import { appExecutable, appVersion, gitCancelSignIn, appSettings, gitSettings, aiSettings, previewAppSettings, saveAppSettings, gitSignIn, gitSignOut, saveGitSettings, saveAiSettings, revealInExplorer } from "@/lib/git-client";
import { useAgents } from "@/lib/stores/agents";
import { useEditor } from "@/lib/stores/editor";
import { useSettings, DEFAULT_EDITOR_SETTINGS } from "@/lib/stores/settings";
import { messageOf, pickedFolderPath } from "@/lib/tree";
import {
  ChatMetrics,
  applyChatMetrics,
  chatMetricsFrom,
  chatMetricsFromSettings,
  readChatMetrics,
  sameChatMetrics,
} from "@/lib/chat-metrics";
import {
  ExplorerMetrics,
  applyExplorerMetrics,
  explorerMetricsFrom,
  explorerMetricsFromSettings,
  readExplorerMetrics,
  sameExplorerMetrics,
} from "@/lib/explorer-metrics";
import {
  ProjectsMetrics,
  applyProjectsMetrics,
  projectsMetricsFrom,
  projectsMetricsFromSettings,
  readProjectsMetrics,
  sameProjectsMetrics,
} from "@/lib/projects-metrics";
import {
  StatusBarMetrics,
  applyStatusBarMetrics,
  readStatusBarMetrics,
  sameStatusBarMetrics,
  statusBarMetricsFrom,
  statusBarMetricsFromSettings,
} from "@/lib/status-bar-metrics";
import {
  TerminalMetrics,
  applyTerminalMetrics,
  readTerminalMetrics,
  sameTerminalMetrics,
  terminalMetricsFrom,
  terminalMetricsFromSettings,
} from "@/lib/terminal-metrics";
import { TreeStyle, readTreeStyle, treeStyleFrom } from "@/lib/tree-style";
import { readZoom, ZOOM_STEP, MAX_ZOOM, MIN_ZOOM } from "@/lib/zoom";
import { normalizeLinkTarget } from "@/lib/link-target";
import { openAppLink } from "@/lib/open-link";
import { AiPrompts, AppSettings, EditorSettings, GitSettings, type LinkTarget } from "../../../../types/git";
import { readToolbarLabels } from "../Toolbar/toolbar-labels";

const AUTOSAVE_DELAY_MS = 400;
const MIN_SAVE_SPIN_MS = 750;
/** Share of a wheel notch applied while the pointer is over a range slider. */
const RANGE_SCROLL_SCALE = 0.4;
/** Fraction of the remaining distance covered each frame. Lower glides longer. */
const RANGE_SCROLL_EASE = 0.18;
const GIT_IDENTITY_ERROR = "Enter the name and email that should appear on commits.";

const SETTINGS_TABS = [
  { id: "app", label: "App" },
  { id: "appearance", label: "Appearance" },
  { id: "editor", label: "Editor" },
  { id: "agents", label: "Agents" },
  { id: "mcp", label: "MCP" },
  { id: "git", label: "Git" },
  { id: "browser", label: "Browser" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

type SettingsSnapshot = {
  folder: string;
  zoom: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  terminal: TerminalMetrics;
  statusBar: StatusBarMetrics;
  chat: ChatMetrics;
  treeStyle: TreeStyle;
  name: string;
  email: string;
  defaultBranch: string;
  autocrlf: string;
  commitAgent: string;
  prompts: AiPrompts;
};

type AppSettingsDialogProps = {
  selectedPrompt: number;
  initialTab?: SettingsTab;
  onSaved: (settings: AppSettings) => void;
  onAiSaved: () => void;
  onCheckForUpdates: () => void;
  checkingUpdates: boolean;
};

type SaveStatus = "idle" | "saving" | "saved" | "error";

type LiveSettings = {
  settledFolder: string;
  zoom: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  terminal: TerminalMetrics;
  statusBar: StatusBarMetrics;
  chat: ChatMetrics;
  treeStyle: TreeStyle;
  name: string;
  email: string;
  defaultBranch: string;
  autocrlf: string;
  commitAgent: string;
  prompts: AiPrompts;
  selectedPrompt: number;
};

export function SettingsPanel({
  selectedPrompt,
  initialTab = "app",
  onSaved,
  onAiSaved,
  onCheckForUpdates,
  checkingUpdates,
}: AppSettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [pickingFolder, setPickingFolder] = useState(false);
  const [folder, setFolder] = useState("");
  const [settledFolder, setSettledFolder] = useState("");
  const [zoom, setZoom] = useState(readZoom);
  const openedAppearance = useRef(readAppearance());
  const [theme, setTheme] = useState<ThemeId>(openedAppearance.current.theme);
  const [colorMode, setColorMode] = useState<ColorMode>(openedAppearance.current.colorMode);
  const [toolbarLabels, setToolbarLabels] = useState(readToolbarLabels);
  const openedProjects = useRef(readProjectsMetrics());
  const [projects, setProjects] = useState<ProjectsMetrics>(openedProjects.current);
  const openedExplorer = useRef(readExplorerMetrics());
  const [explorer, setExplorer] = useState<ExplorerMetrics>(openedExplorer.current);
  const openedTerminal = useRef(readTerminalMetrics());
  const [terminal, setTerminal] = useState<TerminalMetrics>(openedTerminal.current);
  const openedStatusBar = useRef(readStatusBarMetrics());
  const [statusBar, setStatusBar] = useState<StatusBarMetrics>(openedStatusBar.current);
  const openedChat = useRef(readChatMetrics());
  const [chat, setChat] = useState<ChatMetrics>(openedChat.current);
  const [treeStyle, setTreeStyle] = useState<TreeStyle>(readTreeStyle);
  const [exePath, setExePath] = useState("");
  const [version, setVersion] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [defaultFolder, setDefaultFolder] = useState("");
  const [appError, setAppError] = useState<string | null>(null);
  const [appearanceError, setAppearanceError] = useState<string | null>(null);

  const [gitAvailable, setGitAvailable] = useState(true);
  const [credentialManager, setCredentialManager] = useState(false);
  const [helperConfigured, setHelperConfigured] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("");
  const [autocrlf, setAutocrlf] = useState("");
  const [accounts, setAccounts] = useState<string[]>([]);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [gitUsername, setGitUsername] = useState("");
  const [gitError, setGitError] = useState<string | null>(null);
  const [gitNotice, setGitNotice] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const signingInRef = useRef(false);
  const actionRef = useRef(false);
  const mountedRef = useRef(true);
  const folderPreviewRef = useRef(0);

  const [commitAgent, setCommitAgent] = useState("");
  const aiLoadedRef = useRef(false);
  const [prompts, setPrompts] = useState<AiPrompts>(withDefaultPrompts(undefined));
  const [promptTab, setPromptTab] = useState(0);

  const [editorBaseline, setEditorBaseline] = useState(() => JSON.stringify(useSettings.getState().editor));
  const [editorDraft, setEditorDraft] = useState<EditorSettings>(() => ({ ...useSettings.getState().editor }));
  const [editorError, setEditorError] = useState<string | null>(null);
  const [agentBaseline, setAgentBaseline] = useState(() => JSON.stringify(agentDraftFrom(useSettings.getState().agents)));
  const [agentDraft, setAgentDraft] = useState<AgentSettingsDraft>(() => agentDraftFrom(useSettings.getState().agents));
  const [agentError, setAgentError] = useState<string | null>(null);
  const linkTarget = useSettings((state) => state.linkTarget);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [mcpBaseline, setMcpBaseline] = useState(() => JSON.stringify(mcpDraftFrom(useSettings.getState().agents.mcpServers)));
  const [mcpDraft, setMcpDraft] = useState<McpServerDraft[]>(() => mcpDraftFrom(useSettings.getState().agents.mcpServers));
  const [mcpError, setMcpError] = useState<string | null>(null);
  const singleProjectOpen = useSettings((state) => state.singleProjectOpen);
  const baselineRef = useRef<SettingsSnapshot | null>(null);
  const editorBaselineRef = useRef(editorBaseline);
  const editorDraftRef = useRef(editorDraft);
  const agentBaselineRef = useRef(agentBaseline);
  const agentDraftRef = useRef(agentDraft);
  const agentErrorRef = useRef(agentError);
  const mcpBaselineRef = useRef(mcpBaseline);
  const mcpDraftRef = useRef(mcpDraft);
  const mcpErrorRef = useRef(mcpError);
  const appErrorRef = useRef(appError);
  const appearanceErrorRef = useRef(appearanceError);
  const editorErrorRef = useRef(editorError);
  const gitErrorRef = useRef(gitError);
  const gitAvailableRef = useRef(gitAvailable);
  const timerRef = useRef<number | null>(null);
  const tailRef = useRef(Promise.resolve());
  const persistRef = useRef<() => Promise<void>>(async () => {});
  const enqueueRef = useRef<() => void>(() => {});
  const bodyRef = useRef<HTMLDivElement>(null);
  const statusGenRef = useRef(0);
  const spinStartedRef = useRef<number | null>(null);
  const saveStatusRef = useRef<SaveStatus>("idle");
  const liveRef = useRef<LiveSettings>({
    settledFolder,
    zoom,
    theme,
    colorMode,
    toolbarLabels,
    projects,
    explorer,
    terminal,
    statusBar,
    chat,
    treeStyle,
    name,
    email,
    defaultBranch,
    autocrlf,
    commitAgent,
    prompts,
    selectedPrompt,
  });
  editorDraftRef.current = editorDraft;
  agentDraftRef.current = agentDraft;
  agentErrorRef.current = agentError;
  mcpDraftRef.current = mcpDraft;
  mcpErrorRef.current = mcpError;
  appErrorRef.current = appError;
  appearanceErrorRef.current = appearanceError;
  editorErrorRef.current = editorError;
  gitErrorRef.current = gitError;
  gitAvailableRef.current = gitAvailable;
  saveStatusRef.current = saveStatus;
  liveRef.current = {
    settledFolder,
    zoom,
    theme,
    colorMode,
    toolbarLabels,
    projects,
    explorer,
    terminal,
    statusBar,
    chat,
    treeStyle,
    name,
    email,
    defaultBranch,
    autocrlf,
    commitAgent,
    prompts,
    selectedPrompt,
  };

  useEffect(() => {
    let cancelled = false;
    void appExecutable()
      .then((path) => {
        if (!cancelled) {
          setExePath(path);
        }
      })
      .catch((caught) => {
        if (!cancelled && mountedRef.current) {
          setAppError(messageOf(caught));
        }
      });
    void appVersion()
      .then((current) => {
        if (!cancelled) {
          setVersion(current.trim().replace(/^v/i, ""));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVersion("");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (signingInRef.current) {
        void gitCancelSignIn();
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      enqueueRef.current();
    };
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let goal = body.scrollTop;
    let frame = 0;

    const stop = () => {
      if (!frame) return;
      window.cancelAnimationFrame(frame);
      frame = 0;
    };

    const glide = () => {
      const distance = goal - body.scrollTop;
      if (Math.abs(distance) < 0.5) {
        body.scrollTop = goal;
        frame = 0;
        return;
      }
      body.scrollTop += distance * RANGE_SCROLL_EASE;
      frame = window.requestAnimationFrame(glide);
    };

    const onWheel = (event: WheelEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest("input[type='range']")) {
        if (frame) {
          stop();
          goal = body.scrollTop;
        }
        return;
      }
      if (!event.cancelable) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? body.clientHeight : 1;
      const max = Math.max(0, body.scrollHeight - body.clientHeight);
      const base = frame ? goal : body.scrollTop;
      goal = Math.min(max, Math.max(0, base + event.deltaY * unit * RANGE_SCROLL_SCALE));
      if (!frame) frame = window.requestAnimationFrame(glide);
    };
    body.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stop();
      body.removeEventListener("wheel", onWheel);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snapshot = openedSnapshot(openedAppearance.current.theme, openedAppearance.current.colorMode);
      const [appResult, gitResult, aiResult] = await Promise.allSettled([
        appSettings(),
        gitSettings(),
        aiSettings(),
      ]);
      if (cancelled) {
        return;
      }

      if (appResult.status === "fulfilled") {
        const settings = appResult.value;
        useSettings.setState({ linkTarget: normalizeLinkTarget(settings.linkTarget) });
        const shownFolder = folderOrBlank(settings.settingsFolder, settings.defaultSettingsFolder);
        setDefaultFolder(settings.defaultSettingsFolder);
        setFolder(shownFolder);
        setSettledFolder(shownFolder);
        setWarning(settings.warning);
        setPrompts(withDefaultPrompts(settings.prompts));
        snapshot.folder = shownFolder;
        snapshot.prompts = withDefaultPrompts(settings.prompts);
        const appearance = settings.shared
          ? {
              theme: normalizeTheme(settings.theme),
              colorMode: normalizeColorMode(settings.colorMode),
            }
          : readAppearance();
        openedAppearance.current = appearance;
        setTheme(appearance.theme);
        setColorMode(appearance.colorMode);
        snapshot.theme = appearance.theme;
        snapshot.colorMode = appearance.colorMode;
        if (settings.shared) {
          const nextZoom = clampDialogZoom(settings.fontZoom);
          const nextTree = treeStyleFrom(settings);
          setZoom(nextZoom);
          setToolbarLabels(settings.toolbarLabels);
          setTreeStyle(nextTree);
          const nextProjects = projectsMetricsFromSettings(settings);
          const nextExplorer = explorerMetricsFromSettings(settings);
          snapshot.zoom = nextZoom;
          snapshot.toolbarLabels = settings.toolbarLabels;
          snapshot.projects = nextProjects;
          snapshot.explorer = nextExplorer;
          snapshot.treeStyle = nextTree;
          setProjects(nextProjects);
          openedProjects.current = nextProjects;
          setExplorer(nextExplorer);
          openedExplorer.current = nextExplorer;
          const nextTerminal = terminalMetricsFromSettings(settings);
          snapshot.terminal = nextTerminal;
          setTerminal(nextTerminal);
          openedTerminal.current = nextTerminal;
          const nextStatusBar = statusBarMetricsFromSettings(settings);
          snapshot.statusBar = nextStatusBar;
          setStatusBar(nextStatusBar);
          openedStatusBar.current = nextStatusBar;
          const nextChat = chatMetricsFromSettings(settings);
          snapshot.chat = nextChat;
          setChat(nextChat);
          openedChat.current = nextChat;
          applyAppearance(appearance.theme, appearance.colorMode);
          applyProjectsMetrics(nextProjects);
          applyExplorerMetrics(nextExplorer);
          applyTerminalMetrics(nextTerminal);
          applyStatusBarMetrics(nextStatusBar);
          applyChatMetrics(nextChat);
        }
      } else {
        setAppError(messageOf(appResult.reason));
      }

      if (gitResult.status === "fulfilled") {
        applyAll(gitResult.value);
        snapshot.name = gitResult.value.name;
        snapshot.email = gitResult.value.email;
        snapshot.defaultBranch = gitResult.value.defaultBranch;
        snapshot.autocrlf = gitResult.value.autocrlf;
      } else {
        setGitError(messageOf(gitResult.reason));
      }

      if (aiResult.status === "fulfilled") {
        const settings = aiResult.value;
        const nextPrompts = withDefaultPrompts(settings.prompts);
        setCommitAgent(settings.agent);
        setPrompts(nextPrompts);
        snapshot.commitAgent = settings.agent;
        snapshot.prompts = nextPrompts;
        aiLoadedRef.current = true;
      } else {
        setGitError(messageOf(aiResult.reason));
      }

      if (!cancelled) {
        baselineRef.current = snapshot;
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const applyAccount = (settings: GitSettings) => {
    setGitAvailable(settings.gitAvailable);
    setCredentialManager(settings.credentialManager);
    setHelperConfigured(settings.helperConfigured);
    setAccounts(settings.accounts);
    setAccountsError(settings.accountsError);
  };

  const applyAll = (settings: GitSettings) => {
    applyAccount(settings);
    setName(settings.name);
    setEmail(settings.email);
    setDefaultBranch(settings.defaultBranch);
    setAutocrlf(settings.autocrlf);
  };

  const remember = (patch: Partial<SettingsSnapshot>) => {
    const current = baselineRef.current;
    if (!current) return;
    baselineRef.current = { ...current, ...patch };
  };

  const ifMounted = (run: () => void) => {
    if (mountedRef.current) run();
  };

  const setStatus = (status: SaveStatus) => {
    statusGenRef.current += 1;
    const gen = statusGenRef.current;

    const show = () => {
      ifMounted(() => setSaveStatus(status));
      if (status === "saved") {
        window.setTimeout(() => {
          if (statusGenRef.current === gen) ifMounted(() => setSaveStatus("idle"));
        }, 1600);
      }
    };

    if (status === "saving") {
      spinStartedRef.current ??= performance.now();
      show();
      return;
    }

    const started = spinStartedRef.current;
    const remaining = started === null ? 0 : MIN_SAVE_SPIN_MS - (performance.now() - started);
    if (remaining <= 0) {
      spinStartedRef.current = null;
      show();
      return;
    }

    window.setTimeout(() => {
      if (statusGenRef.current !== gen) return;
      spinStartedRef.current = null;
      show();
    }, remaining);
  };

  const showSection = (section: SettingsTab) => {
    setTab(section);
    useEditor.getState().openSettings(section);
  };

  const busy = pickingFolder || signingIn || signingOut !== null;

  const chooseTheme = (next: ThemeId) => {
    setTheme(next);
    applyAppearance(next, colorMode);
  };

  const chooseColorMode = (next: ColorMode) => {
    setColorMode(next);
    applyAppearance(theme, next);
  };

  const chooseProjects = (patch: Partial<ProjectsMetrics>) => {
    const next = projectsMetricsFrom({ ...projects, ...patch });
    setProjects(next);
    applyProjectsMetrics(next);
  };

  const chooseExplorer = (patch: Partial<ExplorerMetrics>) => {
    const next = explorerMetricsFrom({ ...explorer, ...patch });
    setExplorer(next);
    applyExplorerMetrics(next);
  };

  const chooseTerminal = (patch: Partial<TerminalMetrics>) => {
    const next = terminalMetricsFrom({ ...terminal, ...patch });
    setTerminal(next);
    applyTerminalMetrics(next);
  };

  const chooseStatusBar = (patch: Partial<StatusBarMetrics>) => {
    const next = statusBarMetricsFrom({ ...statusBar, ...patch });
    setStatusBar(next);
    applyStatusBarMetrics(next);
  };

  const chooseChat = (patch: Partial<ChatMetrics>) => {
    const next = chatMetricsFrom({ ...chat, ...patch });
    setChat(next);
    applyChatMetrics(next);
  };

  const chooseLinkTarget = (next: LinkTarget) => {
    if (next === useSettings.getState().linkTarget) return;
    setBrowserError(null);
    setStatus("saving");
    void useSettings
      .getState()
      .saveLinkTarget(next)
      .then(() => setStatus("saved"))
      .catch((caught) => {
        ifMounted(() => setBrowserError(messageOf(caught)));
        setStatus("error");
      });
  };

  const applyFolderPreview = async (path: string) => {
    const token = (folderPreviewRef.current += 1);
    const preview = await previewAppSettings(path);
    if (!mountedRef.current || token !== folderPreviewRef.current) {
      return;
    }
    const shown = folderOrBlank(preview.settingsFolder || path, preview.defaultSettingsFolder);
    setFolder(shown);
    setSettledFolder(shown);
    setWarning(preview.warning);
    if (!preview.shared) {
      return;
    }
    const appearance = {
      theme: normalizeTheme(preview.theme),
      colorMode: normalizeColorMode(preview.colorMode),
    };
    setTheme(appearance.theme);
    setColorMode(appearance.colorMode);
    setZoom(clampDialogZoom(preview.fontZoom));
    setToolbarLabels(preview.toolbarLabels);
    setTreeStyle(treeStyleFrom(preview));
    const nextProjects = projectsMetricsFromSettings(preview);
    setProjects(nextProjects);
    applyProjectsMetrics(nextProjects);
    const nextExplorer = explorerMetricsFromSettings(preview);
    setExplorer(nextExplorer);
    applyExplorerMetrics(nextExplorer);
    const nextTerminal = terminalMetricsFromSettings(preview);
    setTerminal(nextTerminal);
    applyTerminalMetrics(nextTerminal);
    const nextStatusBar = statusBarMetricsFromSettings(preview);
    setStatusBar(nextStatusBar);
    applyStatusBarMetrics(nextStatusBar);
    const nextChat = chatMetricsFromSettings(preview);
    setChat(nextChat);
    applyChatMetrics(nextChat);
    setPrompts(withDefaultPrompts(preview.prompts));
    setCommitAgent(preview.commitAgent || preview.agents.defaultAgent);
    applyAppearance(appearance.theme, appearance.colorMode);
  };

  const browse = async () => {
    folderPreviewRef.current += 1;
    setAppError(null);
    setPickingFolder(true);
    try {
      const picked = await openFolder({
        directory: true,
        multiple: false,
        title: "Choose the settings folder",
        defaultPath: folder.trim() || undefined,
      });
      const path = pickedFolderPath(picked);
      if (!path) {
        return;
      }
      setFolder(path);
      setWarning(null);
      await applyFolderPreview(path);
    } catch (caught) {
      if (mountedRef.current) {
        setAppError(messageOf(caught));
      }
    } finally {
      window.setTimeout(() => {
        if (mountedRef.current) {
          setPickingFolder(false);
        }
      }, 500);
    }
  };

  const commitFolder = async (value: string) => {
    const path = value.trim();
    if (!path) {
      if (liveRef.current.settledFolder !== "") {
        setFolder("");
        setSettledFolder("");
        setWarning(null);
      }
      return;
    }
    if (path === liveRef.current.settledFolder.trim()) return;
    setAppError(null);
    try {
      await applyFolderPreview(path);
    } catch (caught) {
      setAppError(messageOf(caught));
    }
  };

  const assignError = (current: string | null, next: string | null, apply: (value: string | null) => void) => {
    if (current === next) return current;
    ifMounted(() => apply(next));
    return next;
  };

  const saveApp = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettings }> => {
    const savedBaseline = baselineRef.current;
    const live = liveRef.current;
    if (!savedBaseline) return { ok: true };
    const draft = snapshotFrom(live);
    const folderDirty = tabHasChanges("app", savedBaseline, draft);
    const lookDirty = tabHasChanges("appearance", savedBaseline, draft);
    if (!folderDirty && !lookDirty) return { ok: true };
    try {
      const saved = await saveAppSettings({
        settingsFolder: live.settledFolder.trim(),
        fontZoom: live.zoom,
        theme: live.theme,
        colorMode: live.colorMode,
        toolbarLabels: live.toolbarLabels,
        ...live.treeStyle,
        projectsRowHeight: live.projects.rowHeight,
        projectsPadding: live.projects.padding,
        projectsTextSize: live.projects.textSize,
        explorerRowHeight: live.explorer.rowHeight,
        explorerPadding: live.explorer.padding,
        explorerTextSize: live.explorer.textSize,
        terminalFontSize: live.terminal.fontSize,
        terminalLineHeight: live.terminal.lineHeight,
        statusBarTextSize: live.statusBar.textSize,
        statusBarGroupGap: live.statusBar.groupGap,
        chatTextSize: live.chat.textSize,
        chatLineHeight: live.chat.lineHeight,
        chatMessageGap: live.chat.messageGap,
        chatWidth: live.chat.width,
        selectedPrompt: live.selectedPrompt,
        prompts: live.prompts,
      });
      const nextProjects = projectsMetricsFromSettings(saved);
      const nextExplorer = explorerMetricsFromSettings(saved);
      const nextTerminal = terminalMetricsFromSettings(saved);
      const nextStatusBar = statusBarMetricsFromSettings(saved);
      const nextChat = chatMetricsFromSettings(saved);
      if (sameProjectsMetrics(liveRef.current.projects, live.projects)) {
        liveRef.current = { ...liveRef.current, projects: nextProjects };
        ifMounted(() => setProjects(nextProjects));
      }
      if (sameExplorerMetrics(liveRef.current.explorer, live.explorer)) {
        liveRef.current = { ...liveRef.current, explorer: nextExplorer };
        ifMounted(() => setExplorer(nextExplorer));
      }
      if (sameTerminalMetrics(liveRef.current.terminal, live.terminal)) {
        liveRef.current = { ...liveRef.current, terminal: nextTerminal };
        ifMounted(() => setTerminal(nextTerminal));
      }
      if (sameStatusBarMetrics(liveRef.current.statusBar, live.statusBar)) {
        liveRef.current = { ...liveRef.current, statusBar: nextStatusBar };
        ifMounted(() => setStatusBar(nextStatusBar));
      }
      if (sameChatMetrics(liveRef.current.chat, live.chat)) {
        liveRef.current = { ...liveRef.current, chat: nextChat };
        ifMounted(() => setChat(nextChat));
      }
      openedProjects.current = nextProjects;
      openedExplorer.current = nextExplorer;
      openedTerminal.current = nextTerminal;
      openedStatusBar.current = nextStatusBar;
      openedChat.current = nextChat;
      openedAppearance.current = { theme: live.theme, colorMode: live.colorMode };
      remember({
        folder: live.settledFolder,
        zoom: live.zoom,
        theme: live.theme,
        colorMode: live.colorMode,
        toolbarLabels: live.toolbarLabels,
        projects: sameProjectsMetrics(liveRef.current.projects, nextProjects) ? nextProjects : live.projects,
        explorer: sameExplorerMetrics(liveRef.current.explorer, nextExplorer) ? nextExplorer : live.explorer,
        terminal: sameTerminalMetrics(liveRef.current.terminal, nextTerminal) ? nextTerminal : live.terminal,
        statusBar: sameStatusBarMetrics(liveRef.current.statusBar, nextStatusBar) ? nextStatusBar : live.statusBar,
        chat: sameChatMetrics(liveRef.current.chat, nextChat) ? nextChat : live.chat,
        treeStyle: live.treeStyle,
        prompts: [live.prompts[0], live.prompts[1], live.prompts[2]],
      });
      appErrorRef.current = assignError(appErrorRef.current, null, setAppError);
      appearanceErrorRef.current = assignError(appearanceErrorRef.current, null, setAppearanceError);
      return { ok: true, saved: true, settings: saved };
    } catch (caught) {
      const message = messageOf(caught);
      if (folderDirty) appErrorRef.current = assignError(appErrorRef.current, message, setAppError);
      if (lookDirty) appearanceErrorRef.current = assignError(appearanceErrorRef.current, message, setAppearanceError);
      return { ok: false };
    }
  };

  const saveEditor = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettings }> => {
    const source = editorDraftRef.current;
    if (JSON.stringify(source) === editorBaselineRef.current) return { ok: true };
    const clamp = (value: number, min: number, max: number, fallback: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback);
    const next: EditorSettings = {
      ...source,
      fontFamily: source.fontFamily.trim(),
      fontSize: clamp(source.fontSize, 8, 40, DEFAULT_EDITOR_SETTINGS.fontSize),
      lineHeight: clamp(source.lineHeight, 0, 80, 0),
      tabSize: clamp(source.tabSize, 1, 16, DEFAULT_EDITOR_SETTINGS.tabSize),
      autoSaveDelay: clamp(source.autoSaveDelay, 200, 60000, DEFAULT_EDITOR_SETTINGS.autoSaveDelay),
    };
    try {
      await useSettings.getState().saveEditor(next);
      const unchanged = editorDraftRef.current === source;
      editorBaselineRef.current = JSON.stringify(next);
      if (unchanged) {
        editorDraftRef.current = next;
        ifMounted(() => setEditorDraft(next));
      }
      ifMounted(() => setEditorBaseline(editorBaselineRef.current));
      editorErrorRef.current = assignError(editorErrorRef.current, null, setEditorError);
      return { ok: true, saved: true, settings: useSettings.getState().settings ?? undefined };
    } catch (caught) {
      editorErrorRef.current = assignError(editorErrorRef.current, messageOf(caught), setEditorError);
      return { ok: false };
    }
  };

  const saveAgents = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettings; invalid?: boolean }> => {
    const source = agentDraftRef.current;
    const sourceJson = JSON.stringify(source);
    if (sourceJson === agentBaselineRef.current) return { ok: true };
    const runtime = useAgents.getState().runtime;
    const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : ["codex", "claude", "gemini"];
    const result = agentSettingsFromDraft(withoutBlankAgents(source), builtins, useSettings.getState().agents.mcpServers ?? []);
    if ("error" in result) {
      agentErrorRef.current = assignError(agentErrorRef.current, result.error, setAgentError);
      return { ok: false, invalid: true };
    }
    try {
      await useSettings.getState().saveAgents(result.settings);
      agentBaselineRef.current = sourceJson;
      ifMounted(() => setAgentBaseline(sourceJson));
      agentErrorRef.current = assignError(agentErrorRef.current, null, setAgentError);
      return { ok: true, saved: true, settings: useSettings.getState().settings ?? undefined };
    } catch (caught) {
      agentErrorRef.current = assignError(agentErrorRef.current, messageOf(caught), setAgentError);
      return { ok: false };
    }
  };

  const saveMcp = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettings; invalid?: boolean }> => {
    const source = mcpDraftRef.current;
    const sourceJson = JSON.stringify(source);
    if (sourceJson === mcpBaselineRef.current) return { ok: true };
    const result = mcpSettingsFromDraft(withoutBlankMcp(source));
    if ("error" in result) {
      mcpErrorRef.current = assignError(mcpErrorRef.current, result.error, setMcpError);
      return { ok: false, invalid: true };
    }
    try {
      const current = useSettings.getState().agents;
      await useSettings.getState().saveAgents({ ...current, mcpServers: result.servers });
      mcpBaselineRef.current = sourceJson;
      ifMounted(() => setMcpBaseline(sourceJson));
      mcpErrorRef.current = assignError(mcpErrorRef.current, null, setMcpError);
      return { ok: true, saved: true, settings: useSettings.getState().settings ?? undefined };
    } catch (caught) {
      mcpErrorRef.current = assignError(mcpErrorRef.current, messageOf(caught), setMcpError);
      return { ok: false };
    }
  };

  const signIn = async () => {
    if (actionRef.current) {
      return;
    }
    const requested = gitUsername.trim();
    if (accounts.length > 0 && !requested) {
      setGitError("Enter the GitHub username to add.");
      setGitNotice(null);
      return;
    }
    const before = accounts;
    actionRef.current = true;
    signingInRef.current = true;
    setSigningIn(true);
    setCancelling(false);
    setGitError(null);
    setGitNotice(null);
    try {
      const next = await gitSignIn(requested);
      if (!mountedRef.current) {
        return;
      }
      applyAccount(next);
      setGitUsername("");
      setGitNotice(signInNotice(before, next.accounts, requested));
    } catch (caught) {
      if (!mountedRef.current) {
        return;
      }
      const message = messageOf(caught);
      try {
        const latest = await gitSettings();
        if (mountedRef.current) {
          applyAccount(latest);
        }
      } catch {
        // Keep the sign-in error when settings cannot be reloaded.
      }
      if (!mountedRef.current) {
        return;
      }
      if (message.toLowerCase().includes("cancelled")) {
        setGitNotice("Sign-in was cancelled.");
      } else {
        setGitError(message);
      }
    } finally {
      signingInRef.current = false;
      actionRef.current = false;
      if (mountedRef.current) {
        setSigningIn(false);
        setCancelling(false);
      }
    }
  };

  const cancelSignIn = () => {
    setCancelling(true);
    void gitCancelSignIn();
  };

  const signOut = async (account: string) => {
    if (actionRef.current) {
      return;
    }
    actionRef.current = true;
    setSigningOut(account);
    setGitError(null);
    setGitNotice(null);
    try {
      const next = await gitSignOut(account);
      if (!mountedRef.current) {
        return;
      }
      applyAccount(next);
      setGitNotice("Signed out.");
    } catch (caught) {
      if (mountedRef.current) {
        setGitError(messageOf(caught));
      }
    } finally {
      actionRef.current = false;
      if (mountedRef.current) {
        setSigningOut(null);
      }
    }
  };

  const saveGit = async (): Promise<{ ok: boolean; saved?: boolean; invalid?: boolean; busy?: boolean; ai?: boolean }> => {
    const savedBaseline = baselineRef.current;
    const live = liveRef.current;
    if (!savedBaseline || !gitAvailableRef.current) return { ok: true };
    const draft = snapshotFrom(live);
    if (!tabHasChanges("git", savedBaseline, draft)) {
      if (gitErrorRef.current === GIT_IDENTITY_ERROR) {
        gitErrorRef.current = assignError(gitErrorRef.current, null, setGitError);
      }
      return { ok: true };
    }
    if (actionRef.current) return { ok: false, busy: true };
    if (!draft.name || !draft.email) {
      gitErrorRef.current = assignError(gitErrorRef.current, GIT_IDENTITY_ERROR, setGitError);
      return { ok: false, invalid: true };
    }
    actionRef.current = true;
    try {
      await saveGitSettings({
        name: draft.name,
        email: draft.email,
        defaultBranch: draft.defaultBranch,
        autocrlf: draft.autocrlf,
      });
      const nextPrompts: AiPrompts = [draft.prompts[0], draft.prompts[1], draft.prompts[2]];
      let ai = false;
      if (aiLoadedRef.current && draft.commitAgent) {
        await saveAiSettings({ agent: draft.commitAgent, prompts: nextPrompts });
        ai = true;
      }
      if (liveRef.current.name.trim() === draft.name) ifMounted(() => setName(draft.name));
      if (liveRef.current.email.trim() === draft.email) ifMounted(() => setEmail(draft.email));
      if (liveRef.current.defaultBranch.trim() === draft.defaultBranch) ifMounted(() => setDefaultBranch(draft.defaultBranch));
      remember({
        name: draft.name,
        email: draft.email,
        defaultBranch: draft.defaultBranch,
        autocrlf: draft.autocrlf,
        commitAgent: draft.commitAgent,
        prompts: nextPrompts,
      });
      gitErrorRef.current = assignError(gitErrorRef.current, null, setGitError);
      return { ok: true, saved: true, ai };
    } catch (caught) {
      gitErrorRef.current = assignError(gitErrorRef.current, messageOf(caught), setGitError);
      return { ok: false };
    } finally {
      actionRef.current = false;
    }
  };

  const sectionDirty = () => {
    const savedBaseline = baselineRef.current;
    const draft = snapshotFrom(liveRef.current);
    return {
      app: savedBaseline !== null && tabHasChanges("app", savedBaseline, draft),
      appearance: savedBaseline !== null && tabHasChanges("appearance", savedBaseline, draft),
      editor: JSON.stringify(editorDraftRef.current) !== editorBaselineRef.current,
      agents: JSON.stringify(agentDraftRef.current) !== agentBaselineRef.current,
      mcp: JSON.stringify(mcpDraftRef.current) !== mcpBaselineRef.current,
      git: savedBaseline !== null && gitAvailableRef.current && tabHasChanges("git", savedBaseline, draft),
    };
  };

  const persistDraft = async () => {
    const initial = sectionDirty();
    if (!initial.appearance && appearanceErrorRef.current) appearanceErrorRef.current = assignError(appearanceErrorRef.current, null, setAppearanceError);
    if (!initial.editor && editorErrorRef.current) editorErrorRef.current = assignError(editorErrorRef.current, null, setEditorError);
    if (!initial.agents && agentErrorRef.current) agentErrorRef.current = assignError(agentErrorRef.current, null, setAgentError);
    if (!initial.mcp && mcpErrorRef.current) mcpErrorRef.current = assignError(mcpErrorRef.current, null, setMcpError);
    if (!initial.git && gitErrorRef.current === GIT_IDENTITY_ERROR) gitErrorRef.current = assignError(gitErrorRef.current, null, setGitError);
    if (!initial.app && !initial.appearance && !initial.editor && !initial.agents && !initial.mcp && !initial.git) {
      const blocked = Boolean(appearanceErrorRef.current || editorErrorRef.current || agentErrorRef.current || mcpErrorRef.current || gitErrorRef.current === GIT_IDENTITY_ERROR);
      if (!blocked && saveStatusRef.current === "error") setStatus("idle");
      return;
    }
    setStatus("saving");
    let latest: AppSettings | null = null;
    let savedAny = false;
    let problem = false;
    let aiSaved = false;
    let appearanceFailed = false;
    for (let pass = 0; pass < 5; pass += 1) {
      const dirty = sectionDirty();
      if (!dirty.app && !dirty.appearance && !dirty.editor && !dirty.agents && !dirty.mcp && !dirty.git) break;
      let wrote = false;
      if (dirty.app || dirty.appearance) {
        const result = await saveApp();
        if (result.settings) latest = result.settings;
        if (result.saved) wrote = true;
        if (!result.ok) {
          problem = true;
          appearanceFailed = appearanceFailed || dirty.appearance;
        }
      }
      if (dirty.editor) {
        const result = await saveEditor();
        if (result.settings) latest = result.settings;
        if (result.saved) wrote = true;
        if (!result.ok) problem = true;
      }
      if (dirty.agents) {
        const result = await saveAgents();
        if (result.settings) latest = result.settings;
        if (result.saved) wrote = true;
        if (!result.ok) problem = true;
      }
      if (dirty.mcp) {
        const result = await saveMcp();
        if (result.settings) latest = result.settings;
        if (result.saved) wrote = true;
        if (!result.ok) problem = true;
      }
      if (dirty.git) {
        const result = await saveGit();
        if (result.ai) aiSaved = true;
        if (result.busy) {
          savedAny = savedAny || wrote;
          window.setTimeout(() => enqueueRef.current(), AUTOSAVE_DELAY_MS);
          break;
        }
        if (result.saved) wrote = true;
        if (!result.ok) problem = true;
      }
      savedAny = savedAny || wrote;
      if (!wrote || problem) break;
    }
    if (!mountedRef.current && appearanceFailed) {
      applyAppearance(openedAppearance.current.theme, openedAppearance.current.colorMode);
      applyProjectsMetrics(openedProjects.current);
      applyExplorerMetrics(openedExplorer.current);
      applyTerminalMetrics(openedTerminal.current);
      applyStatusBarMetrics(openedStatusBar.current);
      applyChatMetrics(openedChat.current);
    }
    if (latest) onSaved(latest);
    if (aiSaved) onAiSaved();
    if (problem) setStatus("error");
    else if (savedAny) setStatus("saved");
    else setStatus("idle");
  };

  persistRef.current = persistDraft;

  const enqueuePersist = () => {
    const job = tailRef.current.then(() => persistRef.current());
    tailRef.current = job.then(
      () => undefined,
      () => undefined,
    );
  };
  enqueueRef.current = enqueuePersist;

  const flushSave = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    enqueuePersist();
  };

  const autosaveKey = JSON.stringify({
    settledFolder,
    zoom,
    theme,
    colorMode,
    toolbarLabels,
    projects,
    explorer,
    terminal,
    statusBar,
    chat,
    treeStyle,
    editorDraft,
    agentDraft,
    mcpDraft,
    name,
    email,
    defaultBranch,
    autocrlf,
    commitAgent,
    prompts,
  });

  useEffect(() => {
    if (loading) return;
    const timer = window.setTimeout(() => enqueueRef.current(), AUTOSAVE_DELAY_MS);
    timerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
  }, [loading, autosaveKey]);

  const revealExe = async () => {
    if (!exePath) {
      return;
    }
    setAppError(null);
    try {
      await revealInExplorer(exePath);
    } catch (caught) {
      if (mountedRef.current) {
        setAppError(messageOf(caught));
      }
    }
  };

  const saveStatusLabel = saveStatus === "saving" ? "Saving…" : saveStatus === "error" ? "Couldn't save" : "All changes saved";

  return (
    <div
      id="settings-editor"
      data-text-find=""
      className="flex min-h-0 flex-1 flex-col bg-zinc-900"
      onClick={(event) => openSettingsLink(event, (message) => setBrowserError(message))}
    >
      <div id="settings-editor-toolbar" className="shrink-0 border-b border-zinc-800">
        <div id="settings-editor-toolbar-inner" className="mx-auto flex w-full max-w-6xl items-center gap-3 px-4 py-2">
          <div style={{width: "18px"}} id='settings-tabs-left' className="flex shrink-0 items-center">
            <button type="button" className="flex items-center justify-center w-full h-full"></button>
          </div>
          <div id="settings-tabs-center" className="flex h-8 min-w-0 flex-1 overflow-hidden rounded-md border border-zinc-700" role="tablist" aria-label="Settings">
            {SETTINGS_TABS.map((item) => {
              const selected = tab === item.id;
              return (
                <button
                  id={`settings-tab-${item.id}`}
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={panelId(item.id)}
                  onClick={() => showSection(item.id)}
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-center justify-center px-2 text-sm select-none",
                    selected ? "bg-sky-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800",
                  )}
                >
                  <span id={`settings-tab-${item.id}-label`} className="truncate text-xs font-medium">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
          <div id="settings-tabs-right" style={{width: "18px"}} className="flex shrink-0 items-center">
            <div
              id="settings-save-status"
              className="flex w-full items-center justify-center"
              role="status"
              aria-live="polite"
              title={saveStatusLabel}
            >
              {saveStatus === "saving" ? (
                <Loader2 id="settings-save-status-spinner" size={16} className="animate-spin text-zinc-400" aria-hidden="true" />
              ) : saveStatus === "error" ? (
                <AlertCircle id="settings-save-status-error" size={16} className="text-red-400" aria-hidden="true" />
              ) : (
                <Check id="settings-save-status-check" size={16} className="text-zinc-600" aria-hidden="true" />
              )}
            </div>
          </div>
        </div>
      </div>
      <div id="settings-editor-body" ref={bodyRef} className="settings-editor-body min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain">
        {/* The tabs hard-code text-sm, which Tailwind 4 resolves through --text-sm. */}
        <div id="settings-editor-content" className="mx-auto flex w-full max-w-6xl flex-col px-4 py-3 text-sm [--text-sm:0.8125rem]">

          {loading && tab !== "editor" && tab !== "agents" && tab !== "mcp" && tab !== "browser" ? <SettingsTabSkeleton tab={tab} /> : null}

          {tab === "editor" ? (
            <EditorSettingsTab
              busy={busy}
              value={editorDraft}
              error={editorError}
              onChange={(patch) => {
                setEditorDraft((current) => ({ ...current, ...patch }));
                setEditorError(null);
              }}
              onReset={() => setEditorDraft({ ...DEFAULT_EDITOR_SETTINGS })}
              onSubmit={flushSave}
            />
          ) : null}

          {tab === "agents" ? (
            <AgentSettingsTab
              busy={busy}
              value={agentDraft}
              error={agentError}
              onChange={(patch) => {
                setAgentDraft((current) => ({ ...current, ...patch }));
                setAgentError(null);
              }}
              onSubmit={flushSave}
            />
          ) : null}

          {tab === "mcp" ? (
            <McpSettingsTab
              busy={busy}
              value={mcpDraft}
              error={mcpError}
              onChange={(servers) => {
                setMcpDraft(servers);
                setMcpError(null);
              }}
              onSubmit={flushSave}
            />
          ) : null}

          {!loading && tab === "app" ? (
            <AppSettingsTab
              busy={busy}
              folder={folder}
              defaultFolder={defaultFolder}
              exePath={exePath}
              version={version}
              warning={warning}
              error={appError}
              onFolderChange={(value) => {
                setFolder(value);
                setWarning(null);
                setAppError(null);
              }}
              onFolderCommit={() => void commitFolder(folder)}
              onRevealExe={() => void revealExe()}
              onCheckForUpdates={onCheckForUpdates}
              checkingUpdates={checkingUpdates}
              singleProjectOpen={singleProjectOpen}
              onSingleProjectOpenChange={(next) => {
                setAppError(null);
                setStatus("saving");
                void useSettings
                  .getState()
                  .saveSingleProjectOpen(next)
                  .then(() => setStatus("saved"))
                  .catch((caught) => {
                    ifMounted(() => setAppError(messageOf(caught)));
                    setStatus("error");
                  });
              }}
              onBrowse={() => void browse()}
              onClearFolder={() => {
                folderPreviewRef.current += 1;
                setFolder("");
                setSettledFolder("");
                setWarning(null);
                setAppError(null);
              }}
              onSubmit={() => {
                void commitFolder(folder);
              }}
            />
          ) : null}

          {!loading && tab === "appearance" ? (
            <AppearanceSettingsTab
              busy={busy}
              folder={folder}
              defaultFolder={defaultFolder}
              zoom={zoom}
              theme={theme}
              colorMode={colorMode}
              projects={projects}
              explorer={explorer}
              terminal={terminal}
              statusBar={statusBar}
              chat={chat}
              error={appearanceError}
              onZoomChange={(value) => setZoom(clampDialogZoom(value))}
              onThemeChange={chooseTheme}
              onColorModeChange={chooseColorMode}
              onProjectsChange={chooseProjects}
              onExplorerChange={chooseExplorer}
              onTerminalChange={chooseTerminal}
              onStatusBarChange={chooseStatusBar}
              onChatChange={chooseChat}
              onOpenEditorSettings={() => showSection("editor")}
              onSubmit={flushSave}
            />
          ) : null}

          {tab === "browser" ? (
            <BrowserSettingsTab busy={busy} value={linkTarget} error={browserError} onChange={chooseLinkTarget} />
          ) : null}

          {!loading && tab === "git" ? (
            <GitSettingsTab
              gitAvailable={gitAvailable}
              busy={busy}
              credentialManager={credentialManager}
              helperConfigured={helperConfigured}
              accounts={accounts}
              accountsError={accountsError}
              signingIn={signingIn}
              cancelling={cancelling}
              signingOut={signingOut}
              username={gitUsername}
              name={name}
              email={email}
              defaultBranch={defaultBranch}
              autocrlf={autocrlf}
              error={gitError}
              notice={gitNotice}
              commitAgent={commitAgent}
              prompts={prompts}
              promptTab={promptTab}
              onCommitAgentChange={setCommitAgent}
              onPromptTabChange={setPromptTab}
              onPromptChange={(index, value) => {
                setPrompts((current) => {
                  const next: AiPrompts = [...current];
                  next[index] = value;
                  return next;
                });
              }}
              onNameChange={setName}
              onEmailChange={setEmail}
              onDefaultBranchChange={setDefaultBranch}
              onAutocrlfChange={setAutocrlf}
              onUsernameChange={setGitUsername}
              onSignIn={() => void signIn()}
              onCancelSignIn={cancelSignIn}
              onSignOut={(account) => void signOut(account)}
              onSubmit={flushSave}
            />
          ) : null}

          {browserError && tab !== "browser" ? (
            <p id="settings-link-error" className="mt-3 text-sm text-red-400" role="alert">
              {browserError}
            </p>
          ) : null}

        </div>
      </div>
    </div>
  );
}

function openedSnapshot(theme: ThemeId, colorMode: ColorMode): SettingsSnapshot {
  return {
    folder: "",
    zoom: readZoom(),
    theme,
    colorMode,
    toolbarLabels: readToolbarLabels(),
    projects: readProjectsMetrics(),
    explorer: readExplorerMetrics(),
    terminal: readTerminalMetrics(),
    statusBar: readStatusBarMetrics(),
    chat: readChatMetrics(),
    treeStyle: readTreeStyle(),
    name: "",
    email: "",
    defaultBranch: "",
    autocrlf: "",
    commitAgent: "",
    prompts: withDefaultPrompts(undefined),
  };
}

function snapshotFrom(live: LiveSettings): SettingsSnapshot {
  return {
    folder: live.settledFolder,
    zoom: live.zoom,
    theme: live.theme,
    colorMode: live.colorMode,
    toolbarLabels: live.toolbarLabels,
    projects: live.projects,
    explorer: live.explorer,
    terminal: live.terminal,
    statusBar: live.statusBar,
    chat: live.chat,
    treeStyle: live.treeStyle,
    name: live.name.trim(),
    email: live.email.trim(),
    defaultBranch: live.defaultBranch.trim(),
    autocrlf: live.autocrlf,
    commitAgent: live.commitAgent.trim(),
    prompts: [live.prompts[0], live.prompts[1], live.prompts[2]],
  };
}

function sameTreeStyle(left: TreeStyle, right: TreeStyle) {
  return (
    left.folderColorBackground === right.folderColorBackground &&
    left.folderColorBackgroundUnique === right.folderColorBackgroundUnique &&
    left.folderFontColor === right.folderFontColor &&
    left.folderFontColorUnique === right.folderFontColorUnique &&
    left.folderIndicator === right.folderIndicator
  );
}

function withoutBlankAgents(draft: AgentSettingsDraft): AgentSettingsDraft {
  const customAgents = draft.customAgents.filter((agent) => agent.name.trim() || agent.label.trim() || agent.command.trim());
  return customAgents.length === draft.customAgents.length ? draft : { ...draft, customAgents };
}

function withoutBlankMcp(draft: McpServerDraft[]) {
  return draft.filter((server) => server.name.trim() || server.command.trim() || server.url.trim() || server.envText.trim() || server.headersText.trim());
}

function tabHasChanges(tab: SettingsTab, saved: SettingsSnapshot, draft: SettingsSnapshot) {
  if (tab === "app") {
    return draft.folder !== saved.folder;
  }
  if (tab === "appearance") {
    return (
      draft.zoom !== saved.zoom ||
      draft.theme !== saved.theme ||
      draft.colorMode !== saved.colorMode ||
      draft.toolbarLabels !== saved.toolbarLabels ||
      !sameTreeStyle(draft.treeStyle, saved.treeStyle) ||
      !sameProjectsMetrics(draft.projects, saved.projects) ||
      !sameExplorerMetrics(draft.explorer, saved.explorer) ||
      !sameTerminalMetrics(draft.terminal, saved.terminal) ||
      !sameStatusBarMetrics(draft.statusBar, saved.statusBar) ||
      !sameChatMetrics(draft.chat, saved.chat)
    );
  }
  if (tab === "git") {
    return (
      draft.name !== saved.name ||
      draft.email !== saved.email ||
      draft.defaultBranch !== saved.defaultBranch ||
      draft.autocrlf !== saved.autocrlf ||
      draft.commitAgent !== saved.commitAgent ||
      !promptsMatch(draft.prompts, saved.prompts)
    );
  }
  return false;
}

function promptsMatch(left: AiPrompts, right: AiPrompts) {
  return left[0] === right[0] && left[1] === right[1] && left[2] === right[2];
}

function signInNotice(before: string[], after: string[], requested: string) {
  const requestedMatch = after.find((account) => account.toLowerCase() === requested.toLowerCase());
  if (requested && requestedMatch) {
    const already = before.some((account) => account.toLowerCase() === requested.toLowerCase());
    return already ? `Signed in again as ${requestedMatch}.` : `Signed in as ${requestedMatch}.`;
  }
  if (after.length === 0) {
    return "Git Credential Manager closed without a GitHub account.";
  }
  const added = after.filter(
    (account) => !before.some((known) => known.toLowerCase() === account.toLowerCase()),
  );
  if (added.length === 0) {
    return "GitHub reused the account already saved. Enter the other GitHub username and switch to that account in the browser.";
  }
  if (added.length === 1) {
    return `Signed in as ${added[0]}.`;
  }
  return `Signed in as ${added.join(", ")}.`;
}

function folderOrBlank(folder: string, defaultFolder: string) {
  const strip = (value: string) => value.trim().replace(/[\\/]+$/, "").toLowerCase();
  return defaultFolder && strip(folder) === strip(defaultFolder) ? "" : folder;
}

function clampDialogZoom(value: number) {
  if (!Number.isFinite(value)) {
    return readZoom();
  }
  const stepped = Math.round(value / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, stepped));
}

function panelId(tab: SettingsTab) {
  return `settings-panel-${tab}`;
}

function openSettingsLink(event: MouseEvent, onError: (message: string) => void) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest("a");
  if (!(anchor instanceof HTMLAnchorElement)) return;
  const href = anchor.getAttribute("href")?.trim() ?? "";
  if (!/^https?:\/\//i.test(href)) return;
  event.preventDefault();
  void openAppLink(href).catch((caught: unknown) => onError(messageOf(caught)));
}
