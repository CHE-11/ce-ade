import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";


import { AgentSettingsTab, agentDraftFrom, agentSettingsFromDraft, type AgentSettingsDraft } from "./AgentSettingsTab";
import { McpSettingsTab, mcpDraftFrom, mcpSettingsFromDraft, type McpServerDraft } from "./McpSettingsTab";
import { AppearanceSettingsTab } from "./AppearanceSettingsTab";
import { AppSettingsTab } from "./AppSettingsTab";
import { EditorSettingsTab } from "./EditorSettingsTab";
import { GitSettingsTab } from "./GitSettingsTab";
import { ShortcutsSettingsTab } from "./ShortcutsSettingsTab";
import { SettingsTabSkeleton } from "./SettingsTabSkeleton";
import { ThemeId, ColorMode, readAppearance, applyAppearance, normalizeTheme, normalizeColorMode } from "@/lib/appearance";
import { cn } from "@/lib/cn";
import { withDefaultPrompts } from "@/lib/commit-prompts";
import { appExecutable, appVersion, gitCancelSignIn, appSettings, gitSettings, aiSettings, previewAppSettings, saveAppSettings, gitSignIn, gitSignOut, saveGitSettings, saveAiSettings, revealInExplorer } from "@/lib/git-client";
import { useAgents } from "@/lib/stores/agents";
import { useEditor } from "@/lib/stores/editor";
import { resetShortcuts, sameShortcuts } from "@/lib/shortcuts";
import { useSettings, DEFAULT_EDITOR_SETTINGS } from "@/lib/stores/settings";
import { messageOf, pickedFolderPath } from "@/lib/tree";
import {
  ExplorerMetrics,
  applyExplorerMetrics,
  explorerMetricsFrom,
  explorerMetricsFromSettings,
  readExplorerMetrics,
  sameExplorerMetrics,
} from "@/lib/explorer-metrics";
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
import { AiPrompts, AppSettings, EditorSettings, GitSettings } from "../../../../types/git";
import { Button } from "../Button";
import { readToolbarLabels } from "../Toolbar/toolbar-labels";

