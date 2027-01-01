import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { UpdateDialog } from "../Dialogs/UpdateDialog";
import { SettingsActions, type SettingsContext, type SettingsAction } from "@/lib/settings-window";
import { watchModelUpdates } from "@/lib/stores/agent-catalog";
import { usePlugins } from "@/lib/stores/plugins";
import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { AppLogo } from "../AppLogo";
import { DevModeChip } from "../DevModeChip";
import { WindowControls } from "../WindowControls";
import { AlertCircle, ArrowLeft, BookOpen, Keyboard, Settings, Check, Filter, FolderOpen, Loader2, PanelLeft, Search, X } from "lucide-react";
import { lazy, Suspense, useCallback, useContext, useDeferredValue, useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type Ref } from "react";

import { AgentSettings, agentDraftFrom, agentSettingsFromDraft, type AgentSettingsDraft } from "./AgentSettings";
import { AiChatSettings } from "./AiChatSettings";
import { DecisionModelSettings } from "./DecisionModelSettings";
import { AppSettings } from "./AppSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { BrowserSettings } from "./BrowserSettings";
import { ChatSettings } from "./ChatSettings";
import { CodeRunnerSettings, codeRunnerRowId } from "./CodeRunnerSettings";
import { EditorSettings } from "./EditorSettings";
import { GitSettings } from "./GitSettings";
import { McpSettings, mcpDraftFrom, mcpSettingsFromDraft, type McpServerDraft } from "./McpSettings";
import { NotificationsSettings } from "./NotificationsSettings";
import { SettingsCategoryIcon, SettingsOutline } from "./SettingsOutline";
import { SettingsSearchResults } from "./SettingsSearchResults";
import { SettingsSkeleton } from "./SettingsSkeleton";
import { ChangedSettingsProvider, changedSettingIds } from "./setting-changed";
import {
  SETTINGS_CATEGORIES,
  categoryById,
  normalizeSettingsTab,
  searchSettingsControls,
  type SettingsControl,
  type SettingsTabId,
} from "./settings-outline";
import { SECURITY_RULES } from "../../lib/agent-security";
import {
  ColorMode,
  DEFAULT_COLOR_MODE,
  DEFAULT_THEME,
  ThemeId,
  applyAppearance,
  normalizeColorMode,
  normalizeTheme,
  readAppearance,
} from "@/lib/appearance";
import {
  ChatMetrics,
  DEFAULT_CHAT_METRICS,
  applyChatMetrics,
  chatMetricsFrom,
  chatMetricsFromSettings,
  readChatMetrics,
  sameChatMetrics,
} from "@/lib/chat-metrics";
import { cn } from "@/lib/cn";
import { defaultCodeRunner, normalizeCodeRunner } from "@/lib/code-runner";
import { withDefaultPrompts } from "@/lib/commit-prompts";
import {
  DEFAULT_EXPLORER_METRICS,
  ExplorerMetrics,
  explorerMetricsFrom,
  explorerMetricsFromSettings,
  applyExplorerMetrics,
  readExplorerMetrics,
  sameExplorerMetrics,
} from "@/lib/explorer-metrics";
import {
  aiSettings,
  appExecutable,
  appVersion,
  gitCancelSignIn,
  gitSettings,
  gitSignIn,
  gitSignOut,
  patchAppSettings,
  previewAppSettings,
  revealInExplorer,
  saveAiSettings,
  saveAppSettings,
  saveGitSettings,
} from "@/lib/git-client";
import { normalizeLinkTarget } from "@/lib/link-target";
import {
  ProjectsMetrics,
  projectsMetricsFrom,
  projectsMetricsFromSettings,
  applyProjectsMetrics,
  readProjectsMetrics,
  sameProjectsMetrics,
} from "@/lib/projects-metrics";
import {
  DEFAULT_SEARCH_METRICS,
  SearchMetrics,
  applySearchMetrics,
  readSearchMetrics,
  sameSearchMetrics,
  searchMetricsFrom,
  searchMetricsFromSettings,
} from "@/lib/search-metrics";
import {
  DEFAULT_SKILLS_METRICS,
  SkillsMetrics,
  applySkillsMetrics,
  readSkillsMetrics,
  sameSkillsMetrics,
  skillsMetricsFrom,
  skillsMetricsFromSettings,
} from "@/lib/skills-metrics";
import {
  DEFAULT_STATUS_BAR_METRICS,
  StatusBarMetrics,
  applyStatusBarMetrics,
  readStatusBarMetrics,
  sameStatusBarMetrics,
  statusBarMetricsFrom,
  statusBarMetricsFromSettings,
} from "@/lib/status-bar-metrics";
import { useAgents } from "@/lib/stores/agents";
import { ChatAppearance } from "./ChatAppearance";
import { useEditor } from "@/lib/stores/editor";
import { withPreferences } from "@/lib/settings-sync";
import { useProjects } from "@/lib/stores/projects";
import { DEFAULT_CHAT_SETTINGS, DEFAULT_EDITOR_SETTINGS, DEFAULT_STATUS_BAR_TASKS_VIEW, DEFAULT_TAB_STYLE, useSettings } from "@/lib/stores/settings";
import {
  DEFAULT_TERMINAL_METRICS,
  TerminalMetrics,
  applyTerminalMetrics,
  readTerminalMetrics,
  sameTerminalMetrics,
  terminalMetricsFrom,
  terminalMetricsFromSettings,
} from "@/lib/terminal-metrics";
import { messageOf, pickedFolderPath } from "@/lib/tree";
import { TreeStyle, publishTreeStyle, readTreeStyle, treeStyleFrom } from "@/lib/tree-style";
import {
  DEFAULT_BASE_FONT,
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  clampBaseFont,
  publishBaseFont,
  readBaseFont,
  readZoom,
} from "@/lib/zoom";
import {
  type AiChatSettings as AiChatSettingsData,
  type AiPrompts,
  type AppSettings as AppSettingsData,
  type ChatSettings as ChatSettingsData,
  type CodeRunnerSettings as CodeRunnerData,
  type CommitVerbosity,
  type EditorSettings as EditorData,
  type GitSettings as GitData,
  type LinkTarget,
  type StatusBarTasksView,
} from "../../../../types/git";
import { publishToolbarLabels, readToolbarLabels } from "../../lib/toolbar-labels";

const OUTLINE_OPEN_KEY = "ce-ade.settings-outline-open";
const AUTOSAVE_DELAY_MS = 400;
const MIN_SAVE_SPIN_MS = 750;
const GIT_IDENTITY_ERROR = "Enter the name and email that should appear on commits.";

export type SettingsTab = SettingsTabId;

