import { create } from "zustand";
import sqlServers from "../../../../types/sql-servers.json";
import type { AgentSettings, AiChatSettings, AppSettings, ChatSettings, CodeRunnerSettings, EditorSettings, LanguageServerConfig, LinkTarget, StatusBarAiUsageSettings, StatusBarTasksView } from "../../../../types/git";
import { DEFAULT_AGENT_ALERTS, normalizeAgentAlerts } from "../agent-alerts";
import { DEFAULT_ALWAYS_ASK, normalizeAlwaysAsk, normalizePermissionMode } from "../agent-security";
import { setModeCatalogReader } from "../agent-modes";
import { defaultCodeRunner, normalizeCodeRunner } from "../code-runner";
import { appSettings, patchAppSettings } from "../git-client";
import { normalizeLinkTarget } from "../link-target";
import { cleanKeybindings } from "../shortcuts";

/** Matches `default_language_servers` in app_settings.rs. */
export const DEFAULT_LANGUAGE_SERVERS: LanguageServerConfig[] = [
  { id: "typescript", label: "TypeScript / JavaScript", languages: ["typescript", "javascript"], command: ["typescript-language-server", "--stdio"], enabled: true },
  { id: "python", label: "Python (Pyright)", languages: ["python"], command: ["pyright-langserver", "--stdio"], enabled: true },
  { id: "rust", label: "Rust (rust-analyzer)", languages: ["rust"], command: ["rust-analyzer"], enabled: true },
  { id: "go", label: "Go (gopls)", languages: ["go"], command: ["gopls"], enabled: true },
  { id: "clangd", label: "C / C++ (clangd)", languages: ["c", "cpp"], command: ["clangd"], enabled: true },
  ...sqlServers,
];

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  fontFamily: "",
  fontSize: 11,
  lineHeight: 0,
  ligatures: false,
  tabSize: 2,
  insertSpaces: true,
  wordWrap: true,
  wrapGlobs: "",
  noWrapGlobs: "",
  completionEnabled: true,
  completionAlwaysIgnore: "",
  completionModel: "",
  completionDelay: 350,
  completionMultiline: true,
  completionTokens: 256,
  foldLevels: [],
  foldSubLevels: false,
  minimap: false,
  lineNumbers: "on",
  renderWhitespace: "selection",
  stickyScroll: true,
  bracketPairs: true,
  autoCloseTag: true,
  autoRenameTag: true,
  autoRenameTagLanguages: "*",
  cursorStyle: "line",
  smoothScrolling: true,
  autoSave: "off",
  autoSaveDelay: 1000,
  formatOnSave: false,
  languageServersEnabled: true,
  languageServers: DEFAULT_LANGUAGE_SERVERS,
};

export const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  sendKey: "enter",
  autoLists: true,
  spellCheck: false,
};

export const DEFAULT_AI_CHAT_SETTINGS: AiChatSettings = {
  presets: [],
  provider: "vercel",
  models: {},
  modelIgnore: "",
  hiddenModels: {},
  fast: false,
  thinking: "",
  cloudflareAccountId: "",
  requestyRegion: "global",
  litellmBaseUrl: "http://127.0.0.1:4000/v1",
  alerts: {
    whenBackground: true,
    done: { sound: "chime", notify: true },
    failure: { sound: "alert", notify: true },
    cancelled: { sound: "none", notify: false },
  },
};

const AI_CHAT_PROVIDERS = new Set(["vercel", "openrouter", "cloudflare", "requesty", "litellm"]);
const AI_CHAT_THINKING = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const AI_CHAT_SOUNDS = new Set(["none", "chime", "bell", "pop", "ding", "soft", "knock", "alert"]);

