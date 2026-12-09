import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  AiPrompts,
  AppSettings,
  EditorSettings,
  GitSettings,
  OpenAiModel,
  OpenInCommand,
  SecurityCatalogItem,
  SecurityCommand,
  SecuritySeverity,
  ThinkingMode,
} from "../../../../../types/git";
import {
  applyAppearance,
  normalizeColorMode,
  normalizeTheme,
  readAppearance,
  type ColorMode,
  type ThemeId,
} from "../../../lib/appearance";
import { cn } from "../../../lib/cn";
import { withDefaultPrompts } from "../../../lib/commit-prompts";
import {
  aiSettings,
  appExecutable,
  appSettings,
  appVersion,
  gitCancelSignIn,
  gitSettings,
  gitSignIn,
  gitSignOut,
  listOpenAiModels,
  patchAppSettings,
  previewAppSettings,
  securityCatalog,
  revealInExplorer,
  saveAiSettings,
  saveAppSettings,
  saveGitSettings,
} from "../../../lib/git-client";
import {
  MAX_OPEN_IN_COMMANDS,
  newOpenInCommand,
  normalizeEditor,
  normalizeMenuEditors,
  normalizeOpenInCommands,
  openInCommandsError,
  readDefaultEditor,
  readMenuEditors,
  readOpenInCommands,
  type EditorId,
} from "../../../lib/editors";
import { folderIgnoreError, messageOf, pickedFolderPath } from "../../../lib/tree";
import { readToolbarLabels } from "../../Toolbar/toolbar-labels";
import { readTreeStyle, treeStyleFrom, type TreeStyle } from "../../../lib/tree-style";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, readZoom } from "../../../lib/zoom";
import { Button } from "../../Button";
import { Dialog } from "../Dialog";
import { DEFAULT_EDITOR_SETTINGS, useSettings } from "../../../lib/stores/settings";
import { useAgents } from "../../../lib/stores/agents";
import { AgentSettingsTab, agentDraftFrom, agentSettingsFromDraft, type AgentSettingsDraft } from "./AgentSettingsTab";
import { AISettingsTab } from "./AISettingsTab";
import { AppSettingsTab } from "./AppSettingsTab";
import { EditorSettingsTab } from "./EditorSettingsTab";
import { GitSettingsTab } from "./GitSettingsTab";
import { IgnoreSettingsTab } from "./IgnoreSettingsTab";
import { SecuritySettingsTab, securityCommandsError } from "./SecuritySettingsTab";
import { SettingsTabSkeleton } from "./SettingsTabSkeleton";