type SettingsSnapshot = {
  folder: string;
  zoom: number;
  baseFont: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  search: SearchMetrics;
  skills: SkillsMetrics;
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

const views = [
  { id: "settings", label: "Settings", icon: Settings },
  { id: "shortcuts", label: "Keyboard Shortcuts", icon: Keyboard },
  { id: "docs", label: "Docs", icon: BookOpen },
] as const;

type View = SettingsContext["request"]["kind"];

const DocsWindow = lazy(() => import("../Docs/DocsWindow").then(module => ({ default: module.DocsWindow })));
const ShortcutsPanel = lazy(() => import("../Panels/ShortcutsPanel/ShortcutsPanel").then(module => ({ default: module.ShortcutsPanel })));

export function SettingsWindow() {
  const [active, setActive] = useState<View>("settings");
  const [visited, setVisited] = useState<Partial<Record<View, boolean>>>({});
  const [target, setTarget] = useState<{ section: SettingsTab; navigation: number }>({ section: "app", navigation: 0 });
  const lastNavigation = useRef<number | null>(null);
  const settingsSave = useRef<() => Promise<boolean>>(null);
  const shortcutsSave = useRef<() => Promise<boolean>>(null);
  const select = useCallback((view: View) => {
    setActive(view);
    setVisited(current => current[view] ? current : { ...current, [view]: true });
  }, []);
  const openShortcuts = useCallback(() => {
    select("shortcuts");
    document.getElementById("settings-tab-shortcuts")?.focus();
  }, [select]);
  // A reopened Settings window must not inherit a previous window's check result.
  const [owner] = useState(() => crypto.randomUUID());
  const channelRef = useRef<BroadcastChannel | null>(null);
  const [context, setContext] = useState<SettingsContext | null>(null);
  const [initialSettings, setInitialSettings] = useState<AppSettingsData | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const send = useCallback((action: SettingsAction) => channelRef.current?.postMessage(action), []);

  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f") return;
      const search = document.getElementById(`${active}-search`);
      if (search instanceof HTMLInputElement) {
        event.preventDefault();
        search.focus();
        search.select();
      }
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, [active]);

  const shortcutsSaved = useCallback(() => send({ kind: "saved" }), [send]);

  useEffect(() => {
    const host = getCurrentWindow();
    let closing = false;
    const stop = host.onCloseRequested(async event => {
      event.preventDefault();
      if (closing) return;
      closing = true;
      try {
        const saved = await Promise.all([settingsSave.current?.(), shortcutsSave.current?.()]);
        if (saved.includes(false) && !await ask("Some changes could not be saved. Discard them and close Settings?", {
          title: "Unsaved settings", kind: "warning", okLabel: "Discard", cancelLabel: "Keep editing",
        })) return;
        await host.destroy();
      } finally {
        closing = false;
      }
    });
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
        void host.close();
      }
    };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      void stop.then(unlisten => unlisten());
    };
  }, []);

  useEffect(() => {
    document.title = "Settings — ce-ade";
    const channel = new BroadcastChannel(getCurrentWindow().label);
    channelRef.current = channel;
    const stopWatching = watchModelUpdates(send);
    const host = getCurrentWindow();
    channel.onmessage = ({ data }: MessageEvent<SettingsContext>) => {
      useEditor.setState({ project: data.project });
      setContext(data);
      // Context refreshes should never jump away from the user's current tab.
      if (lastNavigation.current === data.navigation) return;
      lastNavigation.current = data.navigation;
      if (data.request.kind === "settings") {
        setTarget({ section: data.request.section, navigation: data.navigation });
      }
      select(data.request.kind);
    };
    send({ kind: "ready" });
    void useSettings.getState().load().then(setInitialSettings, error => setFailure(messageOf(error)));
    // The themed title bar and close handler are mounted. Hidden webviews can suspend animation frames.
    void host.show().then(() => host.setFocus()).catch(error => console.warn("Could not focus Settings", error));
    return () => {
      stopWatching();
      channelRef.current = null;
      channel.close();
    };
  }, [send, select]);

  useEffect(() => {
    if (!visited.settings) return;
    void useAgents.getState().refreshRuntime();
    void usePlugins.getState().run("Loading plugins");
  }, [visited.settings]);

  return (
    <main id="settings-window" className="flex h-full min-w-0 flex-col">
      <header
        id="settings-title-bar"
        data-tauri-drag-region
        className="@container grid h-10 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-zinc-800 bg-chrome select-none"
      >
        <div id="settings-title-leading" data-tauri-drag-region className="flex h-full items-center pl-2">
          <AppLogo id="settings-title-logo" className="pointer-events-none size-5 shrink-0" />
          <DevModeChip id="settings-title-dev-mode" />
        </div>
        <div
          id="settings-window-tabs"
          role="tablist"
          aria-label="Settings and help"
          className="flex items-center gap-0.5 rounded-md border border-zinc-700 bg-zinc-900 p-0.5"
        >
          {views.map(({ id, label, icon: Icon }, index) => (
            <button
              id={`settings-tab-${id}`}
              key={id}
              type="button"
              role="tab"
              title={label}
              aria-selected={active === id}
              aria-controls={`settings-view-${id}`}
              tabIndex={active === id ? 0 : -1}
              onClick={() => select(id)}
              onKeyDown={event => {
                const next = event.key === "Home" ? 0 : event.key === "End" ? views.length - 1
                  : event.key === "ArrowLeft" ? (index + views.length - 1) % views.length
                  : event.key === "ArrowRight" ? (index + 1) % views.length : null;
                if (next === null) return;
                event.preventDefault();
                select(views[next].id);
                document.getElementById(`settings-tab-${views[next].id}`)?.focus();
              }}
              className={cn(
                "flex h-6 items-center justify-center gap-1 rounded px-2 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-sky-500",
                active === id ? "bg-sky-500/20 text-sky-300" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100",
              )}
            >
              <Icon id={`settings-tab-${id}-icon`} size={15} aria-hidden="true" />
              <span id={`settings-tab-${id}-label`} className="@max-[42rem]:sr-only">{label}</span>
            </button>
          ))}
        </div>
        <div id="settings-title-trailing" data-tauri-drag-region className="flex h-full justify-end [&_button]:max-w-[46px]">
          <WindowControls />
        </div>
      </header>
      {failure ? (
        <div id="settings-load-error" role="alert" className="p-4 text-sm">
          {failure}
          <button id="settings-retry" className="ml-3 underline" onClick={() => location.reload()}>Retry</button>
        </div>
      ) : initialSettings && context ? (
        <SettingsActions.Provider value={send}>
          {views.map(({ id }) => (
            <section
              id={`settings-view-${id}`}
              key={id}
              role="tabpanel"
              aria-labelledby={`settings-tab-${id}`}
              className={cn("min-h-0 min-w-0 flex-1 flex-col", active === id ? "flex" : "hidden")}
            >
              {visited[id] && (id === "settings" ? (
                <SettingsContent
                  ref={settingsSave}
                  initialSettings={initialSettings}
                  navigation={target.navigation}
                  initialTab={target.section}
                  selectedPrompt={context.selectedPrompt}
                  lastCheck={context.lastCheck}
                  checkingUpdates={context.checkingUpdates}
                  onOpenShortcuts={openShortcuts}
                  onSaved={settings => {
                    useSettings.getState().apply(settings);
                    send({ kind: "saved" });
                  }}
                  onAiSaved={() => send({ kind: "ai" })}
                  onCheckForUpdates={() => send({ kind: "check", owner })}
                />
              ) : id === "shortcuts" ? (
                <Suspense fallback={<div id="shortcuts-loading" role="status" className="p-4 text-sm">Loading shortcuts…</div>}>
                  <ShortcutsPanel ref={shortcutsSave} active={active === id} onSaved={shortcutsSaved} />
                </Suspense>
              ) : (
                <Suspense fallback={<div id="docs-loading" role="status" className="p-4 text-sm">Loading docs…</div>}>
                  <DocsWindow onOpenUrl={url => send({ kind: "link", url })} />
                </Suspense>
              ))}
            </section>
          ))}
        </SettingsActions.Provider>
      ) : <div id="settings-loading" role="status" className="p-4 text-sm">Loading settings…</div>}
      {context?.settingsDialog?.owner === owner && (
        <UpdateDialog
          {...context.settingsDialog}
          open
          onClose={() => send({ kind: "dismissUpdate", owner })}
          onInstall={() => send({ kind: "installUpdate", owner })}
        />
      )}
    </main>
  );
}

type SettingsContentProps = {
  initialSettings: AppSettingsData;
  ref: Ref<() => Promise<boolean>>;
  onOpenShortcuts: () => void;
  navigation: number;
  selectedPrompt: number;
  initialTab?: SettingsTab;
  onSaved: (settings: AppSettingsData) => void;
  onAiSaved: () => void;
  onCheckForUpdates: () => void;
  lastCheck: import("../../lib/use-app-update").UpdateCheck | null;
  checkingUpdates: boolean;
};

type SaveStatus = "idle" | "saving" | "saved" | "error";