function normalizeHiddenModels(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const next: Record<string, string[]> = {};
  for (const [provider, ids] of Object.entries(value as Record<string, unknown>)) {
    if (!AI_CHAT_PROVIDERS.has(provider) || !Array.isArray(ids)) continue;
    const kept: string[] = [];
    for (const id of ids) {
      if (typeof id !== "string") continue;
      const trimmed = id.trim();
      if (!trimmed || kept.includes(trimmed)) continue;
      kept.push(trimmed);
      if (kept.length >= 400) break;
    }
    if (kept.length > 0) next[provider] = kept;
  }
  return next;
}

export function normalizeAiChatSettings(value: Partial<AiChatSettings> | null | undefined): AiChatSettings {
  const provider = "vercel" as const;
  const sound = (rule: { sound?: string; notify?: boolean } | undefined, fallback: AiChatSettings["alerts"]["done"]) => ({
    sound: rule?.sound && AI_CHAT_SOUNDS.has(rule.sound) ? (rule.sound as AiChatSettings["alerts"]["done"]["sound"]) : fallback.sound,
    notify: typeof rule?.notify === "boolean" ? rule.notify : fallback.notify,
  });
  return {
    provider,
    presets: Array.isArray(value?.presets) ? value.presets.filter(preset =>
      typeof preset?.name === "string" && preset.name.trim() && typeof preset.provider === "string" &&
      typeof preset.model === "string" && preset.model.trim() && typeof preset.thinking === "string") : [],
    models: value?.models && typeof value.models === "object" ? { ...value.models } : {},
    modelIgnore: typeof value?.modelIgnore === "string" ? value.modelIgnore : "",
    hiddenModels: normalizeHiddenModels(value?.hiddenModels),
    fast: value?.fast === true,
    thinking: value?.thinking && AI_CHAT_THINKING.has(value.thinking) ? value.thinking : "",
    cloudflareAccountId: value?.cloudflareAccountId?.trim() ?? "",
    requestyRegion: value?.requestyRegion === "eu" ? "eu" : "global",
    litellmBaseUrl: value?.litellmBaseUrl?.trim() || DEFAULT_AI_CHAT_SETTINGS.litellmBaseUrl,
    alerts: {
      whenBackground: value?.alerts?.whenBackground !== false,
      done: sound(value?.alerts?.done, DEFAULT_AI_CHAT_SETTINGS.alerts.done),
      failure: sound(value?.alerts?.failure, DEFAULT_AI_CHAT_SETTINGS.alerts.failure),
      cancelled: sound(value?.alerts?.cancelled, DEFAULT_AI_CHAT_SETTINGS.alerts.cancelled),
    },
  };
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  defaultAgent: "codex",
  permissionMode: "read-project-strict",
  policyJson: "",
  alwaysAsk: [...DEFAULT_ALWAYS_ASK],
  timeoutSecs: 0,
  codexIdleSecs: 30,
  cacheChatPages: false,
  suggestWorktreeNames: false,
  keepRunning: true,
  worktreeNameModel: "",
  parallelChats: "share",
  approvalAskModel: "",
  approvalAskThinking: "",
  models: {},
  thinking: {},
  modelIgnore: "",
  hiddenModels: {},
  modelFast: {},
  modelThinking: {},
  presets: [],
  enabledAgents: null,
  agentOrder: [],
  autoContinue: false,
  customAgents: [],
  mcpServers: [],
  alerts: DEFAULT_AGENT_ALERTS,
  computerUse: true,
  codeMode: "off",
  chatRuntime: "daemon",
  permissionAllow: [],
  workModes: [],
};