const SETTINGS_TABS = [
  { id: "app", label: "App" },
  { id: "editor", label: "Editor" },
  { id: "agents", label: "Agents" },
  { id: "git", label: "Git" },
  { id: "ai", label: "AI" },
  { id: "ignore", label: "Ignore" },
  { id: "security", label: "Security" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

type SettingsSnapshot = {
  folder: string;
  zoom: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  treeStyle: TreeStyle;
  defaultEditor: EditorId;
  menuEditors: readonly EditorId[];
  openInCommands: OpenInCommand[];
  name: string;
  email: string;
  defaultBranch: string;
  autocrlf: string;
  model: string;
  thinking: ThinkingMode;
  prompts: AiPrompts;
  folderIgnore: string;
  securityDisabled: string[];
  securityMatchOnly: boolean;
  securitySeverity: SecuritySeverity;
  securityScriptDir: string;
  securityCommands: SecurityCommand[];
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

export function SettingsDialog({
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
  const [treeStyle, setTreeStyle] = useState<TreeStyle>(readTreeStyle);
  const [defaultEditor, setDefaultEditor] = useState(readDefaultEditor);
  const [menuEditors, setMenuEditors] = useState(readMenuEditors);
  const [openInCommands, setOpenInCommands] = useState<OpenInCommand[]>(readOpenInCommands);
  const [exePath, setExePath] = useState("");
  const [version, setVersion] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [defaultFolder, setDefaultFolder] = useState("");
  const [appError, setAppError] = useState<string | null>(null);
  const [folderIgnore, setFolderIgnore] = useState("");
  const [ignoreError, setIgnoreError] = useState<string | null>(null);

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

  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState(false);
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState<ThinkingMode>("low");
  const [prompts, setPrompts] = useState<AiPrompts>(withDefaultPrompts(undefined));
  const [promptTab, setPromptTab] = useState(0);
  const [models, setModels] = useState<OpenAiModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [securityMatchOnly, setSecurityMatchOnly] = useState(true);
  const [securitySeverity, setSecuritySeverity] = useState<SecuritySeverity>("low");
  const [securityDisabled, setSecurityDisabled] = useState<string[]>([]);
  const [securityCatalogItems, setSecurityCatalogItems] = useState<SecurityCatalogItem[]>([]);
  const [securityScriptDir, setSecurityScriptDir] = useState("");
  const [securityCommands, setSecurityCommands] = useState<SecurityCommand[]>([]);
  const [securityError, setSecurityError] = useState<string | null>(null);

  const [editorBaseline] = useState(() => JSON.stringify(useSettings.getState().editor));
  const [editorDraft, setEditorDraft] = useState<EditorSettings>(() => ({ ...useSettings.getState().editor }));
  const [editorError, setEditorError] = useState<string | null>(null);
  const [agentBaseline] = useState(() => JSON.stringify(agentDraftFrom(useSettings.getState().agents)));
  const [agentDraft, setAgentDraft] = useState<AgentSettingsDraft>(() => agentDraftFrom(useSettings.getState().agents));
  const [agentError, setAgentError] = useState<string | null>(null);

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
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snapshot = openedSnapshot(openedAppearance.current.theme, openedAppearance.current.colorMode);
      const [appResult, gitResult, aiResult, catalogResult] = await Promise.allSettled([
        appSettings(),
        gitSettings(),
        aiSettings(),
        securityCatalog(),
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
        setFolderIgnore(settings.folderIgnore ?? "");
        setPrompts(withDefaultPrompts(settings.prompts));
        const nextSeverity = normalizeSecuritySeverity(settings.securitySeverity);
        const nextCommands = settings.securityCommands ?? [];
        setSecurityMatchOnly(settings.securityMatchOnly);
        setSecuritySeverity(nextSeverity);
        setSecurityDisabled(settings.securityDisabled ?? []);
        setSecurityScriptDir(settings.securityScriptDir ?? "");
        setSecurityCommands(nextCommands);
        snapshot.folder = shownFolder;
        snapshot.folderIgnore = settings.folderIgnore ?? "";
        snapshot.securityDisabled = settings.securityDisabled ?? [];
        snapshot.securityMatchOnly = settings.securityMatchOnly;
        snapshot.securitySeverity = nextSeverity;
        snapshot.securityScriptDir = settings.securityScriptDir ?? "";
        snapshot.securityCommands = nextCommands;
        snapshot.prompts = withDefaultPrompts(settings.prompts);
        const nextOpenIn = normalizeOpenInCommands(settings.openInCommands);
        setOpenInCommands(nextOpenIn);
        snapshot.openInCommands = nextOpenIn;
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
          const nextEditor = normalizeEditor(settings.defaultEditor, nextOpenIn);
          const nextMenuEditors = normalizeMenuEditors(settings.menuEditors, nextOpenIn);
          setZoom(nextZoom);
          setToolbarLabels(settings.toolbarLabels);
          setTreeStyle(nextTree);
          setDefaultEditor(nextEditor);
          setMenuEditors(nextMenuEditors);
          snapshot.zoom = nextZoom;
          snapshot.toolbarLabels = settings.toolbarLabels;
          snapshot.treeStyle = nextTree;
          snapshot.defaultEditor = nextEditor;
          snapshot.menuEditors = nextMenuEditors;
          applyAppearance(appearance.theme, appearance.colorMode);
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
        const nextThinking = settings.thinking || "low";
        setConfigured(settings.configured);
        setModel(settings.model);
        setThinking(nextThinking);
        setPrompts(nextPrompts);
        snapshot.model = settings.model;
        snapshot.thinking = nextThinking;
        snapshot.prompts = nextPrompts;
        if (settings.configured) {
          setLoadingModels(true);
          try {
            const listed = await listOpenAiModels("", settings.model);
            if (!cancelled) {
              const nextModel = chosenModel(listed, settings.model);
              applyModels(listed, settings.model, setModels, setModel);
              snapshot.model = nextModel;
            }
          } catch (caught) {
            if (!cancelled) {
              setAiError(messageOf(caught));
            }
          } finally {
            if (!cancelled) {
              setLoadingModels(false);
            }
          }
        }
      } else {
        setAiError(messageOf(aiResult.reason));
      }

      if (catalogResult.status === "fulfilled") {
        setSecurityCatalogItems(catalogResult.value);
      } else {
        setSecurityError(messageOf(catalogResult.reason));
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

  const busy = saving || pickingFolder || signingIn || signingOut !== null;

  const requestClose = () => {
    if (saving || pickingFolder || signingOut) {
      return;
    }
    if (signingInRef.current) {
      void gitCancelSignIn();
    }
    applyAppearance(openedAppearance.current.theme, openedAppearance.current.colorMode);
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

  const changeTreeStyle = (patch: Partial<TreeStyle>) => {
    setTreeStyle((current) => {
      const next = { ...current, ...patch };
      if (patch.folderColorBackground) {
        next.folderFontColor = false;
      }
      if (patch.folderFontColor) {
        next.folderColorBackground = false;
      }
      return next;
    });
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
    const previewOpenIn = normalizeOpenInCommands(preview.openInCommands);
    setOpenInCommands(previewOpenIn);
    setDefaultEditor(normalizeEditor(preview.defaultEditor, previewOpenIn));
    setMenuEditors(normalizeMenuEditors(preview.menuEditors, previewOpenIn));
    setPrompts(withDefaultPrompts(preview.prompts));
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

  const saveApp = async () => {
    const invalid = openInCommandsError(openInCommands);
    if (invalid) {
      setAppError(invalid);
      return;
    }
    setSaving(true);
    setAppError(null);
    try {
      const saved = await saveAppSettings({
        settingsFolder: folder.trim(),
        fontZoom: zoom,
        theme,
        colorMode,
        toolbarLabels,
        ...treeStyle,
        defaultEditor,
        menuEditors,
        openInCommands: openInCommands.map((command) => ({
          id: command.id,
          label: command.label.trim(),
          command: command.command.trim(),
        })),
        selectedPrompt,
        prompts,
        folderIgnore,
      });
      onSaved(saved);
      onClose();
    } catch (caught) {
      setAppError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveSecurity = async () => {
    const invalid = securityCommandsError(securityCommands);
    if (invalid) {
      setSecurityError(invalid);
      return;
    }
    setSaving(true);
    setSecurityError(null);
    try {
      await patchAppSettings({
        securityDisabled,
        securityMatchOnly,
        securitySeverity,
        securityScriptDir: securityScriptDir.trim(),
        securityCommands: securityCommands.map((command) => ({
          id: command.id,
          label: command.label.trim(),
          command: command.command.trim(),
        })),
      });
      const saved = await appSettings();
      onSaved(saved);
      onClose();
    } catch (caught) {
      setSecurityError(messageOf(caught));
      setSaving(false);
    }
  };

  const browseScriptDir = async () => {
    setSecurityError(null);
    setPickingFolder(true);
    try {
      const picked = await openFolder({
        directory: true,
        multiple: false,
        title: "Choose the security scripts folder",
        defaultPath: securityScriptDir.trim() || undefined,
      });
      const path = pickedFolderPath(picked);
      if (path) {
        setSecurityScriptDir(path);
      }
    } catch (caught) {
      if (mountedRef.current) {
        setSecurityError(messageOf(caught));
      }
    } finally {
      window.setTimeout(() => {
        if (mountedRef.current) {
          setPickingFolder(false);
        }
      }, 500);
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
      const saved = useSettings.getState().settings;
      if (saved) onSaved(saved);
      onClose();
    } catch (caught) {
      setEditorError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveAgents = async () => {
    const runtime = useAgents.getState().runtime;
    const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : ["codex", "claude", "gemini"];
    const result = agentSettingsFromDraft(agentDraft, builtins);
    if ("error" in result) {
      setAgentError(result.error);
      return;
    }
    setSaving(true);
    setAgentError(null);
    try {
      await useSettings.getState().saveAgents(result.settings);
      const saved = useSettings.getState().settings;
      if (saved) onSaved(saved);
      onClose();
    } catch (caught) {
      setAgentError(messageOf(caught));
      setSaving(false);
    }
  };

  const saveIgnore = async () => {
    const invalid = folderIgnoreError(folderIgnore);
    if (invalid) {
      setIgnoreError(invalid);
      return;
    }
    setSaving(true);
    setIgnoreError(null);
    try {
      await patchAppSettings({ folderIgnore });
      const saved = await appSettings();
      onSaved(saved);
      onClose();
    } catch (caught) {
      setIgnoreError(messageOf(caught));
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
      await saveGitSettings({
        name: name.trim(),
        email: email.trim(),
        defaultBranch: defaultBranch.trim(),
        autocrlf,
      });
      if (mountedRef.current) {
        onClose();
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

  const fetchModels = async () => {
    if (!key.trim() && !configured) {
      setAiError("Enter an API key first.");
      return;
    }
    setLoadingModels(true);
    setAiError(null);
    try {
      const listed = await listOpenAiModels(key.trim(), model);
      applyModels(listed, model, setModels, setModel);
    } catch (caught) {
      setAiError(messageOf(caught));
    } finally {
      setLoadingModels(false);
    }
  };

  const saveAi = async () => {
    if (!model.trim()) {
      setAiError("Fetch models and choose one.");
      return;
    }
    setSaving(true);
    setAiError(null);
    try {
      await saveAiSettings({ key: key.trim(), model, thinking, prompts, clearKey: false });
      setConfigured(true);
      setKey("");
      onAiSaved();
      onClose();
    } catch (caught) {
      setAiError(messageOf(caught));
    } finally {
      setSaving(false);
    }
  };

  const clearKey = async () => {
    setSaving(true);
    setAiError(null);
    try {
      await saveAiSettings({ key: "", model, thinking, prompts, clearKey: true });
      setConfigured(false);
      setModels([]);
      setKey("");
      onAiSaved();
    } catch (caught) {
      setAiError(messageOf(caught));
    } finally {
      setSaving(false);
    }
  };

  const showSave = tab !== "git" || gitAvailable;
  const changed = tab === "editor"
    ? JSON.stringify(editorDraft) !== editorBaseline
    : tab === "agents"
      ? JSON.stringify(agentDraft) !== agentBaseline
      : baseline !== null && tabHasChanges(tab, baseline, {
    folder,
    zoom,
    theme,
    colorMode,
    toolbarLabels,
    treeStyle,
    defaultEditor,
    menuEditors,
    openInCommands,
    name,
    email,
    defaultBranch,
    autocrlf,
    apiKey: key,
    model,
    thinking,
    prompts,
    folderIgnore,
    securityDisabled,
    securityMatchOnly,
    securitySeverity,
    securityScriptDir,
    securityCommands,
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

  const showMenuEditor = (editor: EditorId, shown: boolean) => {
    setMenuEditors((current) => {
      const next = shown ? [...current, editor] : current.filter((item) => item !== editor);
      return normalizeMenuEditors(next, openInCommands);
    });
  };

  const addOpenInCommand = () => {
    if (openInCommands.length >= MAX_OPEN_IN_COMMANDS) {
      return;
    }
    const added = newOpenInCommand();
    const next = [...openInCommands, added];
    setOpenInCommands(next);
    setMenuEditors((current) => normalizeMenuEditors([...current, added.id], next));
    setAppError(null);
  };

  const changeOpenInCommand = (id: string, patch: Partial<Pick<OpenInCommand, "label" | "command">>) => {
    setOpenInCommands((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    setAppError(null);
  };

  const removeOpenInCommand = (id: string) => {
    const next = openInCommands.filter((item) => item.id !== id);
    setOpenInCommands(next);
    setMenuEditors((current) => normalizeMenuEditors(current, next));
    setDefaultEditor((current) => normalizeEditor(current, next));
    setAppError(null);
  };

  return (
    <Dialog
      id="app-settings-dialog"
      title="Settings"
      open
      onClose={requestClose}
      panelClassName="max-w-3xl"
      headerActions={
        changed ? (
          <>
            <Button id="app-settings-cancel" variant="ghost" onClick={requestClose} disabled={saving || pickingFolder || signingOut !== null}>
              <span id="app-settings-cancel-label">Cancel</span>
            </Button>
            {showSave ? (
              <Button id="app-settings-save" type="submit" form={panelId(tab)} variant="primary" disabled={busy || (tab === "ai" && loadingModels)}>
                <span id="app-settings-save-label">{saving ? "Saving…" : "Save"}</span>
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      <div id="settings-tabs" className="flex overflow-hidden rounded-md border border-zinc-700" role="tablist" aria-label="Settings">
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
              onClick={() => setTab(item.id)}
              className={cn("h-8 flex-1 text-sm", selected ? "bg-sky-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800")}
            >
              <span id={`settings-tab-${item.id}-label`}>{item.label}</span>
            </button>
          );
        })}
      </div>

      {loading && tab !== "editor" && tab !== "agents" ? <SettingsTabSkeleton tab={tab} /> : null}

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

      {!loading && tab === "app" ? (
        <AppSettingsTab
          busy={busy}
          folder={folder}
          defaultFolder={defaultFolder}
          zoom={zoom}
          theme={theme}
          colorMode={colorMode}
          toolbarLabels={toolbarLabels}
          treeStyle={treeStyle}
          onTreeStyleChange={changeTreeStyle}
          defaultEditor={defaultEditor}
          menuEditors={menuEditors}
          openInCommands={openInCommands}
          onAddOpenInCommand={addOpenInCommand}
          onOpenInCommandChange={changeOpenInCommand}
          onRemoveOpenInCommand={removeOpenInCommand}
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
          onZoomChange={(value) => setZoom(clampDialogZoom(value))}
          onThemeChange={chooseTheme}
          onColorModeChange={chooseColorMode}
          onToolbarLabelsChange={setToolbarLabels}
          onDefaultEditorChange={setDefaultEditor}
          onMenuEditorChange={showMenuEditor}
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
          onSubmit={() => void saveApp()}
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

      {!loading && tab === "ai" ? (
        <AISettingsTab
          busy={busy}
          loadingModels={loadingModels}
          configured={configured}
          apiKey={key}
          model={model}
          thinking={thinking}
          prompts={prompts}
          promptTab={promptTab}
          models={models}
          error={aiError}
          onApiKeyChange={setKey}
          onModelChange={setModel}
          onThinkingChange={setThinking}
          onPromptTabChange={setPromptTab}
          onPromptChange={(index, value) => {
            setPrompts((current) => {
              const next: AiPrompts = [...current];
              next[index] = value;
              return next;
            });
          }}
          onFetchModels={() => void fetchModels()}
          onSubmit={() => void saveAi()}
        />
      ) : null}

      {!loading && tab === "security" ? (
        <SecuritySettingsTab
          busy={busy}
          matchOnly={securityMatchOnly}
          severity={securitySeverity}
          disabled={securityDisabled}
          catalog={securityCatalogItems}
          scriptDir={securityScriptDir}
          commands={securityCommands}
          error={securityError}
          onMatchOnlyChange={setSecurityMatchOnly}
          onSeverityChange={setSecuritySeverity}
          onScannerChange={(id, enabled) => {
            setSecurityDisabled((current) => {
              const next = enabled ? current.filter((item) => item !== id) : [...current, id];
              return securityCatalogItems.map((item) => item.id).filter((item) => next.includes(item));
            });
          }}
          onScriptDirChange={(value) => {
            setSecurityScriptDir(value);
            setSecurityError(null);
          }}
          onBrowseScriptDir={() => void browseScriptDir()}
          onClearScriptDir={() => {
            setSecurityScriptDir("");
            setSecurityError(null);
          }}
          onCommandChange={(id, patch) => {
            setSecurityCommands((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
            setSecurityError(null);
          }}
          onAddCommand={() => {
            setSecurityCommands((current) => {
              if (current.length >= 20) {
                return current;
              }
              return [...current, { id: `custom-${crypto.randomUUID()}`, label: "", command: "" }];
            });
            setSecurityError(null);
          }}
          onRemoveCommand={(id) => {
            setSecurityCommands((current) => current.filter((item) => item.id !== id));
            setSecurityError(null);
          }}
          onSubmit={() => void saveSecurity()}
        />
      ) : null}

      {!loading && tab === "ignore" ? (
        <IgnoreSettingsTab
          busy={busy}
          pattern={folderIgnore}
          error={ignoreError}
          onPatternChange={(value) => {
            setFolderIgnore(value);
            setIgnoreError(null);
          }}
          onSubmit={() => void saveIgnore()}
        />
      ) : null}


      {!loading && tab === "ai" && configured ? (
        <div id="app-settings-actions" className="mt-4 flex">
          <Button id="ai-clear-key" variant="ghost" onClick={() => void clearKey()} disabled={saving}>
            <Trash2 id="ai-clear-key-icon" className="mr-1 size-4 text-red-400" />
            <span id="ai-clear-key-label">Clear saved key</span>
          </Button>
        </div>
      ) : null}
    </Dialog>
  );
}

function openedSnapshot(theme: ThemeId, colorMode: ColorMode): SettingsSnapshot {
  return {
    folder: "",
    zoom: readZoom(),
    theme,
    colorMode,
    toolbarLabels: readToolbarLabels(),
    treeStyle: readTreeStyle(),
    defaultEditor: readDefaultEditor(),
    menuEditors: readMenuEditors(),
    openInCommands: readOpenInCommands(),
    name: "",
    email: "",
    defaultBranch: "",
    autocrlf: "",
    model: "",
    thinking: "low",
    prompts: withDefaultPrompts(undefined),
    folderIgnore: "",
    securityDisabled: [],
    securityMatchOnly: true,
    securitySeverity: "low",
    securityScriptDir: "",
    securityCommands: [],
  };
}

function tabHasChanges(
  tab: SettingsTab,
  saved: SettingsSnapshot,
  draft: SettingsSnapshot & { apiKey: string },
) {
  if (tab === "app") {
    return (
      draft.folder !== saved.folder ||
      draft.zoom !== saved.zoom ||
      draft.theme !== saved.theme ||
      draft.colorMode !== saved.colorMode ||
      draft.toolbarLabels !== saved.toolbarLabels ||
      !treeStylesMatch(draft.treeStyle, saved.treeStyle) ||
      draft.defaultEditor !== saved.defaultEditor ||
      !listsMatch(draft.menuEditors, saved.menuEditors) ||
      !commandsMatch(draft.openInCommands, saved.openInCommands)
    );
  }
  if (tab === "git") {
    return (
      draft.name !== saved.name ||
      draft.email !== saved.email ||
      draft.defaultBranch !== saved.defaultBranch ||
      draft.autocrlf !== saved.autocrlf
    );
  }
  if (tab === "ai") {
    return draft.apiKey.trim() !== "" || draft.model !== saved.model || draft.thinking !== saved.thinking || !promptsMatch(draft.prompts, saved.prompts);
  }
  if (tab === "security") {
    return (
      draft.securityMatchOnly !== saved.securityMatchOnly ||
      draft.securitySeverity !== saved.securitySeverity ||
      draft.securityScriptDir !== saved.securityScriptDir ||
      !listsMatch(draft.securityDisabled, saved.securityDisabled) ||
      !commandsMatch(draft.securityCommands, saved.securityCommands)
    );
  }
  return draft.folderIgnore !== saved.folderIgnore;
}

function commandsMatch(left: readonly SecurityCommand[], right: readonly SecurityCommand[]) {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return item.id === other.id && item.label === other.label && item.command === other.command;
    })
  );
}

function normalizeSecuritySeverity(value: string): SecuritySeverity {
  if (value === "medium" || value === "high" || value === "critical") {
    return value;
  }
  return "low";
}

function treeStylesMatch(left: TreeStyle, right: TreeStyle) {
  return (
    left.folderColorBackground === right.folderColorBackground &&
    left.folderColorBackgroundUnique === right.folderColorBackgroundUnique &&
    left.folderFontColor === right.folderFontColor &&
    left.folderFontColorUnique === right.folderFontColorUnique &&
    left.folderIndicator === right.folderIndicator
  );
}

function listsMatch(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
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

function chosenModel(listed: OpenAiModel[], current: string) {
  if ((!current || !listed.some((item) => item.id === current)) && listed[0]) {
    return listed[0].id;
  }
  return current;
}

function applyModels(
  listed: OpenAiModel[],
  current: string,
  setModels: (models: OpenAiModel[]) => void,
  setModel: (model: string) => void,
) {
  setModels(listed);
  const next = chosenModel(listed, current);
  if (next !== current) {
    setModel(next);
  }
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