const SETTINGS_TABS = [
  { id: "app", label: "App" },
  { id: "appearance", label: "Appearance" },
  { id: "editor", label: "Editor" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "agents", label: "Agents" },
  { id: "mcp", label: "MCP" },
  { id: "git", label: "Git" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

type SettingsSnapshot = {
  folder: string;
  zoom: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  explorer: ExplorerMetrics;
  terminal: TerminalMetrics;
  statusBar: StatusBarMetrics;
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
  onClose: () => void;
  onSaved: (settings: AppSettings) => void;
  onAiSaved: () => void;
  onCheckForUpdates: () => void;
  checkingUpdates: boolean;
};

export function SettingsPanel({
  selectedPrompt,
  initialTab = "app",
  onClose,
  onSaved,
  onAiSaved,
  onCheckForUpdates,
  checkingUpdates,
}: AppSettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [baseline, setBaseline] = useState<SettingsSnapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [folder, setFolder] = useState("");
  const [zoom, setZoom] = useState(readZoom);
  const openedAppearance = useRef(readAppearance());
  const [theme, setTheme] = useState<ThemeId>(openedAppearance.current.theme);
  const [colorMode, setColorMode] = useState<ColorMode>(openedAppearance.current.colorMode);
  const [toolbarLabels, setToolbarLabels] = useState(readToolbarLabels);
  const openedExplorer = useRef(readExplorerMetrics());
  const [explorer, setExplorer] = useState<ExplorerMetrics>(openedExplorer.current);
  const openedTerminal = useRef(readTerminalMetrics());
  const [terminal, setTerminal] = useState<TerminalMetrics>(openedTerminal.current);
  const openedStatusBar = useRef(readStatusBarMetrics());
  const [statusBar, setStatusBar] = useState<StatusBarMetrics>(openedStatusBar.current);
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
  const [mcpBaseline, setMcpBaseline] = useState(() => JSON.stringify(mcpDraftFrom(useSettings.getState().agents.mcpServers)));
  const [mcpDraft, setMcpDraft] = useState<McpServerDraft[]>(() => mcpDraftFrom(useSettings.getState().agents.mcpServers));
  const [mcpError, setMcpError] = useState<string | null>(null);
  const storedKeybindings = useSettings((state) => state.keybindings);
  const [shortcutBaseline, setShortcutBaseline] = useState<Record<string, string>>(() => ({ ...useSettings.getState().keybindings }));
  const [shortcutDraft, setShortcutDraft] = useState<Record<string, string>>(() => ({ ...useSettings.getState().keybindings }));
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const storedKeybindingsRef = useRef(storedKeybindings);
  useEffect(() => {
    if (storedKeybindingsRef.current === storedKeybindings) return;
    const previous = storedKeybindingsRef.current;
    storedKeybindingsRef.current = storedKeybindings;
    setShortcutDraft((draft) => (sameShortcuts(draft, previous) ? { ...storedKeybindings } : draft));
    setShortcutBaseline((baseline) => (sameShortcuts(baseline, previous) ? { ...storedKeybindings } : baseline));
  }, [storedKeybindings]);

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
      applyAppearance(openedAppearance.current.theme, openedAppearance.current.colorMode);
      applyExplorerMetrics(openedExplorer.current);
      applyTerminalMetrics(openedTerminal.current);
      applyStatusBarMetrics(openedStatusBar.current);
    };
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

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
        const shownFolder = folderOrBlank(settings.settingsFolder, settings.defaultSettingsFolder);
        setDefaultFolder(settings.defaultSettingsFolder);
        setFolder(shownFolder);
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
          const nextExplorer = explorerMetricsFromSettings(settings);
          snapshot.zoom = nextZoom;
          snapshot.toolbarLabels = settings.toolbarLabels;
          snapshot.explorer = nextExplorer;
          snapshot.treeStyle = nextTree;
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
          applyAppearance(appearance.theme, appearance.colorMode);
          applyExplorerMetrics(nextExplorer);
          applyTerminalMetrics(nextTerminal);
          applyStatusBarMetrics(nextStatusBar);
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
        setBaseline(snapshot);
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
    setBaseline((current) => (current ? { ...current, ...patch } : current));
  };

  const showSection = (section: SettingsTab) => {
    setTab(section);
    useEditor.getState().openSettings(section);
  };

  const busy = saving || pickingFolder || signingIn || signingOut !== null;

  const requestClose = () => {
    if (saving || pickingFolder || signingOut) {
      return;
    }
    if (signingInRef.current) {
      void gitCancelSignIn();
    }
    applyAppearance(openedAppearance.current.theme, openedAppearance.current.colorMode);
    applyExplorerMetrics(openedExplorer.current);
    applyTerminalMetrics(openedTerminal.current);
    applyStatusBarMetrics(openedStatusBar.current);
    onClose();
  };

  const chooseTheme = (next: ThemeId) => {
    setTheme(next);
    applyAppearance(next, colorMode);
  };

  const chooseColorMode = (next: ColorMode) => {
    setColorMode(next);
    applyAppearance(theme, next);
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

  const applyFolderPreview = async (path: string) => {
    const token = (folderPreviewRef.current += 1);
    const preview = await previewAppSettings(path);
    if (!mountedRef.current || token !== folderPreviewRef.current) {
      return;
    }
    setFolder(folderOrBlank(preview.settingsFolder || path, preview.defaultSettingsFolder));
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
    const nextExplorer = explorerMetricsFromSettings(preview);
    setExplorer(nextExplorer);
    applyExplorerMetrics(nextExplorer);
    const nextTerminal = terminalMetricsFromSettings(preview);
    setTerminal(nextTerminal);
    applyTerminalMetrics(nextTerminal);
    const nextStatusBar = statusBarMetricsFromSettings(preview);
    setStatusBar(nextStatusBar);
    applyStatusBarMetrics(nextStatusBar);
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
      return;
    }
    setAppError(null);
    try {
      await applyFolderPreview(path);
    } catch (caught) {
      setAppError(messageOf(caught));
    }
  };

  const saveApp = async (surface: "app" | "appearance") => {
    const setError = surface === "app" ? setAppError : setAppearanceError;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveAppSettings({
        settingsFolder: folder.trim(),
        fontZoom: zoom,
        theme,
        colorMode,
        toolbarLabels,
        ...treeStyle,
        explorerRowHeight: explorer.rowHeight,
        explorerPadding: explorer.padding,
        explorerTextSize: explorer.textSize,
        terminalFontSize: terminal.fontSize,
        terminalLineHeight: terminal.lineHeight,
        statusBarTextSize: statusBar.textSize,
        statusBarGroupGap: statusBar.groupGap,
        selectedPrompt,
        prompts,
      });
      onSaved(saved);
      const nextExplorer = explorerMetricsFromSettings(saved);
      const nextTerminal = terminalMetricsFromSettings(saved);
      const nextStatusBar = statusBarMetricsFromSettings(saved);
      setExplorer(nextExplorer);
      setTerminal(nextTerminal);
      setStatusBar(nextStatusBar);
      openedExplorer.current = nextExplorer;
      openedTerminal.current = nextTerminal;
      openedStatusBar.current = nextStatusBar;
      openedAppearance.current = { theme, colorMode };
      remember({
        folder,
        zoom,
        theme,
        colorMode,
        toolbarLabels,
        explorer: nextExplorer,
        terminal: nextTerminal,
        statusBar: nextStatusBar,
        treeStyle,
        prompts: [prompts[0], prompts[1], prompts[2]],
      });
      setSaving(false);
    } catch (caught) {
      setError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveEditor = async () => {
    const clamp = (value: number, min: number, max: number, fallback: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback);
    const next: EditorSettings = {
      ...editorDraft,
      fontFamily: editorDraft.fontFamily.trim(),
      fontSize: clamp(editorDraft.fontSize, 8, 40, DEFAULT_EDITOR_SETTINGS.fontSize),
      lineHeight: clamp(editorDraft.lineHeight, 0, 80, 0),
      tabSize: clamp(editorDraft.tabSize, 1, 16, DEFAULT_EDITOR_SETTINGS.tabSize),
      autoSaveDelay: clamp(editorDraft.autoSaveDelay, 200, 60000, DEFAULT_EDITOR_SETTINGS.autoSaveDelay),
    };
    setSaving(true);
    setEditorError(null);
    try {
      await useSettings.getState().saveEditor(next);
      setEditorDraft(next);
      setEditorBaseline(JSON.stringify(next));
      const saved = useSettings.getState().settings;
      if (saved) onSaved(saved);
      setSaving(false);
    } catch (caught) {
      setEditorError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveAgents = async () => {
    const runtime = useAgents.getState().runtime;
    const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : ["codex", "claude", "gemini"];
    const result = agentSettingsFromDraft(agentDraft, builtins, useSettings.getState().agents.mcpServers ?? []);
    if ("error" in result) {
      setAgentError(result.error);
      return;
    }
    setSaving(true);
    setAgentError(null);
    try {
      await useSettings.getState().saveAgents(result.settings);
      const nextDraft = agentDraftFrom(result.settings);
      setAgentDraft(nextDraft);
      setAgentBaseline(JSON.stringify(nextDraft));
      const saved = useSettings.getState().settings;
      if (saved) onSaved(saved);
      setSaving(false);
    } catch (caught) {
      setAgentError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveMcp = async () => {
    const result = mcpSettingsFromDraft(mcpDraft);
    if ("error" in result) {
      setMcpError(result.error);
      return;
    }
    setSaving(true);
    setMcpError(null);
    try {
      const current = useSettings.getState().agents;
      await useSettings.getState().saveAgents({ ...current, mcpServers: result.servers });
      const next = mcpDraftFrom(useSettings.getState().agents.mcpServers);
      setMcpDraft(next);
      setMcpBaseline(JSON.stringify(next));
      const saved = useSettings.getState().settings;
      if (saved) onSaved(saved);
      setSaving(false);
    } catch (caught) {
      setMcpError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveShortcuts = async () => {
    setSaving(true);
    setShortcutError(null);
    try {
      await useSettings.getState().saveKeybindings(shortcutDraft);
      const saved = { ...useSettings.getState().keybindings };
      setShortcutDraft(saved);
      setShortcutBaseline(saved);
      const settings = useSettings.getState().settings;
      if (settings) onSaved(settings);
      setSaving(false);
    } catch (caught) {
      setShortcutError(messageOf(caught));
      setSaving(false);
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

  const saveGit = async () => {
    if (actionRef.current) {
      return;
    }
    if (!name.trim() || !email.trim()) {
      setGitError("Enter the name and email that should appear on commits.");
      return;
    }
    actionRef.current = true;
    setSaving(true);
    setGitError(null);
    setGitNotice(null);
    try {
      const nextName = name.trim();
      const nextEmail = email.trim();
      const nextBranch = defaultBranch.trim();
      await saveGitSettings({
        name: nextName,
        email: nextEmail,
        defaultBranch: nextBranch,
        autocrlf,
      });
      const nextPrompts: AiPrompts = [prompts[0], prompts[1], prompts[2]];
      if (aiLoadedRef.current && commitAgent.trim()) {
        await saveAiSettings({ agent: commitAgent, prompts: nextPrompts });
      }
      if (mountedRef.current) {
        setName(nextName);
        setEmail(nextEmail);
        setDefaultBranch(nextBranch);
        remember({ name: nextName, email: nextEmail, defaultBranch: nextBranch, autocrlf, commitAgent, prompts: nextPrompts });
        onAiSaved();
      }
    } catch (caught) {
      if (mountedRef.current) {
        setGitError(messageOf(caught));
      }
    } finally {
      actionRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const showSave = tab !== "git" || gitAvailable;
  const changed = tab === "editor"
    ? JSON.stringify(editorDraft) !== editorBaseline
    : tab === "agents"
      ? JSON.stringify(agentDraft) !== agentBaseline
      : tab === "mcp"
        ? JSON.stringify(mcpDraft) !== mcpBaseline
        : tab === "shortcuts"
          ? !sameShortcuts(shortcutDraft, shortcutBaseline)
          : baseline !== null && tabHasChanges(tab, baseline, {
    folder,
    zoom,
    theme,
    colorMode,
    toolbarLabels,
    explorer,
    terminal,
    statusBar,
    treeStyle,
    name,
    email,
    defaultBranch,
    autocrlf,
    commitAgent,
    prompts,
  });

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

  return (
    <div id="settings-editor" className="flex min-h-0 flex-1 flex-col bg-zinc-900">
      <div id="settings-editor-toolbar" className="shrink-0 border-b border-zinc-800">
        <div id="settings-editor-toolbar-inner" className="mx-auto flex w-full max-w-6xl items-center gap-3 px-4 py-2">
          <div id="settings-tabs" className="flex h-8 min-w-0 flex-1 overflow-hidden rounded-md border border-zinc-700" role="tablist" aria-label="Settings">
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
                    "flex h-full min-w-0 flex-1 items-center justify-center px-2 text-sm",
                    selected ? "bg-sky-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800",
                  )}
                >
                  <span id={`settings-tab-${item.id}-label`} className="truncate">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
          <div id="settings-editor-actions" className="flex shrink-0 items-center gap-2">
            <Button id="app-settings-cancel" variant="ghost" onClick={requestClose} disabled={!changed || busy}>
              <span id="app-settings-cancel-label">Cancel</span>
            </Button>
            <Button id="app-settings-save" type="submit" form={panelId(tab)} variant="primary" disabled={!changed || busy || !showSave}>
              <span id="app-settings-save-label">{saving ? "Saving…" : "Save"}</span>
            </Button>
          </div>
        </div>
      </div>
      <div id="settings-editor-body" className="min-h-0 flex-1 overflow-auto">
        <div id="settings-editor-content" className="mx-auto flex w-full max-w-6xl flex-col px-4 py-3">

      {loading && tab !== "editor" && tab !== "agents" && tab !== "mcp" && tab !== "shortcuts" ? <SettingsTabSkeleton tab={tab} /> : null}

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
          onSubmit={() => void saveEditor()}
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
          onSubmit={() => void saveAgents()}
        />
      ) : null}

      {tab === "shortcuts" ? (
        <ShortcutsSettingsTab
          busy={busy}
          value={shortcutDraft}
          error={shortcutError}
          onChange={(next) => {
            setShortcutDraft(next);
            setShortcutError(null);
          }}
          onReset={() => {
            setShortcutDraft(resetShortcuts(shortcutDraft));
            setShortcutError(null);
          }}
          onSubmit={() => void saveShortcuts()}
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
          onSubmit={() => void saveMcp()}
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
          onBrowse={() => void browse()}
          onClearFolder={() => {
            folderPreviewRef.current += 1;
            setFolder("");
            setWarning(null);
            setAppError(null);
          }}
          onSubmit={() => void saveApp("app")}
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
          explorer={explorer}
          terminal={terminal}
          statusBar={statusBar}
          error={appearanceError}
          onZoomChange={(value) => setZoom(clampDialogZoom(value))}
          onThemeChange={chooseTheme}
          onColorModeChange={chooseColorMode}
          onExplorerChange={chooseExplorer}
          onTerminalChange={chooseTerminal}
          onStatusBarChange={chooseStatusBar}
          onOpenEditorSettings={() => showSection("editor")}
          onSubmit={() => void saveApp("appearance")}
        />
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
          onSubmit={() => void saveGit()}
        />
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
    explorer: readExplorerMetrics(),
    terminal: readTerminalMetrics(),
    statusBar: readStatusBarMetrics(),
    treeStyle: readTreeStyle(),
    name: "",
    email: "",
    defaultBranch: "",
    autocrlf: "",
    commitAgent: "",
    prompts: withDefaultPrompts(undefined),
  };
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
      !sameExplorerMetrics(draft.explorer, saved.explorer) ||
      !sameTerminalMetrics(draft.terminal, saved.terminal) ||
      !sameStatusBarMetrics(draft.statusBar, saved.statusBar)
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