type SettingsStore = {
  settings: AppSettings | null;
  keepAwakeError: string | null;
  saveKeepAwake: (patch: Partial<AppSettings["keepAwake"]>) => Promise<void>;
  editor: EditorSettings;
  codeRunner: CodeRunnerSettings;
  agents: AgentSettings;
  keybindings: Record<string, string>;
  singleProjectOpen: boolean;
  iconOnlyTabs: boolean;
  showIconNamesOnHover: boolean;
  toggleStatusBarItem: (id: string) => Promise<void>;
  saveStatusBarItemOrder: (order: string[]) => Promise<void>;
  statusBarTasksView: StatusBarTasksView;
  saveStatusBarTasksView: (view: StatusBarTasksView) => Promise<void>;
  statusBarAiUsage: StatusBarAiUsageSettings;
  saveStatusBarAiUsage: (patch: Partial<StatusBarAiUsageSettings>) => Promise<void>;
  tabStyle: AppSettings["tabStyle"];
  saveTabStyle: (patch: Partial<AppSettings["tabStyle"]>) => Promise<void>;
  linkTarget: LinkTarget;
  chat: ChatSettings;
  aiChat: AiChatSettings;
  load: () => Promise<AppSettings>;
  apply: (settings: AppSettings) => void;
  saveEditor: (editor: EditorSettings) => Promise<void>;
  saveCodeRunner: (codeRunner: CodeRunnerSettings) => Promise<void>;
  saveAgents: (agents: AgentSettings) => Promise<void>;
  saveKeybindings: (keybindings: Record<string, string>) => Promise<void>;
  saveSingleProjectOpen: (singleProjectOpen: boolean) => Promise<void>;
  saveIconOnlyTabs: (iconOnlyTabs: boolean) => Promise<void>;
  saveShowIconNamesOnHover: (showIconNamesOnHover: boolean) => Promise<void>;
  saveLinkTarget: (linkTarget: LinkTarget) => Promise<void>;
  saveChat: (chat: ChatSettings) => Promise<void>;
  saveAiChat: (aiChat: AiChatSettings) => Promise<void>;
};

// Serialize rapid picker changes and let a send wait for the last persisted choice.
let permissionSave: Promise<void> | undefined;

export function saveAgentPermission(permissionMode: AgentSettings["permissionMode"]) {
  const save = async () => {
    const { agents, saveAgents } = useSettings.getState();
    await saveAgents({ ...agents, permissionMode });
  };
  const pending = (permissionSave ?? Promise.resolve()).then(save, save);
  permissionSave = pending;
  return pending.finally(() => {
    if (permissionSave === pending) permissionSave = undefined;
  });
}

let agentDefaultsSave: Promise<void> | undefined;

/** Apply a defaults patch against the latest saved agents, then persist immediately. */
export function saveAgentDefaults(update: (agents: AgentSettings) => AgentSettings) {
  const save = async () => {
    const { agents, saveAgents } = useSettings.getState();
    await saveAgents(update(agents));
  };
  const pending = (agentDefaultsSave ?? Promise.resolve()).then(save, save);
  agentDefaultsSave = pending;
  return pending.finally(() => {
    if (agentDefaultsSave === pending) agentDefaultsSave = undefined;
  });
}

export async function currentAgentPermissions() {
  while (permissionSave) await permissionSave;
  return useSettings.getState().agents;
}

export const DEFAULT_TAB_STYLE = { width: 0, showTitle: true, textSize: 12, padding: 12, verticalPadding: 0 };
export const DEFAULT_STATUS_BAR_TASKS_VIEW: StatusBarTasksView = "all";
export const DEFAULT_STATUS_BAR_AI_USAGE: StatusBarAiUsageSettings = { display: "popover", metric: "used" };

function normalizeStatusBarTasksView(value: unknown): StatusBarTasksView {
  return value === "popover" ? "popover" : "all";
}

function normalizeStatusBarAiUsage(value: Partial<StatusBarAiUsageSettings> | null | undefined): StatusBarAiUsageSettings {
  return {
    display: value?.display === "all" ? "all" : "popover",
    metric: value?.metric === "remaining" ? "remaining" : "used",
  };
}

let savingTabs = false;
type StatusBarList = "hiddenStatusBarItems" | "statusBarItemOrder";
const savingStatusBar = new Set<StatusBarList>();
let savingStatusBarTasksView = false;
let savingStatusBarAiUsage = false;
let savingAiChat: Promise<void> | undefined;