type LiveSettings = {
  settledFolder: string;
  zoom: number;
  baseFont: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  search: SearchMetrics;
  skills: SkillsMetrics;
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

function SettingsContent({
  initialSettings,
  ref,
  onOpenShortcuts,
  navigation,
  selectedPrompt,
  initialTab = "app",
  onSaved,
  onAiSaved,
  onCheckForUpdates,
  lastCheck,
  checkingUpdates,
}: SettingsContentProps) {
  const send = useContext(SettingsActions);
  const [tab, setTab] = useState<SettingsTab>(() => normalizeSettingsTab(initialTab));
  const [agentHeaderActions, setAgentHeaderActions] = useState<HTMLDivElement | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string>(() => normalizeSettingsTab(initialTab));
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<SettingsTabId>>(() => new Set([normalizeSettingsTab(initialTab)]));
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [searchReturn, setSearchReturn] = useState<{ query: string; modifiedOnly: boolean } | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(readOutlineOpen);
  const [autosaveTick, setAutosaveTick] = useState(0);
  const scrollTarget = useRef<string | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");



  const [copyingConfig, setCopyingConfig] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [folder, setFolder] = useState("");
  const [settledFolder, setSettledFolder] = useState("");
  const [zoom, setZoom] = useState(readZoom);
  const [baseFont, setBaseFont] = useState(readBaseFont);
  const openedAppearance = useRef(readAppearance());
  const [theme, setTheme] = useState<ThemeId>(openedAppearance.current.theme);
  const [colorMode, setColorMode] = useState<ColorMode>(openedAppearance.current.colorMode);
  const [toolbarLabels, setToolbarLabels] = useState(readToolbarLabels);
  const openedProjects = useRef(readProjectsMetrics());
  const [projects, setProjects] = useState<ProjectsMetrics>(openedProjects.current);
  const openedExplorer = useRef(readExplorerMetrics());
  const [explorer, setExplorer] = useState<ExplorerMetrics>(openedExplorer.current);
  const openedSearch = useRef(readSearchMetrics());
  const [search, setSearch] = useState<SearchMetrics>(openedSearch.current);
  const openedSkills = useRef(readSkillsMetrics());
  const [skills, setSkills] = useState<SkillsMetrics>(openedSkills.current);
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
  const [activeSettingsFolder, setActiveSettingsFolder] = useState("");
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
  const [commitVerbosity, setCommitVerbosity] = useState<CommitVerbosity>("quick");
  const aiLoadedRef = useRef(false);
  const [prompts, setPrompts] = useState<AiPrompts>(withDefaultPrompts(undefined));
  const [promptTab, setPromptTab] = useState(0);

  const [editorBaseline, setEditorBaseline] = useState(() => JSON.stringify(useSettings.getState().editor));
  const [editorDraft, setEditorDraft] = useState<EditorData>(() => ({ ...useSettings.getState().editor }));
  const completionEnabled = useSettings(state => state.editor.completionEnabled);
  const completionModel = useSettings(state => state.editor.completionModel);
  const wrapGlobs = useSettings(state => state.editor.wrapGlobs);
  const noWrapGlobs = useSettings(state => state.editor.noWrapGlobs);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [codeRunnerBaseline, setCodeRunnerBaseline] = useState(() => JSON.stringify(normalizeCodeRunner(useSettings.getState().codeRunner)));
  const [codeRunnerDraft, setCodeRunnerDraft] = useState<CodeRunnerData>(() => normalizeCodeRunner(useSettings.getState().codeRunner));
  const [codeRunnerError, setCodeRunnerError] = useState<string | null>(null);
  const [agentBaseline, setAgentBaseline] = useState(() => JSON.stringify(agentDraftFrom(useSettings.getState().agents)));
  const [agentDraft, setAgentDraft] = useState<AgentSettingsDraft>(() => agentDraftFrom(useSettings.getState().agents));
  const [agentError, setAgentError] = useState<string | null>(null);

  const linkTarget = useSettings((state) => state.linkTarget);
  const browserZoom = useSettings(state => state.settings?.browserZoom ?? initialSettings.browserZoom);
  const devtoolsZoom = useSettings(state => state.settings?.devtoolsZoom ?? initialSettings.devtoolsZoom);
  const [savingBrowserZoom, setSavingBrowserZoom] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const chatSettings = useSettings((state) => state.chat);
  const [chatError, setChatError] = useState<string | null>(null);
  const aiChatSettings = useSettings((state) => state.aiChat);
  const [aiChatError, setAiChatError] = useState<string | null>(null);
  const keybindings = useSettings((state) => state.keybindings);
  const keybindingCount = Object.keys(keybindings).length;

  const [mcpBaseline, setMcpBaseline] = useState(() => JSON.stringify(mcpDraftFrom(useSettings.getState().agents.mcpServers)));
  const [mcpDraft, setMcpDraft] = useState<McpServerDraft[]>(() => mcpDraftFrom(useSettings.getState().agents.mcpServers));
  const [mcpError, setMcpError] = useState<string | null>(null);
  const iconOnlyTabs = useSettings((state) => state.iconOnlyTabs);
  const tabStyle = useSettings(state => state.tabStyle);
  const statusBarTasksView = useSettings((state) => state.statusBarTasksView);

  const baselineRef = useRef<SettingsSnapshot | null>(null);
  const editorBaselineRef = useRef(editorBaseline);
  const editorDraftRef = useRef(editorDraft);
  const agentBaselineRef = useRef(agentBaseline);
  const agentDraftRef = useRef(agentDraft);
  const savedAgents = useSettings(state => state.agents);
  const savedPermissionAllow = useSettings((state) => state.agents.permissionAllow);
  const agentErrorRef = useRef(agentError);
  const mcpBaselineRef = useRef(mcpBaseline);
  const mcpDraftRef = useRef(mcpDraft);
  const mcpErrorRef = useRef(mcpError);
  const appErrorRef = useRef(appError);
  const appearanceErrorRef = useRef(appearanceError);
  const editorErrorRef = useRef(editorError);
  const codeRunnerBaselineRef = useRef(codeRunnerBaseline);
  const codeRunnerDraftRef = useRef(codeRunnerDraft);
  const codeRunnerErrorRef = useRef(codeRunnerError);
  const gitErrorRef = useRef(gitError);
  const gitAvailableRef = useRef(gitAvailable);
  const timerRef = useRef<number | null>(null);
  const tailRef = useRef(Promise.resolve());
  const persistRef = useRef<() => Promise<void>>(async () => {});
  const enqueueRef = useRef<() => void>(() => {});
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const statusGenRef = useRef(0);
  const spinStartedRef = useRef<number | null>(null);
  const saveStatusRef = useRef<SaveStatus>("idle");
  const liveRef = useRef<LiveSettings>({
    settledFolder,
    zoom,
    baseFont,
    theme,
    colorMode,
    toolbarLabels,
    projects,
    explorer,
    search,
    skills,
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
  // Keep status-bar toggles in the open settings draft without replacing other pending edits.
  useEffect(() => {
    const baseline = JSON.parse(editorBaselineRef.current) as EditorData;
    if (baseline.completionEnabled === completionEnabled) return;
    editorBaselineRef.current = JSON.stringify({ ...baseline, completionEnabled });
    setEditorBaseline(editorBaselineRef.current);
    setEditorDraft(current => ({ ...current, completionEnabled }));
  }, [completionEnabled]);
  useEffect(() => {
    const baseline = JSON.parse(editorBaselineRef.current) as EditorData;
    if (baseline.completionModel === completionModel || editorDraftRef.current.completionModel === completionModel) return;
    editorBaselineRef.current = JSON.stringify({ ...baseline, completionModel });
    setEditorBaseline(editorBaselineRef.current);
    setEditorDraft(current => ({ ...current, completionModel }));
  }, [completionModel]);
  useEffect(() => {
    const baseline = JSON.parse(editorBaselineRef.current) as EditorData;
    if (baseline.wrapGlobs === wrapGlobs && baseline.noWrapGlobs === noWrapGlobs) return;
    editorBaselineRef.current = JSON.stringify({ ...baseline, wrapGlobs, noWrapGlobs });
    setEditorBaseline(editorBaselineRef.current);
    setEditorDraft(current => ({ ...current, wrapGlobs, noWrapGlobs }));
  }, [wrapGlobs, noWrapGlobs]);
  agentDraftRef.current = agentDraft;
  useEffect(() => {
    const baseline = JSON.parse(agentBaselineRef.current) as AgentSettingsDraft;
    const next = withPreferences(baseline, savedAgents);
    if (next === baseline) return;
    agentBaselineRef.current = JSON.stringify(next);
    setAgentBaseline(agentBaselineRef.current);
    setAgentDraft(current => withPreferences(current, savedAgents, baseline));
  }, [savedAgents]);
  useEffect(() => {
    const next = Array.isArray(savedPermissionAllow) ? savedPermissionAllow : [];
    setAgentDraft((current) => {
      let baseline: AgentSettingsDraft;
      try {
        baseline = JSON.parse(agentBaselineRef.current) as AgentSettingsDraft;
      } catch {
        return current;
      }
      const draftList = JSON.stringify(current.permissionAllow ?? []);
      const baselineList = JSON.stringify(baseline.permissionAllow ?? []);
      if (draftList !== baselineList || draftList === JSON.stringify(next)) return current;
      const updatedBaseline = { ...baseline, permissionAllow: next };
      agentBaselineRef.current = JSON.stringify(updatedBaseline);
      setAgentBaseline(agentBaselineRef.current);
      return { ...current, permissionAllow: next };
    });
  }, [savedPermissionAllow]);
  agentErrorRef.current = agentError;
  mcpDraftRef.current = mcpDraft;
  mcpErrorRef.current = mcpError;
  appErrorRef.current = appError;
  appearanceErrorRef.current = appearanceError;
  editorErrorRef.current = editorError;
  codeRunnerDraftRef.current = codeRunnerDraft;
  codeRunnerErrorRef.current = codeRunnerError;
  gitErrorRef.current = gitError;
  gitAvailableRef.current = gitAvailable;
  saveStatusRef.current = saveStatus;
  liveRef.current = {
    settledFolder,
    zoom,
    baseFont,
    theme,
    colorMode,
    toolbarLabels,
    projects,
    explorer,
    search,
    skills,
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

  const scheduleAutosave = useCallback(() => {
    setAutosaveTick((current) => current + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void appExecutable()
      .then((path) => {
        if (!cancelled) setExePath(path);
      })
      .catch((caught) => {
        if (!cancelled && mountedRef.current) setAppError(messageOf(caught));
      });
    void appVersion()
      .then((current) => {
        if (!cancelled) setVersion(current.trim().replace(/^v/i, ""));
      })
      .catch(() => {
        if (!cancelled) setVersion("");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (signingInRef.current) void gitCancelSignIn();
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (jumpHighlightTimerRef.current !== null) {
        window.clearTimeout(jumpHighlightTimerRef.current);
      }
      enqueueRef.current();
    };
  }, []);

  useEffect(() => {
    setTab(normalizeSettingsTab(initialTab));
    setQuery("");
    setModifiedOnly(false);
    setSearchReturn(null);
    // Existing Chat commands and restored tabs now land on AI Agent → Run.
    scrollTarget.current = initialTab === "chat" ? "agent-settings-run" : null;
    setActiveSectionId(scrollTarget.current ?? normalizeSettingsTab(initialTab));
    setExpandedIds((current) => {
      const nextTab = normalizeSettingsTab(initialTab);
      return current.has(nextTab) ? current : new Set([...current, nextTab]);
    });
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [initialTab, navigation]);

  const highlightTarget = useCallback((id: string) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.classList.remove("settings-jump-highlight");
    void node.offsetWidth;
    node.classList.add("settings-jump-highlight");
    if (jumpHighlightTimerRef.current !== null) {
      window.clearTimeout(jumpHighlightTimerRef.current);
    }
    jumpHighlightTimerRef.current = window.setTimeout(() => {
      node.classList.remove("settings-jump-highlight");
      jumpHighlightTimerRef.current = null;
    }, 1500);
  }, []);

  useEffect(() => {
    const id = scrollTarget.current;
    const body = bodyRef.current;
    if (!id || !body) return;
    if (!document.getElementById(id)) return;
    scrollTarget.current = null;
    requestAnimationFrame(() => {
      scrollWithin(body, id);
      highlightTarget(id);
    });
  }, [tab, loading, deferredQuery, modifiedOnly, initialTab, navigation, highlightTarget]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snapshot = openedSnapshot(openedAppearance.current.theme, openedAppearance.current.colorMode);
      const [gitResult, aiResult] = await Promise.allSettled([
        gitSettings(),
        aiSettings(),
      ]);
      if (cancelled) return;

      {
        const settings = initialSettings;
        useSettings.setState({
          linkTarget: normalizeLinkTarget(settings.linkTarget),
          chat: {
            ...DEFAULT_CHAT_SETTINGS,
            ...settings.chat,
            sendKey: settings.chat?.sendKey === "ctrl-enter" ? "ctrl-enter" : "enter",
            autoLists: settings.chat?.autoLists !== false,
            spellCheck: settings.chat?.spellCheck === true,
          },
        });
        const shownFolder = folderOrBlank(settings.settingsFolder, settings.defaultSettingsFolder);
        setDefaultFolder(settings.defaultSettingsFolder);
        setActiveSettingsFolder(settings.settingsFolder);
        setFolder(shownFolder);
        setSettledFolder(shownFolder);
        setWarning(settings.warning);
        setPrompts(withDefaultPrompts(settings.prompts));
        setCommitVerbosity(settings.commitVerbosity === "descriptive" ? "descriptive" : "quick");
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
          const nextBase = clampBaseFont(settings.baseFontSize);
          const nextTree = treeStyleFrom(settings);
          setZoom(nextZoom);
          setBaseFont(nextBase);
          publishBaseFont(nextBase);
          setToolbarLabels(settings.toolbarLabels);
          setTreeStyle(nextTree);
          const nextProjects = projectsMetricsFromSettings(settings);
          const nextExplorer = explorerMetricsFromSettings(settings);
          const nextSearch = searchMetricsFromSettings(settings);
          const nextSkills = skillsMetricsFromSettings(settings);
          snapshot.zoom = nextZoom;
          snapshot.baseFont = nextBase;
          snapshot.toolbarLabels = settings.toolbarLabels;
          snapshot.projects = nextProjects;
          snapshot.explorer = nextExplorer;
          snapshot.search = nextSearch;
          snapshot.skills = nextSkills;
          snapshot.treeStyle = nextTree;
          setProjects(nextProjects);
          openedProjects.current = nextProjects;
          setExplorer(nextExplorer);
          openedExplorer.current = nextExplorer;
          setSearch(nextSearch);
          openedSearch.current = nextSearch;
          setSkills(nextSkills);
          openedSkills.current = nextSkills;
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
          applySearchMetrics(nextSearch);
          applySkillsMetrics(nextSkills);
          applyTerminalMetrics(nextTerminal);
          applyStatusBarMetrics(nextStatusBar);
          applyChatMetrics(nextChat);
        }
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

  const applyAccount = (settings: GitData) => {
    setGitAvailable(settings.gitAvailable);
    setCredentialManager(settings.credentialManager);
    setHelperConfigured(settings.helperConfigured);
    setAccounts(settings.accounts);
    setAccountsError(settings.accountsError);
  };

  const applyAll = (settings: GitData) => {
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

  const toggleOutlineOpen = useCallback(() => {
    setOutlineOpen((current) => {
      const next = !current;
      storeOutlineOpen(next);
      return next;
    });
  }, []);

  const toggleOutlineExpand = useCallback((categoryId: SettingsTabId) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  }, []);

  const showSection = useCallback((section: SettingsTab) => {
    setTab(normalizeSettingsTab(section));
  }, []);

  const openTarget = useCallback(
    (section: SettingsTab, targetId: string, fromSearch = false) => {
      const nextSection = normalizeSettingsTab(section);
      if (fromSearch) {
        setSearchReturn({ query, modifiedOnly });
        setQuery("");
        setModifiedOnly(false);
      } else {
        setSearchReturn(null);
      }
      setActiveSectionId(targetId);
      setExpandedIds((current) => (current.has(nextSection) ? current : new Set([...current, nextSection])));
      const scrollId = targetId === section || targetId === nextSection ? null : targetId;
      scrollTarget.current = scrollId;
      if (nextSection !== tab) showSection(nextSection);
      const body = bodyRef.current;
      if (!body) return;
      if (!scrollId) {
        scrollTarget.current = null;
        body.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      if (!fromSearch && document.getElementById(scrollId)) {
        scrollTarget.current = null;
        scrollWithin(body, scrollId);
        highlightTarget(scrollId);
      }
    },
    [tab, query, modifiedOnly, showSection, highlightTarget],
  );

  const busy = pickingFolder || signingIn || signingOut !== null;

  const chooseTheme = useCallback(
    (next: ThemeId) => {
      setTheme(next);
      applyAppearance(next, liveRef.current.colorMode);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseColorMode = useCallback(
    (next: ColorMode) => {
      setColorMode(next);
      applyAppearance(liveRef.current.theme, next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseToolbarLabels = useCallback(
    (next: boolean) => {
      setToolbarLabels(next);
      publishToolbarLabels(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseTreeStyle = useCallback(
    (patch: Partial<TreeStyle>) => {
      setTreeStyle((current) => {
        const next = treeStyleFrom({ ...current, ...patch });
        publishTreeStyle(next);
        return next;
      });
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseProjects = useCallback(
    (patch: Partial<ProjectsMetrics>) => {
      setProjects(applyProjectsMetrics({ ...liveRef.current.projects, ...patch }));
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseExplorer = useCallback(
    (patch: Partial<ExplorerMetrics>) => {
      setExplorer(applyExplorerMetrics({ ...liveRef.current.explorer, ...patch }));
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseSearch = useCallback(
    (patch: Partial<SearchMetrics>) => {
      const next = searchMetricsFrom({ ...liveRef.current.search, ...patch });
      setSearch(next);
      applySearchMetrics(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );
  const chooseSkills = useCallback(
    (patch: Partial<SkillsMetrics>) => {
      const next = skillsMetricsFrom({ ...liveRef.current.skills, ...patch });
      setSkills(next);
      applySkillsMetrics(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseTerminal = useCallback(
    (patch: Partial<TerminalMetrics>) => {
      const next = terminalMetricsFrom({ ...liveRef.current.terminal, ...patch });
      setTerminal(next);
      applyTerminalMetrics(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseStatusBar = useCallback(
    (patch: Partial<StatusBarMetrics>) => {
      const next = statusBarMetricsFrom({ ...liveRef.current.statusBar, ...patch });
      setStatusBar(next);
      applyStatusBarMetrics(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseChat = useCallback(
    (patch: Partial<ChatMetrics>) => {
      const next = chatMetricsFrom({ ...liveRef.current.chat, ...patch });
      setChat(next);
      applyChatMetrics(next);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const applyDensityPreset = useCallback(
    (preset: "compact" | "default" | "comfortable") => {
      const config =
        preset === "compact"
          ? {
              baseFont: 11,
              zoom: 90,
              tree: { rowHeight: 19, padding: 6, textSize: 12 },
              search: { rowHeight: 19, spacing: 3, textSize: 11 },
              skills: { rowHeight: 36, headerSize: 12, descriptionSize: 10 },
              terminal: { fontSize: 12, lineHeight: 100 },
              statusBar: { textSize: 10, groupGap: 0, taskGap: 0 },
              chat: { textSize: 12, lineHeight: 150, messageGap: 8, width: 720 },
            }
          : preset === "comfortable"
            ? {
                baseFont: 13,
                zoom: 110,
                tree: { rowHeight: 26, padding: 10, textSize: 14 },
                search: { rowHeight: 26, spacing: 6, textSize: 13 },
                skills: { rowHeight: 52, headerSize: 15, descriptionSize: 13 },
                terminal: { fontSize: 14, lineHeight: 120 },
                statusBar: { textSize: 12, groupGap: 4, taskGap: 0 },
                chat: { textSize: 14, lineHeight: 170, messageGap: 16, width: 840 },
              }
            : {
                baseFont: DEFAULT_BASE_FONT,
                zoom: DEFAULT_ZOOM,
                tree: DEFAULT_EXPLORER_METRICS,
                search: DEFAULT_SEARCH_METRICS,
                skills: DEFAULT_SKILLS_METRICS,
                terminal: DEFAULT_TERMINAL_METRICS,
                statusBar: DEFAULT_STATUS_BAR_METRICS,
                chat: DEFAULT_CHAT_METRICS,
              };

      const nextBase = clampBaseFont(config.baseFont);
      const nextZoom = clampDialogZoom(config.zoom);
      const nextProjects = projectsMetricsFrom(config.tree);
      const nextExplorer = explorerMetricsFrom(config.tree);
      const nextSearch = searchMetricsFrom(config.search);
      const nextSkills = skillsMetricsFrom(config.skills);
      const nextTerminal = terminalMetricsFrom(config.terminal);
      const nextStatusBar = statusBarMetricsFrom(config.statusBar);
      const nextChat = chatMetricsFrom(config.chat);

      setBaseFont(nextBase);
      publishBaseFont(nextBase);
      setZoom(nextZoom);
      setProjects(nextProjects);
      setExplorer(nextExplorer);
      setSearch(nextSearch);
      setSkills(nextSkills);
      setTerminal(nextTerminal);
      setStatusBar(nextStatusBar);
      setChat(nextChat);

      applyProjectsMetrics(nextProjects);
      applyExplorerMetrics(nextExplorer);
      applySearchMetrics(nextSearch);
      applySkillsMetrics(nextSkills);
      applyTerminalMetrics(nextTerminal);
      applyStatusBarMetrics(nextStatusBar);
      applyChatMetrics(nextChat);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const chooseIconOnlyTabs = useCallback((enabled: boolean) => {
    setAppearanceError(null);
    void useSettings.getState().saveIconOnlyTabs(enabled).then(() => send({ kind: "saved" })).catch(error => {
      if (mountedRef.current) setAppearanceError(messageOf(error));
    });
  }, []);

  const chooseTabStyle = useCallback((patch: Partial<typeof DEFAULT_TAB_STYLE>) => {
    setAppearanceError(null);
    void useSettings.getState().saveTabStyle(patch).then(() => send({ kind: "saved" })).catch(error => {
      if (mountedRef.current) setAppearanceError(messageOf(error));
    });
  }, []);

  const chooseStatusBarTasksView = useCallback((view: StatusBarTasksView) => {
    setAppearanceError(null);
    void useSettings.getState().saveStatusBarTasksView(view).then(() => send({ kind: "saved" })).catch(error => {
      if (mountedRef.current) setAppearanceError(messageOf(error));
    });
  }, [send]);

  const resetAppearanceDefaults = useCallback(() => {
    chooseTabStyle(DEFAULT_TAB_STYLE);
    chooseIconOnlyTabs(false);
    chooseStatusBarTasksView(DEFAULT_STATUS_BAR_TASKS_VIEW);
    setTheme(DEFAULT_THEME);
    setColorMode(DEFAULT_COLOR_MODE);
    applyAppearance(DEFAULT_THEME, DEFAULT_COLOR_MODE);
    setToolbarLabels(false);
    publishToolbarLabels(false);
    const nextTreeStyle = treeStyleFrom(null);
    setTreeStyle(nextTreeStyle);
    publishTreeStyle(nextTreeStyle);
    applyDensityPreset("default");
  }, [applyDensityPreset, chooseIconOnlyTabs, chooseStatusBarTasksView, chooseTabStyle]);

  const chooseBrowserZoom = async (key: "browserZoom" | "devtoolsZoom", next: number) => {
    if (savingBrowserZoom || next === (key === "browserZoom" ? browserZoom : devtoolsZoom)) return;
    setSavingBrowserZoom(true);
    setBrowserError(null);
    setStatus("saving");
    try {
      await patchAppSettings({ [key]: next });
      onSaved(await useSettings.getState().load());
      setStatus("saved");
    } catch (error) {
      setBrowserError(messageOf(error));
      setStatus("error");
    } finally {
      setSavingBrowserZoom(false);
    }
  };

  const chooseLinkTarget = useCallback((next: LinkTarget) => {
    if (next === useSettings.getState().linkTarget) return;
    setBrowserError(null);
    setStatus("saving");
    void useSettings
      .getState()
      .saveLinkTarget(next)
      .then(() => { send({ kind: "saved" }); setStatus("saved"); })
      .catch((caught) => {
        ifMounted(() => setBrowserError(messageOf(caught)));
        setStatus("error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateAiChatSettings = useCallback((next: AiChatSettingsData) => {
    setAiChatError(null);
    setStatus("saving");
    void useSettings
      .getState()
      .saveAiChat(next)
      .then(() => { send({ kind: "saved" }); setStatus("saved"); })
      .catch((caught) => {
        ifMounted(() => setAiChatError(messageOf(caught)));
        setStatus("error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateChatSettings = useCallback((patch: Partial<ChatSettingsData>) => {
    setChatError(null);
    setStatus("saving");
    void useSettings
      .getState()
      .saveChat({ ...useSettings.getState().chat, ...patch })
      .then(() => { send({ kind: "saved" }); setStatus("saved"); })
      .catch((caught) => {
        ifMounted(() => setChatError(messageOf(caught)));
        setStatus("error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateCommitVerbosity = useCallback((next: CommitVerbosity) => {
    setCommitVerbosity(next);
    setGitError(null);
    setStatus("saving");
    void patchAppSettings({ commitVerbosity: next })
      .then(() => useSettings.getState().load())
      .then((saved) => {
        onSaved(saved);
        setStatus("saved");
      })
      .catch((caught) => {
        ifMounted(() => setGitError(messageOf(caught)));
        setStatus("error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyFolderPreview = async (path: string) => {
    const token = (folderPreviewRef.current += 1);
    const preview = await previewAppSettings(path);
    if (!mountedRef.current || token !== folderPreviewRef.current) return;
    const shown = folderOrBlank(preview.settingsFolder || path, preview.defaultSettingsFolder);
    setFolder(shown);
    setSettledFolder(shown);
    setWarning(preview.warning ?? (preview.shared
      ? "This folder already contains settings. Existing values will be kept. Only missing settings will receive defaults."
      : null));
    if (!preview.shared) return;
    const appearance = {
      theme: normalizeTheme(preview.theme),
      colorMode: normalizeColorMode(preview.colorMode),
    };
    setTheme(appearance.theme);
    setColorMode(appearance.colorMode);
    setZoom(clampDialogZoom(preview.fontZoom));
    const nextBase = clampBaseFont(preview.baseFontSize);
    setBaseFont(nextBase);
    publishBaseFont(nextBase);
    setToolbarLabels(preview.toolbarLabels);
    publishToolbarLabels(preview.toolbarLabels);
    const nextTreeStyle = treeStyleFrom(preview);
    setTreeStyle(nextTreeStyle);
    publishTreeStyle(nextTreeStyle);
    const nextProjects = projectsMetricsFromSettings(preview);
    setProjects(nextProjects);
    applyProjectsMetrics(nextProjects);
    const nextExplorer = explorerMetricsFromSettings(preview);
    setExplorer(nextExplorer);
    applyExplorerMetrics(nextExplorer);
    const nextSearch = searchMetricsFromSettings(preview);
    setSearch(nextSearch);
    applySearchMetrics(nextSearch);
    const nextSkills = skillsMetricsFromSettings(preview);
    setSkills(nextSkills);
    applySkillsMetrics(nextSkills);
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
        title: "Choose App Config folder",
        defaultPath: folder.trim() || undefined,
      });
      const path = pickedFolderPath(picked);
      if (!path) return;
      setFolder(path);
      setWarning(null);
      await applyFolderPreview(path);
      scheduleAutosave();
    } catch (caught) {
      if (mountedRef.current) setAppError(messageOf(caught));
    } finally {
      window.setTimeout(() => {
        if (mountedRef.current) setPickingFolder(false);
      }, 500);
    }
  };

  const commitFolder = async (value: string) => {
    const path = value.trim() || defaultFolder;
    if (!path) {
      if (liveRef.current.settledFolder !== "") {
        setFolder("");
        setSettledFolder("");
        setWarning(null);
        scheduleAutosave();
      }
      return;
    }
    if (path === liveRef.current.settledFolder.trim()) return;
    setAppError(null);
    try {
      await applyFolderPreview(path);
      scheduleAutosave();
    } catch (caught) {
      setAppError(messageOf(caught));
    }
  };

  const assignError = (current: string | null, next: string | null, apply: (value: string | null) => void) => {
    if (current === next) return current;
    ifMounted(() => apply(next));
    return next;
  };

  const saveApp = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettingsData }> => {
    const savedBaseline = baselineRef.current;
    const live = liveRef.current;
    if (!savedBaseline) return { ok: true };
    const draft = snapshotFrom(live);
    const folderDirty = tabHasChanges("app", savedBaseline, draft);
    const lookDirty = tabHasChanges("appearance", savedBaseline, draft);
    if (!folderDirty && !lookDirty) return { ok: true };
    const delay = folderDirty ? setTimeout(() => ifMounted(() => setCopyingConfig(true)), 500) : undefined;
    try {
      const saved = await saveAppSettings({
        settingsFolder: live.settledFolder.trim(),
        fontZoom: live.zoom,
        baseFontSize: live.baseFont,
        theme: live.theme,
        colorMode: live.colorMode,
        toolbarLabels: live.toolbarLabels,
        ...live.treeStyle,
        projectsRowHeight: live.projects.rowHeight,
        projectsBottomPadding: live.projects.bottomPadding,
        projectsPadding: live.projects.padding,
        projectsTextSize: live.projects.textSize,
        explorerRowHeight: live.explorer.rowHeight,
        explorerPadding: live.explorer.padding,
        explorerTextSize: live.explorer.textSize,
        searchRowHeight: live.search.rowHeight,
        searchSpacing: live.search.spacing,
        searchTextSize: live.search.textSize,
        skillsRowHeight: live.skills.rowHeight,
        skillsHeaderSize: live.skills.headerSize,
        skillsDescriptionSize: live.skills.descriptionSize,
        terminalFontSize: live.terminal.fontSize,
        terminalLineHeight: live.terminal.lineHeight,
        statusBarTextSize: live.statusBar.textSize,
        statusBarGroupGap: live.statusBar.groupGap,
        statusBarTaskGap: live.statusBar.taskGap,
        chatTextSize: live.chat.textSize,
        chatLineHeight: live.chat.lineHeight,
        chatMessageGap: live.chat.messageGap,
        chatWidth: live.chat.width,
        selectedPrompt: live.selectedPrompt,
        prompts: live.prompts,
      });
      if (saved.settingsFolder !== useSettings.getState().settings?.settingsFolder) {
        useSettings.getState().apply(saved);
        useProjects.getState().reconcile(saved.projects, saved.projectGroups);
        void usePlugins.getState().run("Refreshing plugins");
      }
      ifMounted(() => setActiveSettingsFolder(saved.settingsFolder));
      const nextProjects = projectsMetricsFromSettings(saved);
      const nextExplorer = explorerMetricsFromSettings(saved);
      const nextSearch = searchMetricsFromSettings(saved);
      const nextSkills = skillsMetricsFromSettings(saved);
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
      if (sameSearchMetrics(liveRef.current.search, live.search)) {
        liveRef.current = { ...liveRef.current, search: nextSearch };
        ifMounted(() => setSearch(nextSearch));
      }
      if (sameSkillsMetrics(liveRef.current.skills, live.skills)) {
        liveRef.current = { ...liveRef.current, skills: nextSkills };
        ifMounted(() => setSkills(nextSkills));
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
      openedSearch.current = nextSearch;
      openedSkills.current = nextSkills;
      openedTerminal.current = nextTerminal;
      openedStatusBar.current = nextStatusBar;
      openedChat.current = nextChat;
      openedAppearance.current = { theme: live.theme, colorMode: live.colorMode };
      remember({
        folder: live.settledFolder,
        zoom: live.zoom,
        baseFont: live.baseFont,
        theme: live.theme,
        colorMode: live.colorMode,
        toolbarLabels: live.toolbarLabels,
        projects: sameProjectsMetrics(liveRef.current.projects, nextProjects) ? nextProjects : live.projects,
        explorer: sameExplorerMetrics(liveRef.current.explorer, nextExplorer) ? nextExplorer : live.explorer,
        search: sameSearchMetrics(liveRef.current.search, nextSearch) ? nextSearch : live.search,
        skills: sameSkillsMetrics(liveRef.current.skills, nextSkills) ? nextSkills : live.skills,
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
    } finally {
      clearTimeout(delay);
      ifMounted(() => setCopyingConfig(false));
    }
  };

  const saveEditor = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettingsData }> => {
    const source = editorDraftRef.current;
    if (JSON.stringify(source) === editorBaselineRef.current) return { ok: true };
    const clamp = (value: number, min: number, max: number, fallback: number) =>
      Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    const next: EditorData = {
      ...source,
      fontFamily: source.fontFamily.trim(),
      fontSize: clamp(source.fontSize, 8, 40, DEFAULT_EDITOR_SETTINGS.fontSize),
      lineHeight: clamp(source.lineHeight, 0, 80, 0),
      tabSize: clamp(source.tabSize, 1, 16, DEFAULT_EDITOR_SETTINGS.tabSize),
      autoSaveDelay: clamp(source.autoSaveDelay, 200, 60000, DEFAULT_EDITOR_SETTINGS.autoSaveDelay),
      completionDelay: clamp(source.completionDelay, 100, 3000, DEFAULT_EDITOR_SETTINGS.completionDelay),
      completionTokens: clamp(source.completionTokens, 16, 1024, DEFAULT_EDITOR_SETTINGS.completionTokens),
      completionModel: source.completionModel.trim(),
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

  const saveCodeRunner = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettingsData }> => {
    const source = codeRunnerDraftRef.current;
    const next = normalizeCodeRunner(source);
    const nextJson = JSON.stringify(next);
    if (nextJson === codeRunnerBaselineRef.current && JSON.stringify(source) === nextJson) return { ok: true };
    try {
      await useSettings.getState().saveCodeRunner(next);
      const unchanged = codeRunnerDraftRef.current === source;
      codeRunnerBaselineRef.current = nextJson;
      if (unchanged) {
        codeRunnerDraftRef.current = next;
        ifMounted(() => setCodeRunnerDraft(next));
      }
      ifMounted(() => setCodeRunnerBaseline(nextJson));
      codeRunnerErrorRef.current = assignError(codeRunnerErrorRef.current, null, setCodeRunnerError);
      return { ok: true, saved: true, settings: useSettings.getState().settings ?? undefined };
    } catch (caught) {
      codeRunnerErrorRef.current = assignError(codeRunnerErrorRef.current, messageOf(caught), setCodeRunnerError);
      return { ok: false };
    }
  };

  const saveAgents = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettingsData; invalid?: boolean }> => {
    const source = agentDraftRef.current;
    const sourceJson = JSON.stringify(source);
    if (sourceJson === agentBaselineRef.current) return { ok: true };
    const runtime = useAgents.getState().runtime;
    const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : ["codex", "claude"];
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

  const saveMcp = async (): Promise<{ ok: boolean; saved?: boolean; settings?: AppSettingsData; invalid?: boolean }> => {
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
    if (actionRef.current) return;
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
      if (!mountedRef.current) return;
      applyAccount(next);
      setGitUsername("");
      setGitNotice(signInNotice(before, next.accounts, requested));
    } catch (caught) {
      if (!mountedRef.current) return;
      const message = messageOf(caught);
      try {
        const latest = await gitSettings();
        if (mountedRef.current) applyAccount(latest);
      } catch {
        // Keep the sign-in error when settings cannot be reloaded.
      }
      if (!mountedRef.current) return;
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
    if (actionRef.current) return;
    actionRef.current = true;
    setSigningOut(account);
    setGitError(null);
    setGitNotice(null);
    try {
      const next = await gitSignOut(account);
      if (!mountedRef.current) return;
      applyAccount(next);
      setGitNotice("Signed out.");
    } catch (caught) {
      if (mountedRef.current) setGitError(messageOf(caught));
    } finally {
      actionRef.current = false;
      if (mountedRef.current) setSigningOut(null);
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
      runner:
        JSON.stringify(normalizeCodeRunner(codeRunnerDraftRef.current)) !== codeRunnerBaselineRef.current ||
        JSON.stringify(codeRunnerDraftRef.current) !== codeRunnerBaselineRef.current,
      agents: JSON.stringify(agentDraftRef.current) !== agentBaselineRef.current,
      mcp: JSON.stringify(mcpDraftRef.current) !== mcpBaselineRef.current,
      git: savedBaseline !== null && gitAvailableRef.current && tabHasChanges("git", savedBaseline, draft),
    };
  };

  const persistDraft = async () => {
    const initial = sectionDirty();
    if (!initial.appearance && appearanceErrorRef.current) appearanceErrorRef.current = assignError(appearanceErrorRef.current, null, setAppearanceError);
    if (!initial.editor && editorErrorRef.current) editorErrorRef.current = assignError(editorErrorRef.current, null, setEditorError);
    if (!initial.runner && codeRunnerErrorRef.current) codeRunnerErrorRef.current = assignError(codeRunnerErrorRef.current, null, setCodeRunnerError);
    if (!initial.agents && agentErrorRef.current) agentErrorRef.current = assignError(agentErrorRef.current, null, setAgentError);
    if (!initial.mcp && mcpErrorRef.current) mcpErrorRef.current = assignError(mcpErrorRef.current, null, setMcpError);
    if (!initial.git && gitErrorRef.current === GIT_IDENTITY_ERROR) gitErrorRef.current = assignError(gitErrorRef.current, null, setGitError);
    if (!initial.app && !initial.appearance && !initial.editor && !initial.runner && !initial.agents && !initial.mcp && !initial.git) {
      const blocked = Boolean(
        appearanceErrorRef.current ||
          editorErrorRef.current ||
          codeRunnerErrorRef.current ||
          agentErrorRef.current ||
          mcpErrorRef.current ||
          gitErrorRef.current === GIT_IDENTITY_ERROR,
      );
      if (!blocked && saveStatusRef.current === "error") setStatus("idle");
      return;
    }
    setStatus("saving");
    let latest: AppSettingsData | null = null;
    let savedAny = false;
    let problem = false;
    let aiSaved = false;
    let appearanceFailed = false;
    for (let pass = 0; pass < 5; pass += 1) {
      const dirty = sectionDirty();
      if (!dirty.app && !dirty.appearance && !dirty.editor && !dirty.runner && !dirty.agents && !dirty.mcp && !dirty.git) break;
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
      if (dirty.runner) {
        const result = await saveCodeRunner();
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
      applySearchMetrics(openedSearch.current);
      applySkillsMetrics(openedSkills.current);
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

  const enqueuePersist = useCallback(() => {
    const job = tailRef.current.then(() => persistRef.current());
    tailRef.current = job.then(
      () => undefined,
      () => undefined,
    );
  }, []);
  enqueueRef.current = enqueuePersist;

  const flushSave = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    enqueuePersist();
  }, [enqueuePersist]);

  useImperativeHandle(ref, () => async () => {
    flushSave();
    await tailRef.current;
    return !Object.values(sectionDirty()).some(Boolean);
  });

  useEffect(() => {
    if (loading || autosaveTick === 0) return;
    const timer = window.setTimeout(() => enqueueRef.current(), AUTOSAVE_DELAY_MS);
    timerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
  }, [loading, autosaveTick]);

  const revealExe = async () => {
    if (!exePath) return;
    setAppError(null);
    try {
      await revealInExplorer(exePath);
    } catch (caught) {
      if (mountedRef.current) setAppError(messageOf(caught));
    }
  };

  const revealSettingsDir = useCallback(async (targetFolder?: string) => {
    const dir = (targetFolder ?? folder.trim()) || defaultFolder;
    if (!dir) return;
    setAppError(null);
    try {
      await revealInExplorer(dir);
    } catch (caught) {
      if (mountedRef.current) setAppError(messageOf(caught));
    }
  }, [folder, defaultFolder]);

  const openFileTab = useCallback((path: string) => {
    if (!path) return;
    send({ kind: "file", path });
  }, [send]);

  // Memoized per-domain dirty checks so renders stay fast
  const editorDirty = useMemo(() => JSON.stringify(editorDraft) !== editorBaseline, [editorDraft, editorBaseline]);
  const codeRunnerDirty = useMemo(
    () => JSON.stringify(normalizeCodeRunner(codeRunnerDraft)) !== codeRunnerBaseline,
    [codeRunnerDraft, codeRunnerBaseline],
  );
  const agentDirty = useMemo(() => JSON.stringify(agentDraft) !== agentBaseline, [agentDraft, agentBaseline]);
  const mcpDirty = useMemo(() => JSON.stringify(mcpDraft) !== mcpBaseline, [mcpDraft, mcpBaseline]);

  const dirty = useMemo(() => {
    const savedBaseline = baselineRef.current;
    const liveDraft = snapshotFrom(liveRef.current);
    const set = new Set<SettingsTabId>();
    if (savedBaseline && tabHasChanges("app", savedBaseline, liveDraft)) set.add("app");
    if (savedBaseline && tabHasChanges("appearance", savedBaseline, liveDraft)) set.add("appearance");
    if (editorDirty) set.add("editor");
    if (codeRunnerDirty) set.add("runner");
    if (agentDirty) {
      set.add("agents");
    }
    if (mcpDirty) set.add("mcp");
    if (savedBaseline && gitAvailable && tabHasChanges("git", savedBaseline, liveDraft)) set.add("git");
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    autosaveTick,
    loading,
    editorDirty,
    codeRunnerDirty,
    agentDirty,
    mcpDirty,
    gitAvailable,
  ]);

  const changedIds = useMemo(
    () =>
      changedSettingIds({
        folder,
        iconOnlyTabs,
        tabStyle,
        baseFont,
        zoom,
        theme,
        colorMode,
        projects,
        explorer,
        search,
        skills,
        terminal,
        statusBar,
        statusBarTasksView,
        chat,
        chatSettings,
        editor: editorDraft,
        toolbarLabels,
        treeStyle,
        commitVerbosity,
        agentModelIgnore: agentDraft.modelIgnore,
        agentAlerts: agentDraft.alerts,
        aiChatAlerts: aiChatSettings.alerts,
        aiChat: aiChatSettings,
      }),
    [
      folder,
      iconOnlyTabs,
      tabStyle,
      baseFont,
      zoom,
      theme,
      colorMode,
      projects,
      explorer,
      search,
      skills,
      terminal,
      statusBar,
      statusBarTasksView,
      chat,
      chatSettings,
      editorDraft,
      toolbarLabels,
      treeStyle,
      commitVerbosity,
      agentDraft.modelIgnore,
      agentDraft.alerts,
      aiChatSettings.alerts,
      aiChatSettings,
    ],
  );

  const changedCounts = useMemo(() => {
    const counts: Partial<Record<SettingsTabId, number>> = {};
    for (const category of SETTINGS_CATEGORIES) {
      let count = 0;
      for (const section of category.sections) {
        if (section.controls?.length) {
          for (const control of section.controls) {
            if (changedIds.has(control.id)) count += 1;
          }
        } else if (changedIds.has(section.id)) {
          count += 1;
        }
      }
      if (count > 0) counts[category.id] = count;
    }
    return counts;
  }, [changedIds]);

  const totalModifiedCount = useMemo(
    () => Object.values(changedCounts).reduce<number>((sum, n) => sum + (n ?? 0), 0),
    [changedCounts],
  );

  const dynamicSearchControls = useMemo<Record<string, SettingsControl[]>>(() => {
    const builtinAsk = new Set(SECURITY_RULES.flatMap((rule) => rule.tokens));
    return {
      "code-runner-languages": Object.entries(codeRunnerDraft.executorMap).map(([key, command]) => ({
        id: codeRunnerRowId("code-runner-languages", key),
        label: key,
        keywords: command,
      })),
      "code-runner-extensions": Object.entries(codeRunnerDraft.executorMapByFileExtension).map(([key, command]) => ({
        id: codeRunnerRowId("code-runner-extensions", key),
        label: key,
        keywords: command,
      })),
      "editor-settings-lsp": editorDraft.languageServers.map((server) => ({
        id: `editor-settings-lsp-${server.id}`,
        label: server.label,
        keywords: server.command.join(" "),
      })),
      "agent-settings-providers": agentDraft.customAgents.map((agent) => ({
        id: `agent-providers-custom-${agent.key}`,
        label: agent.label.trim() || agent.name.trim() || "Custom agent",
        keywords: `${agent.name} ${agent.command}`,
        group: "custom",
      })),
      "agent-settings-security": agentDraft.alwaysAsk
        .filter((token) => !builtinAsk.has(token))
        .map((token) => ({
          id: `agent-settings-security-rule-${token}`,
          label: `Always ask when ${token} is involved`,
          keywords: token,
          group: "ask",
        })),
      "mcp-settings-servers": mcpDraft.map((server) => ({
        id: `mcp-settings-server-${server.key}`,
        label: server.name.trim() || "MCP server",
        keywords: `${server.command} ${server.url}`,
      })),
    };
  }, [codeRunnerDraft, editorDraft.languageServers, agentDraft.customAgents, agentDraft.alwaysAsk, mcpDraft]);

  const isSearching = deferredQuery.trim().length > 0 || modifiedOnly;
  const searchMatches = useMemo(() => {
    if (!isSearching) return [];
    return searchSettingsControls({
      query: deferredQuery,
      modifiedOnly,
      changedIds,
      dirtyTabs: dirty,
      dynamic: dynamicSearchControls,
    });
  }, [isSearching, deferredQuery, modifiedOnly, changedIds, dirty, dynamicSearchControls]);

  const activeCategory = categoryById(tab);
  const saveStatusLabel = saveStatus === "saving" ? "Saving…" : saveStatus === "error" ? "Couldn't save" : "All changes saved";
  const settingsDirDisplay = folder.trim() || defaultFolder;

  return (
    <div
      id="settings-editor"
      data-text-find=""
      className="flex min-h-0 flex-1 flex-col bg-zinc-900"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
      }}
      onClick={(event) => openSettingsLink(event, url => send({ kind: "link", url }))}
    >
      {/* Top Toolbar */}
      <div id="settings-editor-toolbar" className="shrink-0 border-b border-zinc-800 bg-zinc-950/40 px-3 py-2">
        <div id="settings-editor-toolbar-inner" className="flex flex-wrap items-center gap-2">
          <button
            id="settings-outline-toggle"
            type="button"
            title={outlineOpen ? "Hide navigation" : "Show navigation"}
            aria-label={outlineOpen ? "Hide navigation" : "Show navigation"}
            aria-pressed={outlineOpen}
            aria-expanded={outlineOpen}
            aria-controls="settings-outline"
            onClick={toggleOutlineOpen}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-md",
              outlineOpen ? "text-zinc-200 hover:bg-zinc-800" : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200",
            )}
          >
            <PanelLeft id="settings-outline-toggle-icon" size={15} strokeWidth={1.75} />
          </button>

          <div id="settings-search-field" className="relative min-w-44 flex-1">
            <Search id="settings-search-icon" size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
            <input
              id="settings-search"
              ref={searchInputRef}
              type="text"
              value={query}
              spellCheck={false}
              placeholder="Search settings…"
              aria-label="Search settings"
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchReturn(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !query) return;
                event.preventDefault();
                setQuery("");
              }}
              className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-20 pl-8 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
            />
            <div id="settings-search-actions" className="absolute top-0 right-1.5 flex h-full items-center gap-1">
              {query ? (
                <button
                  id="settings-search-clear"
                  type="button"
                  aria-label="Clear search"
                  title="Clear search"
                  onClick={() => setQuery("")}
                  className="flex size-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X id="settings-search-clear-icon" size={13} />
                </button>
              ) : (
                <kbd className="pointer-events-none hidden rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 sm:inline">
                  Ctrl+F
                </kbd>
              )}
            </div>
          </div>

          <button
            id="settings-filter-modified"
            type="button"
            aria-pressed={modifiedOnly}
            title="Show only settings changed from defaults"
            onClick={() => {
              setModifiedOnly((current) => !current);
              setSearchReturn(null);
            }}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors",
              modifiedOnly
                ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                : "border-zinc-700 bg-zinc-950 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200",
            )}
          >
            <Filter id="settings-filter-modified-icon" size={12} />
            <span>Modified</span>
            {totalModifiedCount > 0 ? (
              <span className="rounded-full bg-zinc-800 px-1.5 py-0 text-[10px] font-medium text-zinc-300 tabular-nums">
                {totalModifiedCount}
              </span>
            ) : null}
          </button>

          {settingsDirDisplay ? (
            <button
              id="settings-toolbar-reveal-folder"
              type="button"
              title={`Reveal settings folder (${settingsDirDisplay})`}
              aria-label="Reveal settings folder"
              onClick={() => void revealSettingsDir(settingsDirDisplay)}
              className="flex size-8 shrink-0 items-center justify-center rounded-md border border-zinc-700 bg-zinc-950 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <FolderOpen size={14} />
            </button>
          ) : null}

          <button
            id="settings-save-status"
            type="button"
            title={saveStatus === "error" ? "Click to retry saving" : saveStatusLabel}
            aria-live="polite"
            onClick={() => {
              if (saveStatus === "error") flushSave();
            }}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors",
              saveStatus === "saving"
                ? "border-zinc-700 bg-zinc-900 text-zinc-300"
                : saveStatus === "error"
                  ? "cursor-pointer border-red-800/80 bg-red-950/50 text-red-300 hover:bg-red-950"
                  : saveStatus === "saved"
                    ? "border-emerald-900/60 bg-emerald-950/40 text-emerald-300"
                    : "border-zinc-800 bg-zinc-950/60 text-zinc-500",
            )}
          >
            {saveStatus === "saving" ? (
              <Loader2 id="settings-save-status-spinner" size={13} className="animate-spin text-sky-400" aria-hidden="true" />
            ) : saveStatus === "error" ? (
              <AlertCircle id="settings-save-status-error" size={13} className="text-red-400" aria-hidden="true" />
            ) : (
              <Check
                id="settings-save-status-check"
                size={13}
                className={saveStatus === "saved" ? "text-emerald-400" : "text-zinc-500"}
                aria-hidden="true"
              />
            )}
            <span className="hidden sm:inline">{saveStatus === "error" ? "Retry save" : saveStatus === "saving" ? "Saving…" : saveStatus === "saved" ? "Saved" : "Saved"}</span>
          </button>
        </div>
        <p id="settings-search-status" className="sr-only" aria-live="polite">
          {isSearching ? `${searchMatches.length} settings match` : ""}
        </p>
      </div>

      {/* Main Split */}
      <div id="settings-editor-split" className="flex min-h-0 flex-1">
        <ChangedSettingsProvider ids={changedIds}>
          <SettingsOutline
            activeTab={tab}
            activeSectionId={activeSectionId}
            expandedIds={expandedIds}
            dirty={dirty}
            changedCounts={changedCounts}
            changedIds={changedIds}
            open={outlineOpen}
            onToggleOpen={toggleOutlineOpen}
            onToggleExpand={toggleOutlineExpand}
            onOpen={(categoryId, targetId) => openTarget(categoryId, targetId, false)}
            onOpenShortcuts={onOpenShortcuts}
          />

          <div
            id="settings-editor-body"
            ref={bodyRef}
            className="settings-editor-body min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain"
          >
            {/* The tabs hard-code text-sm, which Tailwind 4 resolves through --text-sm. */}
            <div
              id="settings-editor-content"
              className="mx-auto flex w-full max-w-5xl flex-col px-6 py-8 text-sm [--text-sm:0.8125rem] sm:px-10"
            >
              {isSearching ? (
                <SettingsSearchResults
                  query={deferredQuery}
                  modifiedOnly={modifiedOnly}
                  matches={searchMatches}
                  onSelect={(categoryId, targetId) => openTarget(categoryId, targetId, true)}
                  onClearSearch={() => {
                    setQuery("");
                    setModifiedOnly(false);
                  }}
                />
              ) : (
                <section id={`settings-content-${tab}`} key={tab} className="scroll-mt-8">
                  {searchReturn ? (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery(searchReturn.query);
                        setModifiedOnly(searchReturn.modifiedOnly);
                        setSearchReturn(null);
                      }}
                      className="mb-4 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-xs text-sky-300 hover:bg-zinc-800"
                    >
                      <ArrowLeft size={12} />
                      Back to {searchReturn.query.trim() ? `search "${searchReturn.query.trim()}"` : "modified settings"}
                    </button>
                  ) : null}

                  {/* Category Header & Quick Section Jump Pills */}
                  {activeCategory ? (
                    <header className="mb-5 border-b border-zinc-800/80 pb-4">
                      <div className="flex items-center gap-2.5">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-sky-400">
                          <SettingsCategoryIcon id={activeCategory.id} size={17} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <h2 id={`settings-content-heading-${tab}`} className="text-xl font-semibold text-zinc-100">
                            {activeCategory.label}
                          </h2>
                          <p className="mt-0.5 text-xs text-zinc-400">{activeCategory.description}</p>
                        </div>
                        {tab === "agents" || tab === "agent-providers" ? (
                          <div id="agent-settings-header-actions" ref={setAgentHeaderActions} className="flex shrink-0 items-center" />
                        ) : null}
                      </div>

                      {activeCategory.sections.length > 1 ? (
                        <div className="mt-3 flex flex-wrap gap-1.5" role="navigation" aria-label={`${activeCategory.label} sections`}>
                          {activeCategory.sections.map((section) => {
                            const selected = activeSectionId === section.id;
                            return (
                              <button
                                key={section.id}
                                type="button"
                                onClick={() => openTarget(tab, section.id, false)}
                                className={cn(
                                  "rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
                                  selected
                                    ? "border-sky-500/50 bg-sky-500/15 font-medium text-sky-300"
                                    : "border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                                )}
                              >
                                {section.label}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </header>
                  ) : null}

                  {loading && (tab === "app" || tab === "appearance" || tab === "git") ? <SettingsSkeleton tab={tab} /> : null}

                  {tab === "chat-mode" && <ChatAppearance prefix="chat-appearance"
                    onOpenEditor={() => openTarget("editor", "editor-settings-text")} />}
                  {tab === "editor" ? (
                    <EditorSettings
                      busy={busy}
                      value={editorDraft}
                      error={editorError}
                      onChange={(patch) => {
                        setEditorDraft((current) => ({ ...current, ...patch }));
                        setEditorError(null);
                        scheduleAutosave();
                      }}
                      onReset={() => {
                        setEditorDraft({ ...DEFAULT_EDITOR_SETTINGS });
                        scheduleAutosave();
                      }}
                      onSubmit={flushSave}
                    />
                  ) : null}

                  {tab === "runner" ? (
                    <CodeRunnerSettings
                      busy={busy}
                      value={codeRunnerDraft}
                      error={codeRunnerError}
                      onChange={(next) => {
                        setCodeRunnerDraft(next);
                        setCodeRunnerError(null);
                        scheduleAutosave();
                      }}
                      onReset={() => {
                        setCodeRunnerDraft(defaultCodeRunner());
                        scheduleAutosave();
                      }}
                      onSubmit={flushSave}
                    />
                  ) : null}

                  {tab === "aichat" ? (
                    <AiChatSettings busy={busy} value={aiChatSettings} error={aiChatError} onChange={updateAiChatSettings} />
                  ) : null}

                  {tab === "agents" || tab === "agent-providers" ? (
                    <AgentSettings
                      headerActions={agentHeaderActions}
                      runSettings={
                        <ChatSettings
                          busy={busy}
                          value={chatSettings}
                          error={chatError}
                          onChange={updateChatSettings}
                          onOpenAppearanceChat={() => openTarget("appearance", "appearance-settings-chat")}
                        />
                      }
                      busy={busy}
                      value={agentDraft}
                      error={agentError}
                      onChange={(patch) => {
                        setAgentDraft((current) => ({ ...current, ...patch }));
                        setAgentError(null);
                        scheduleAutosave();
                      }}
                      onSubmit={flushSave}
                    />
                  ) : null}

                  {tab === "decision-models" ? <DecisionModelSettings /> : null}

                  {tab === "notifications" ? (
                    <NotificationsSettings
                      busy={busy}
                      agentDraft={agentDraft}
                      aiChatValue={aiChatSettings}
                      onAgentAlertsChange={(alerts) => {
                        setAgentDraft((current) => ({ ...current, alerts }));
                        setAgentError(null);
                        scheduleAutosave();
                      }}
                      onAiChatChange={updateAiChatSettings}
                    />
                  ) : null}

                  {tab === "mcp" ? (
                    <McpSettings
                      busy={busy}
                      value={mcpDraft}
                      error={mcpError}
                      onChange={(servers) => {
                        setMcpDraft(servers);
                        setMcpError(null);
                        scheduleAutosave();
                      }}
                      onSubmit={flushSave}
                    />
                  ) : null}

                  {!loading && tab === "app" ? (
                    <AppSettings
                      busy={busy}
                      folder={folder}
                      defaultFolder={defaultFolder}
                      savedFolder={activeSettingsFolder}
                      pendingFolder={folder !== folderOrBlank(activeSettingsFolder, defaultFolder)}
                      exePath={exePath}
                      version={version}
                      warning={copyingConfig ? "Copying and checking App Config files..." : warning}
                      error={appError}
                      keybindingCount={keybindingCount}
                      onOpenShortcuts={onOpenShortcuts}
                      onOpenSettingsFile={openFileTab}
                      onRevealFolder={(dir) => void revealSettingsDir(dir)}
                      onFolderChange={(value) => {
                        folderPreviewRef.current += 1;
                        setFolder(value);
                        setWarning(null);
                        setAppError(null);
                      }}
                      onFolderCommit={() => void commitFolder(folder)}
                      onRevealExe={() => void revealExe()}
                      onCheckForUpdates={onCheckForUpdates}
                      lastCheck={lastCheck}
                      checkingUpdates={checkingUpdates}
                      onBrowse={() => void browse()}
                      onClearFolder={() => {
                        setFolder("");
                        void commitFolder("");
                      }}
                      onSubmit={() => {
                        void commitFolder(folder);
                      }}
                    />
                  ) : null}

                  {!loading && tab === "appearance" ? (
                    <AppearanceSettings
                      busy={busy}
                      folder={folder}
                      defaultFolder={defaultFolder}
                      zoom={zoom}
                      baseFont={baseFont}
                      theme={theme}
                      colorMode={colorMode}
                      toolbarLabels={toolbarLabels}
                      iconOnlyTabs={iconOnlyTabs}
                      tabStyle={tabStyle}
                      onTabStyleChange={chooseTabStyle}
                      onIconOnlyTabsChange={chooseIconOnlyTabs}
                      treeStyle={treeStyle}
                      projects={projects}
                      explorer={explorer}
                      search={search}
                      skills={skills}
                      terminal={terminal}
                      statusBar={statusBar}
                      statusBarTasksView={statusBarTasksView}
                      chat={chat}
                      error={appearanceError}
                      onZoomChange={(value) => {
                        setZoom(clampDialogZoom(value));
                        scheduleAutosave();
                      }}
                      onBaseFontChange={(value) => {
                        const next = clampBaseFont(value);
                        setBaseFont(next);
                        publishBaseFont(next);
                        scheduleAutosave();
                      }}
                      onThemeChange={chooseTheme}
                      onColorModeChange={chooseColorMode}
                      onToolbarLabelsChange={chooseToolbarLabels}
                      onTreeStyleChange={chooseTreeStyle}
                      onProjectsChange={chooseProjects}
                      onExplorerChange={chooseExplorer}
                      onSearchChange={chooseSearch}
                      onSkillsChange={chooseSkills}
                      onTerminalChange={chooseTerminal}
                      onStatusBarChange={chooseStatusBar}
                      onStatusBarTasksViewChange={chooseStatusBarTasksView}
                      onChatChange={chooseChat}
                      onApplyDensity={applyDensityPreset}
                      onResetDefaults={resetAppearanceDefaults}
                      onOpenStylesheet={openFileTab}
                      onRevealFolder={(dir) => void revealSettingsDir(dir)}
                      onOpenEditorSettings={() => showSection("editor")}
                      onSubmit={flushSave}
                    />
                  ) : null}

                  {tab === "browser" ? (
                    <BrowserSettings busy={busy || savingBrowserZoom} value={linkTarget} error={browserError} onChange={chooseLinkTarget}
                      zoom={browserZoom} devtoolsZoom={devtoolsZoom} onZoomChange={chooseBrowserZoom} />
                  ) : null}

                  {!loading && tab === "git" ? (
                    <GitSettings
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
                      commitVerbosity={commitVerbosity}
                      prompts={prompts}
                      promptTab={promptTab}
                      onCommitAgentChange={(next) => {
                        setCommitAgent(next);
                        scheduleAutosave();
                      }}
                      onCommitVerbosityChange={updateCommitVerbosity}
                      onPromptTabChange={setPromptTab}
                      onPromptChange={(index, value) => {
                        setPrompts((current) => {
                          const next: AiPrompts = [...current];
                          next[index] = value;
                          return next;
                        });
                        scheduleAutosave();
                      }}
                      onNameChange={(next) => {
                        setName(next);
                        scheduleAutosave();
                      }}
                      onEmailChange={(next) => {
                        setEmail(next);
                        scheduleAutosave();
                      }}
                      onDefaultBranchChange={(next) => {
                        setDefaultBranch(next);
                        scheduleAutosave();
                      }}
                      onAutocrlfChange={(next) => {
                        setAutocrlf(next);
                        scheduleAutosave();
                      }}
                      onUsernameChange={setGitUsername}
                      onSignIn={() => void signIn()}
                      onCancelSignIn={cancelSignIn}
                      onSignOut={(account) => void signOut(account)}
                      onSubmit={flushSave}
                    />
                  ) : null}
                </section>
              )}

              {browserError && tab !== "browser" ? (
                <p id="settings-link-error" className="mt-3 text-sm text-red-400" role="alert">
                  {browserError}
                </p>
              ) : null}
            </div>
          </div>
        </ChangedSettingsProvider>
      </div>
    </div>
  );
}

function readOutlineOpen() {
  try {
    return localStorage.getItem(OUTLINE_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

function storeOutlineOpen(open: boolean) {
  try {
    localStorage.setItem(OUTLINE_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Ignore quota and private-mode failures; the outline still toggles for this session.
  }
}

function openedSnapshot(theme: ThemeId, colorMode: ColorMode): SettingsSnapshot {
  return {
    folder: "",
    zoom: readZoom(),
    baseFont: readBaseFont(),
    theme,
    colorMode,
    toolbarLabels: readToolbarLabels(),
    projects: readProjectsMetrics(),
    explorer: readExplorerMetrics(),
    search: readSearchMetrics(),
    skills: readSkillsMetrics(),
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
    baseFont: live.baseFont,
    theme: live.theme,
    colorMode: live.colorMode,
    toolbarLabels: live.toolbarLabels,
    projects: live.projects,
    explorer: live.explorer,
    search: live.search,
    skills: live.skills,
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
  return draft.filter(
    (server) => server.name.trim() || server.command.trim() || server.url.trim() || server.envText.trim() || server.headersText.trim(),
  );
}

function tabHasChanges(tab: SettingsTab, saved: SettingsSnapshot, draft: SettingsSnapshot) {
  if (tab === "app") {
    return draft.folder !== saved.folder;
  }
  if (tab === "appearance") {
    return (
      draft.zoom !== saved.zoom ||
      draft.baseFont !== saved.baseFont ||
      draft.theme !== saved.theme ||
      draft.colorMode !== saved.colorMode ||
      draft.toolbarLabels !== saved.toolbarLabels ||
      !sameTreeStyle(draft.treeStyle, saved.treeStyle) ||
      !sameProjectsMetrics(draft.projects, saved.projects) ||
      !sameExplorerMetrics(draft.explorer, saved.explorer) ||
      !sameSearchMetrics(draft.search, saved.search) ||
      !sameSkillsMetrics(draft.skills, saved.skills) ||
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
  const added = after.filter((account) => !before.some((known) => known.toLowerCase() === account.toLowerCase()));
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
  if (!Number.isFinite(value)) return readZoom();
  const stepped = Math.round(value / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, stepped));
}

function scrollWithin(container: HTMLElement, id: string | null) {
  if (!id) {
    container.scrollTop = 0;
    return;
  }
  const node = document.getElementById(id);
  if (!node || !container.contains(node)) {
    container.scrollTop = 0;
    return;
  }
  const top = node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 16;
  container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
}

function openSettingsLink(event: MouseEvent, open: (url: string) => void) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest("a");
  if (!(anchor instanceof HTMLAnchorElement)) return;
  const href = anchor.getAttribute("href")?.trim() ?? "";
  if (!/^https?:\/\//i.test(href)) return;
  event.preventDefault();
  open(href);
}