// Coalesce rapid changes independently so a failed reorder never rolls back a toggle.
async function saveStatusBarList(key: StatusBarList, items: string[]) {
  const { getState, setState } = useSettings;
  const settings = getState().settings;
  if (!settings) return;
  let saved = settings[key] ?? [];
  setState({ settings: { ...settings, [key]: items } });
  if (savingStatusBar.has(key)) return;
  savingStatusBar.add(key);
  try {
    while (saved !== getState().settings![key]) {
      const next = getState().settings![key];
      await patchAppSettings({ [key]: next });
      saved = next;
    }
  } catch (error) {
    setState(state => ({ settings: state.settings && { ...state.settings, [key]: saved } }));
    throw error;
  } finally {
    savingStatusBar.delete(key);
  }
}

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: null,
  keepAwakeError: null,
  editor: DEFAULT_EDITOR_SETTINGS,
  codeRunner: defaultCodeRunner(),
  agents: DEFAULT_AGENT_SETTINGS,
  keybindings: {},
  singleProjectOpen: false,
  iconOnlyTabs: false,
  showIconNamesOnHover: false,
  statusBarTasksView: DEFAULT_STATUS_BAR_TASKS_VIEW,
  statusBarAiUsage: DEFAULT_STATUS_BAR_AI_USAGE,
  tabStyle: DEFAULT_TAB_STYLE,
  linkTarget: "internal",
  chat: DEFAULT_CHAT_SETTINGS,
  aiChat: DEFAULT_AI_CHAT_SETTINGS,
  load: async () => {
    const settings = await appSettings();
    get().apply(settings);
    return settings;
  },
  apply: (settings) => {
    const current = get().settings;
    if (current && savingStatusBar.size) {
      settings = { ...settings };
      for (const key of savingStatusBar) settings[key] = current[key];
    }
    set({
      settings,
      editor: { ...DEFAULT_EDITOR_SETTINGS, ...settings.editor },
      codeRunner: normalizeCodeRunner(settings.codeRunner),
      agents: {
        ...DEFAULT_AGENT_SETTINGS,
        ...settings.agents,
        permissionMode: normalizePermissionMode(settings.agents.permissionMode),
        codeMode: settings.agents.codeMode === "full" || settings.agents.codeMode === "readOnly" ? settings.agents.codeMode : "off",
        chatRuntime: "daemon",
        computerUse: settings.agents.computerUse !== false,
        models: settings.agents.models ?? {},
        thinking: settings.agents.thinking ?? {},
        modelIgnore: typeof settings.agents.modelIgnore === "string" ? settings.agents.modelIgnore : "",
        hiddenModels: settings.agents.hiddenModels ?? {},
        modelFast: settings.agents.modelFast ?? {},
        modelThinking: settings.agents.modelThinking ?? {},
        enabledAgents: Array.isArray(settings.agents.enabledAgents) ? settings.agents.enabledAgents : null,
        agentOrder: Array.isArray(settings.agents.agentOrder) ? settings.agents.agentOrder : [],
        autoContinue: settings.agents.autoContinue === true,
        customAgents: settings.agents.customAgents ?? [],
        mcpServers: settings.agents.mcpServers ?? [],
        alerts: normalizeAgentAlerts(settings.agents.alerts),
        alwaysAsk: normalizeAlwaysAsk(settings.agents.alwaysAsk),
        permissionAllow: Array.isArray(settings.agents.permissionAllow)
          ? settings.agents.permissionAllow.filter((rule) => rule && typeof rule.key === "string" && rule.key.trim())
          : [],
        workModes: Array.isArray(settings.agents.workModes) ? settings.agents.workModes : [],
        approvalAskModel: typeof settings.agents.approvalAskModel === "string" ? settings.agents.approvalAskModel : "",
        approvalAskThinking: typeof settings.agents.approvalAskThinking === "string" ? settings.agents.approvalAskThinking : "",
      },
      keybindings: cleanKeybindings(settings.keybindings),
      singleProjectOpen: settings.singleProjectOpen === true,
      iconOnlyTabs: settings.iconOnlyTabs === true,
      showIconNamesOnHover: settings.showIconNamesOnHover === true,
      statusBarTasksView: savingStatusBarTasksView ? get().statusBarTasksView : normalizeStatusBarTasksView(settings.statusBarTasksView),
      statusBarAiUsage: savingStatusBarAiUsage ? get().statusBarAiUsage : normalizeStatusBarAiUsage(settings.statusBarAiUsage),
      tabStyle: savingTabs ? get().tabStyle : settings.tabStyle ?? DEFAULT_TAB_STYLE,
      linkTarget: normalizeLinkTarget(settings.linkTarget),
      chat: {
        ...DEFAULT_CHAT_SETTINGS,
        ...settings.chat,
        sendKey: settings.chat?.sendKey === "ctrl-enter" ? "ctrl-enter" : "enter",
        autoLists: settings.chat?.autoLists !== false,
        spellCheck: settings.chat?.spellCheck === true,
      },
      aiChat: savingAiChat ? get().aiChat : normalizeAiChatSettings(settings.aiChat),
    });
  },
  saveEditor: async (editor) => {
    const previous = get().editor;
    set({ editor });
    try {
      await patchAppSettings({ editor });
    } catch (error) {
      if (get().editor === editor) set({ editor: previous });
      throw error;
    }
    await get().load();
  },
  saveCodeRunner: async (codeRunner) => {
    const next = normalizeCodeRunner(codeRunner);
    set({ codeRunner: next });
    await patchAppSettings({ codeRunner: next });
    await get().load();
  },
  saveAgents: async (agents) => {
    const agentBaseline = get().agents;
    await patchAppSettings({ agents, agentBaseline });
    await get().load();
  },
  saveKeybindings: async (keybindings) => {
    const next = cleanKeybindings(keybindings);
    set({ keybindings: next });
    await patchAppSettings({ keybindings: next });
    await get().load();
  },
  toggleStatusBarItem: async (id) => {
    const hidden = get().settings?.hiddenStatusBarItems ?? [];
    return saveStatusBarList("hiddenStatusBarItems", hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id]);
  },
  saveStatusBarItemOrder: order => saveStatusBarList("statusBarItemOrder", order),
  saveStatusBarTasksView: async (view) => {
    let saved = get().statusBarTasksView;
    const next = normalizeStatusBarTasksView(view);
    set({ statusBarTasksView: next });
    if (savingStatusBarTasksView) return;
    savingStatusBarTasksView = true;
    try {
      while (saved !== get().statusBarTasksView) {
        const statusBarTasksView = get().statusBarTasksView;
        await patchAppSettings({ statusBarTasksView });
        saved = statusBarTasksView;
      }
      set(state => ({ settings: state.settings && { ...state.settings, statusBarTasksView: saved } }));
    } catch (error) {
      set({ statusBarTasksView: saved });
      throw error;
    } finally {
      savingStatusBarTasksView = false;
    }
  },
  saveStatusBarAiUsage: async (patch) => {
    let saved = get().statusBarAiUsage;
    const next = normalizeStatusBarAiUsage({ ...saved, ...patch });
    set({ statusBarAiUsage: next });
    if (savingStatusBarAiUsage) return;
    savingStatusBarAiUsage = true;
    try {
      while (saved !== get().statusBarAiUsage) {
        const statusBarAiUsage = get().statusBarAiUsage;
        await patchAppSettings({ statusBarAiUsage });
        saved = statusBarAiUsage;
      }
      set(state => ({ settings: state.settings && { ...state.settings, statusBarAiUsage: saved } }));
    } catch (error) {
      set({ statusBarAiUsage: saved });
      throw error;
    } finally {
      savingStatusBarAiUsage = false;
    }
  },
  saveTabStyle: async (patch) => {
    let saved = get().tabStyle;
    set({ tabStyle: { ...saved, ...patch } });
    // Coalesce slider events while the previous write is in flight.
    if (savingTabs) return;
    savingTabs = true;
    try {
      while (saved !== get().tabStyle) {
        const tabStyle = get().tabStyle;
        await patchAppSettings({ tabStyle });
        saved = tabStyle;
      }
      set(state => ({ settings: state.settings && { ...state.settings, tabStyle: saved } }));
    } catch (error) {
      set({ tabStyle: saved });
      throw error;
    } finally {
      savingTabs = false;
    }
  },
  saveKeepAwake: async (patch) => {
    const settings = get().settings;
    if (!settings) return;
    const keepAwake = { ...settings.keepAwake, ...patch };
    set({ settings: { ...settings, keepAwake }, keepAwakeError: null });
    try {
      await patchAppSettings({ keepAwake });
    } catch (error) {
      if (get().settings?.keepAwake !== keepAwake) return;
      set({ keepAwakeError: `Couldn’t save keep awake. ${String(error)}` });
      await get().load().catch(() => {
        set(state => ({ settings: state.settings && { ...state.settings, keepAwake: settings.keepAwake } }));
      });
    }
  },
  saveIconOnlyTabs: async (iconOnlyTabs) => {
    const previous = get().iconOnlyTabs;
    if (previous === iconOnlyTabs) return;
    set({ iconOnlyTabs });
    try {
      await patchAppSettings({ iconOnlyTabs });
    } catch (error) {
      if (get().iconOnlyTabs === iconOnlyTabs) set({ iconOnlyTabs: previous });
      throw error;
    }
    await get().load();
  },
  saveShowIconNamesOnHover: async (showIconNamesOnHover) => {
    const previous = get().showIconNamesOnHover;
    if (previous === showIconNamesOnHover) return;
    set({ showIconNamesOnHover });
    try {
      await patchAppSettings({ showIconNamesOnHover });
    } catch (error) {
      if (get().showIconNamesOnHover === showIconNamesOnHover) set({ showIconNamesOnHover: previous });
      throw error;
    }
    await get().load();
  },
  saveSingleProjectOpen: async (singleProjectOpen) => {
    const previous = get().singleProjectOpen;
    set({ singleProjectOpen });
    try {
      await patchAppSettings({ singleProjectOpen });
    } catch (caught) {
      set({ singleProjectOpen: previous });
      throw caught;
    }
    await get().load();
  },
  saveLinkTarget: async (linkTarget) => {
    const previous = get().linkTarget;
    const next = normalizeLinkTarget(linkTarget);
    set({ linkTarget: next });
    try {
      await patchAppSettings({ linkTarget: next });
    } catch (caught) {
      set({ linkTarget: previous });
      throw caught;
    }
    await get().load();
  },
  saveChat: async (chat) => {
    const previous = get().chat;
    const next: ChatSettings = {
      sendKey: chat.sendKey === "ctrl-enter" ? "ctrl-enter" : "enter",
      autoLists: chat.autoLists !== false,
      spellCheck: chat.spellCheck === true,
    };
    set({ chat: next });
    try {
      await patchAppSettings({ chat: next });
    } catch (caught) {
      set({ chat: previous });
      throw caught;
    }
    await get().load();
  },
  saveAiChat: (aiChat) => {
    let saved = get().aiChat;
    set({ aiChat: normalizeAiChatSettings(aiChat) });
    // Coalesce typing in Model Ignore. An older save or reload must not replace a newer edit.
    if (savingAiChat) return savingAiChat;
    const flush = async () => {
      try {
        do {
          const next = get().aiChat;
          await patchAppSettings({ aiChat: next });
          saved = next;
          if (saved === get().aiChat) await get().load();
        } while (saved !== get().aiChat);
      } catch (caught) {
        set({ aiChat: saved });
        throw caught;
      } finally {
        savingAiChat = undefined;
      }
    };
    savingAiChat = flush();
    return savingAiChat;
  },
}));

setModeCatalogReader(() => useSettings.getState().agents.workModes ?? []);
