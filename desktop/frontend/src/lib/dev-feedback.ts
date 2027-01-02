import { devPair } from "./dev-pair";
import { useConnect } from "./stores/connect";
import { themeCounters } from "./monaco/theme-metrics";
import { invoke } from "./performance/ipc";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { pickComponent } from "./component-picker";
import { useEffect, useRef } from "react";
import { inputBusy } from "./input-gate";
import { interactionMetrics } from "./interaction-metrics";
import { sessionKey, useAgents } from "./stores/agents";
import { tabTitle, useEditor } from "./stores/editor";
import { isToolId, TOOL_LABELS, useLayout } from "./stores/layout";
import { sidekickView } from "./sidekick-navigation";
import { useProjectIndex } from "./stores/project-index";
import { useProjects } from "./stores/projects";
import { useTerminals } from "./stores/terminals";
import type { BatchProgress, FileChange, RepoStatus } from "../../../types/git";

const PUSH_DELAY_MS = 1500;
const UI_LIMIT = 400;
const TEXT_LIMIT = 120;
const LOG_LIMIT = 30;
const DIFF_FILE_LIMIT = 200;
const CONSOLE_LIMIT = 80;
const MESSAGE_LIMIT = 2000;

export type DevDialogs = Record<string, string | boolean | null>;

/** Editor, layout, index, and agent state for the `workspace` dev tool. */
export type DevWorkbench = {
  pair?: { role: string; status?: string; online: number };
  project: { name: string; path: string } | null;
  layout: {
    left: { open: boolean; active: string | null; tools: string[]; topCount: number };
    right: { open: boolean; active: string | null; tools: string[]; topCount: number };
    bottomOpen: boolean;
    bottomCollapsed: boolean;
    bottomTab: string | null;
    zen: boolean;
  };
  tabs: { id: string; kind: string; title: string; dirty: boolean; active: boolean; group: string }[];
  activeGroup: string;
  index: { ready: boolean; count: number; truncated: boolean } | null;
  agent: {
    ready: boolean;
    agent: string;
    session: string;
    running: boolean;
    queued: number;
    items: number;
    error: string | null;
  };
  terminals: number;
};

export type DevWorkspaceInput = {
  rootPaths: readonly string[];
  repoCount: number;
  selectedPaths: readonly string[];
  activePath: string | null;
  activeStatus: RepoStatus | null;
  statuses: Record<string, RepoStatus>;
  busyAction: string | null;
  error: string | null;
  discovering: boolean;
  statusLoading: boolean;
  diffLoading: boolean;
  gitReady: boolean;
  diffFiles: readonly FileChange[];
  diffTruncated: boolean;
  logs: readonly BatchProgress[];
  dialogs: DevDialogs;
  workbench?: DevWorkbench;
};

type ConsoleLine = {
  level: "error" | "warn";
  message: string;
  at: string;
};

type DevBridge = {
  lines: ConsoleLine[];
  latest: DevWorkspaceInput | null;
  ui: ReturnType<typeof collectUi>;
  pending: number | null;
  pushing: boolean;
  queued: boolean;
  queuedUi: boolean;
  wrapped: boolean;
  probed: boolean;
  remember: (level: ConsoleLine["level"], args: unknown[]) => void;
  schedule: () => void;
};

function devBridge(): DevBridge {
  const host = window as Window & { __ceGitDevFeedback?: DevBridge };
  if (!host.__ceGitDevFeedback) {
    host.__ceGitDevFeedback = {
      lines: [],
      latest: null,
      ui: [],
      pending: null,
      pushing: false,
      queued: false,
      queuedUi: false,
      wrapped: false,
      probed: false,
      remember: () => {},
      schedule: () => {},
    };
  }
  return host.__ceGitDevFeedback;
}

type SlowFrame = PerformanceEntry & {
  scripts?: (PerformanceEntry & { sourceFunctionName: string; sourceURL: string; forcedStyleAndLayoutDuration: number })[];
};
const slowFrames: object[] = [];
const frameType = typeof PerformanceObserver !== "undefined" &&
  ["long-animation-frame", "longtask"].find(type => PerformanceObserver.supportedEntryTypes.includes(type));

function observeStalls() {
  if (!frameType) return;
  const observer = new PerformanceObserver(list => {
    for (const frame of list.getEntries() as SlowFrame[]) {
      const script = frame.scripts?.reduce<typeof frame.scripts[number] | undefined>(
        (max, item) => !max || item.duration > max.duration ? item : max, undefined);
      slowFrames.push({
        atMs: Math.round(frame.startTime), durationMs: Math.round(frame.duration),
        script: script && {
          file: script.sourceURL?.split("?")[0].split("/").pop(),
          fn: script.sourceFunctionName, durationMs: Math.round(script.duration),
          layoutMs: Math.round(script.forcedStyleAndLayoutDuration),
        },
      });
      if (slowFrames.length > 12) slowFrames.shift();
    }
  });
  observer.observe({ type: frameType });
  import.meta.hot?.dispose(() => observer.disconnect());
}

export function installDevConsole() {
  if (!import.meta.env.DEV || typeof window === "undefined") {
    return;
  }
  const bridge = devBridge();
  bridge.remember = remember;
  bridge.schedule = schedulePush;
  if (bridge.wrapped) {
    return;
  }
  bridge.wrapped = true;
  observeStalls();
  const error = console.error.bind(console);
  const warn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    devBridge().remember("error", args);
    error(...args);
  };
  console.warn = (...args: unknown[]) => {
    devBridge().remember("warn", args);
    warn(...args);
  };
  window.addEventListener("error", (event) => {
    const message = event.error instanceof Error ? event.error.stack || event.error.message : event.message;
    devBridge().remember("error", [message]);
  });
  window.addEventListener("unhandledrejection", (event) => {
    devBridge().remember("error", [event.reason]);
  });
  if (bridge.probed) {
    return;
  }
  bridge.probed = true;
  void listen("dev-feedback-request", () => {
    const current = devBridge();
    if (current.pending !== null) {
      window.clearTimeout(current.pending);
      current.pending = null;
    }
    void flush(true);
  }).catch(() => {
    // The event is absent outside the debug build.
  });
  void invoke<boolean>("dev_feedback_probe")
    .then((enabled) => {
      if (enabled) {
        console.error("ce-ade dev feedback probe");
      }
    })
    .catch(() => {
      // The command is absent outside the debug build.
    });
}

function remember(level: ConsoleLine["level"], args: unknown[]) {
  const lines = devBridge().lines;
  lines.push({
    level,
    message: formatArgs(args).slice(0, MESSAGE_LIMIT),
    at: new Date().toISOString(),
  });
  if (lines.length > CONSOLE_LIMIT) {
    lines.splice(0, lines.length - CONSOLE_LIMIT);
  }
  devBridge().schedule();
}

function formatArgs(args: unknown[]) {
  return args
    .map((arg) => {
      if (arg instanceof Error) {
        return arg.stack || arg.message;
      }
      if (typeof arg === "string") {
        return arg;
      }
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

export function useDevFeedback(input: DevWorkspaceInput) {
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const controller = new AbortController();
    const subscription = getCurrentWebviewWindow().listen<string>("pick-component", async ({ payload }) => {
      if (controller.signal.aborted || !/^component-picked-[a-f0-9-]{36}$/.test(payload)) return;
      await emit(payload, await pickComponent(controller.signal));
    });
    const view = getCurrentWebviewWindow().listen<{ reply: string; query: string; navigate: boolean }>("dev-view", async ({ payload }) => {
      if (controller.signal.aborted || !/^dev-view-[a-f0-9-]{36}$/.test(payload.reply)) return;
      try {
        const params = new URLSearchParams(payload.query);
        if (payload.navigate === true) {
          await revealView(params, controller.signal);
          await flush(true);
        }
        const id = params.get("id");
        if (id) {
          const el = document.getElementById(id);
          await emit(payload.reply, { id, inView: !!el && inView(el), focused: !!el && el === document.activeElement });
        } else {
          await emit(payload.reply, { nodes: collectUi(params.get("idPrefix") ?? "") });
        }
      } catch (error) {
        await emit(payload.reply, { error: error instanceof Error ? error.message : "Could not inspect the debug view." });
      }
    });
    return () => {
      controller.abort();
      void view.then(unlisten => unlisten());
      void subscription.then(unlisten => unlisten());
    };
  }, []);
  const latest = useRef(input);
  latest.current = input;
  const status = input.activeStatus;
  const digest = import.meta.env.DEV
    ? [
        input.rootPaths.join("\0"),
        input.repoCount,
        input.selectedPaths.join("\0"),
        input.activePath ?? "",
        status?.branch ?? "",
        status?.dirty ? 1 : 0,
        status?.ahead ?? 0,
        status?.behind ?? 0,
        input.busyAction ?? "",
        input.error ?? "",
        input.discovering ? 1 : 0,
        input.statusLoading ? 1 : 0,
        input.diffLoading ? 1 : 0,
        input.gitReady ? 1 : 0,
        input.diffFiles.length,
        input.diffTruncated ? 1 : 0,
        input.logs.length,
        JSON.stringify(input.dialogs),
      ].join("|")
    : "";
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    devBridge().latest = latest.current;
    devBridge().schedule();
  }, [digest]);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    if (!devPair) return;
    return useConnect.subscribe((state, previous) => {
      if (state.view !== previous.view) devBridge().schedule();
    });
  }, []);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return useEditor.subscribe((state, previous) => {
      if (
        state.groups === previous.groups &&
        state.tabs === previous.tabs &&
        state.docs === previous.docs &&
        state.project === previous.project &&
        state.activeGroup === previous.activeGroup
      ) {
        return;
      }
      devBridge().schedule();
    });
  }, []);
}

function readDevWorkbench(): DevWorkbench {
  const projects = useProjects.getState();
  const active = projects.projects.find((project) => project.id === projects.activeId) ?? null;
  const editor = useEditor.getState();
  const layout = useLayout.getState();
  const agents = useAgents.getState();
  const session = agents.states[sessionKey(agents.active.agent, agents.active.name)];
  const index = useProjectIndex.getState().status;
  const link = useConnect.getState().view;
  return {
    pair: devPair ? {
      role: devPair.role, status: link?.status, online: link?.devices.filter(device => device.online).length ?? 0,
    } : undefined,
    project: active ? { name: active.name, path: active.path } : null,
    layout: {
      left: { open: layout.left.open, active: layout.left.active, tools: layout.left.order, topCount: layout.left.topCount },
      right: { open: layout.right.open, active: layout.right.active, tools: layout.right.order, topCount: layout.right.topCount },
      bottomOpen: layout.bottomOpen,
      bottomCollapsed: layout.bottomCollapsed,
      bottomTab: layout.bottomTab,
      zen: layout.zen,
    },
    tabs: editor.groups.flatMap((group) =>
      group.tabs.flatMap((tabId) => {
        const tab = editor.tabs[tabId];
        if (!tab) return [];
        return [
          {
            id: tab.id,
            kind: tab.kind,
            title: tabTitle(tab),
            dirty: tab.kind === "file" ? Boolean(editor.docs[tab.path]?.dirty) : false,
            active: group.active === tab.id,
            group: group.id,
          },
        ];
      }),
    ),
    activeGroup: editor.activeGroup,
    index: index ? { ready: index.ready, count: index.count, truncated: index.truncated } : null,
    agent: {
      ready: agents.runtime?.ready ?? false,
      agent: agents.active.agent,
      session: agents.active.name,
      running: Boolean(session?.running),
      queued: session?.queue.length ?? 0,
      items: session?.items.length ?? 0,
      error: session?.error ?? null,
    },
    terminals: useTerminals.getState().terminals.length,
  };
}

function editorDialogs() {
  let settings: string | null = null;
  let docs: string | null = null;
  for (const tab of Object.values(useEditor.getState().tabs)) {
    if (!settings && tab.kind === "settings") settings = tab.section;
    if (!docs && tab.kind === "docs") docs = tab.section;
  }
  return { settings, docs };
}

function schedulePush() {
  if (!import.meta.env.DEV || typeof window === "undefined") {
    return;
  }
  const bridge = devBridge();
  if (bridge.pending !== null) {
    window.clearTimeout(bridge.pending);
  }
  bridge.pending = window.setTimeout(() => {
    devBridge().pending = null;
    void flush(false);
  }, PUSH_DELAY_MS);
}

async function flush(includeUi = false) {
  if (!import.meta.env.DEV) {
    return;
  }
  const bridge = devBridge();
  if (bridge.pushing) {
    bridge.queued = true;
    if (includeUi) bridge.queuedUi = true;
    return;
  }
  bridge.pushing = true;
  try {
    const latest = bridge.latest;
    const ui = includeUi && !inputBusy() ? collectUi() : bridge.ui;
    const snapshot = {
      ready: true,
      title: document.title,
      updatedAt: new Date().toISOString(),
      workspace: latest
        ? workspaceSection({
            ...latest,
            dialogs: { ...latest.dialogs, ...editorDialogs() },
            workbench: readDevWorkbench(),
          })
        : null,
      ui,
      console: bridge.lines.map((line) => ({ ...line })),
    };
    bridge.ui = snapshot.ui;
    await invoke("dev_feedback_push", { snapshot });
  } catch {
    // The command exists only while the debug build is running.
  } finally {
    const current = devBridge();
    current.pushing = false;
    if (current.queuedUi) {
      current.queuedUi = false;
      current.queued = false;
      void flush(true);
    } else if (current.queued) {
      current.queued = false;
      current.schedule();
    }
  }
}

function workspaceSection(input: DevWorkspaceInput) {
  let dirtyCount = 0;
  let aheadCount = 0;
  let behindCount = 0;
  for (const status of Object.values(input.statuses)) {
    if (status.dirty) {
      dirtyCount += 1;
    }
    if (status.error) {
      continue;
    }
    if (status.ahead > 0) {
      aheadCount += 1;
    }
    if (status.behind > 0) {
      behindCount += 1;
    }
  }
  const status = input.activeStatus;
  return {
    rootPaths: [...input.rootPaths],
    repoCount: input.repoCount,
    selectedPaths: [...input.selectedPaths],
    activePath: input.activePath,
    activeStatus: status
      ? {
          path: status.path,
          name: status.name,
          branch: status.branch,
          detached: status.detached,
          upstream: status.upstream,
          ahead: status.ahead,
          behind: status.behind,
          dirty: status.dirty,
          staged: status.staged,
          unstaged: status.unstaged,
          untracked: status.untracked,
          defaultBranch: status.defaultBranch,
          hasCommits: status.hasCommits,
          error: status.error,
        }
      : null,
    dirtyCount,
    aheadCount,
    behindCount,
    busyAction: input.busyAction,
    error: input.error,
    discovering: input.discovering,
    statusLoading: input.statusLoading,
    diffLoading: input.diffLoading,
    gitReady: input.gitReady,
    diffFiles: input.diffFiles.slice(0, DIFF_FILE_LIMIT).map((file) => ({
      path: file.path,
      status: file.status,
      staged: file.staged,
    })),
    diffTruncated: input.diffTruncated || input.diffFiles.length > DIFF_FILE_LIMIT,
    logs: input.logs.slice(-LOG_LIMIT).map((row) => ({
      repo: row.repo,
      action: row.action,
      status: row.status,
      message: row.message.slice(0, 500),
    })),
    dialogs: input.dialogs,
    workbench: input.workbench ?? null,
    performance: { nowMs: Math.round(performance.now()), theme: { ...themeCounters }, interactions: interactionMetrics(), frameType, slowFrames },
  };
}

// Hit testing catches scrolled-out rows and controls behind a dialog even
// when they still have layout boxes. Sample the visible part of large panels.
function inView(el: HTMLElement) {
  if (!isVisible(el)) return false;
  const rect = el.getBoundingClientRect();
  const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
  const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
  if (right <= left || bottom <= top) return false;
  for (const [x, y] of [[0.5, 0.5], [0.1, 0.1], [0.9, 0.9], [0.1, 0.9], [0.9, 0.1]]) {
    if (el.contains(document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y))) return true;
  }
  return false;
}

// Only the debug CLI requests navigation. Use workbench commands and a small
// set of non-mutating menu openers, never arbitrary clicks or scripts.
async function revealView(params: URLSearchParams, signal: AbortSignal) {
  const panel = params.get("panel"), tab = params.get("tab"), open = params.get("open"), id = params.get("id");
  if (panel && tab) throw Error("Choose a panel or an existing tab.");
  if (panel) {
    if (!isToolId(panel)) throw Error("Available panels: " + Object.keys(TOOL_LABELS).join(", "));
    useLayout.getState().showTool(panel);
    // Sidekick mounts a dashboard only once its view is selected. Navigate without clicking any action.
    const view = panel === "sidekick" && id?.match(/^(?:left|right|bottom)-sidekick-dashboard-(Plan|Agents|Changes|Worktrees|Activity)-/);
    if (view) useLayout.getState().update({ sidekickView: sidekickView(view[1]) });
  }
  if (tab) {
    const editor = useEditor.getState();
    if (!editor.groups.some(group => group.tabs.includes(tab))) throw Error("Choose an open tab ID from workspace.");
    editor.activate(tab);
  }

  // Hidden WebViews can pause animation frames. Allow lazy panels to mount.
  const deadline = performance.now() + 3500;
  const settle = () => new Promise<void>(resolve => window.setTimeout(resolve, 80));
  async function reveal(target: string) {
    do {
      signal.throwIfAborted();
      const el = document.getElementById(target);
      if (el && isVisible(el)) {
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        if (inView(el)) return el;
      }
      await settle();
    } while (performance.now() < deadline);
    throw Error("Cannot see " + target + ". Check the profile, panel, dialog and required data in workspace and ui_tree.");
  }
  await settle();
  if (devPair?.role === "pilot" && open === "daemon-changes-tab") {
    // Only navigate the paired fixture. Never click a Git action or start a chat.
    const { remote, view } = useConnect.getState();
    const hosts = view?.devices.filter(device => device.role === "host" && device.online);
    if (!remote && hosts?.length === 1) useConnect.setState({ remote: hosts[0].id });
    const button = await reveal(open);
    if (button.getAttribute("aria-pressed") !== "true") button.click();
    else document.getElementById("host-review-open")?.click(); // Refresh a previously open diff.
    await settle();
  } else if (open) {
    const button = await reveal(open);
    const allowed = ["projects-host", "projects-tree-settings", "projects-tree-settings-agents",
      "projects-tree-settings-sort", "projects-tree-settings-chat-sort", "connect-settings-toggle", "connect-tab-settings-toggle"];
    const workModes = open.endsWith("-agent-work-mode") && button.getAttribute("aria-haspopup") === "menu" &&
      button.getAttribute("aria-label")?.startsWith("Work mode, ");
    const newTabMenu = /^editor-tab-new-[\w-]+-chevron$/.test(open) && button.getAttribute("aria-haspopup") === "menu" && button.getAttribute("aria-label") === "New tab";
    if (!(button instanceof HTMLButtonElement) || button.disabled || button.getAttribute("aria-disabled") === "true" ||
        (!allowed.includes(open) && !workModes && !newTabMenu && !button.classList.contains("combobox-trigger"))) {
      throw Error("Only enabled app comboboxes, work modes, New tab, Projects menus and Connect settings can be opened.");
    }
    if (button.getAttribute("aria-expanded") !== "true") button.click();
    await settle();
    if (button.getAttribute("aria-expanded") !== "true") throw Error("The requested menu did not open.");
  }
  if (id) {
    const el = await reveal(id);
    if (el.tabIndex >= 0 && !el.matches(":disabled")) el.focus({ preventScroll: true });
    await settle();
  }
}

function collectUi(prefix = "") {
  const nodes: { id: string; tag: string; role: string | null; text: string; disabled: boolean; inView?: boolean; focused?: boolean }[] = [];
  // Stop traversal at the snapshot cap. Skip entire hidden and high-volume
  // subtrees instead of materializing every ID and walking its ancestors.
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const el = node as Element;
      if (el.matches("head, [hidden], .hidden, .xterm-rows, .monaco-editor")) return NodeFilter.FILTER_REJECT;
      return el.id && el.id.startsWith(prefix) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  while (nodes.length < UI_LIMIT) {
    const el = walker.nextNode() as HTMLElement | null;
    if (!el) break;
    if (!isVisible(el)) {
      continue;
    }
    nodes.push({
      id: el.id,
      ...(prefix && { inView: inView(el), focused: el === document.activeElement }),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      text: ownText(el).replace(/\s+/g, " ").trim().slice(0, TEXT_LIMIT),
      disabled: el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true",
    });
  }
  return nodes;
}

function isVisible(el: HTMLElement) {
  if (el !== document.body && el.id !== "root" && el.offsetParent === null) {
    const style = getComputedStyle(el);
    if (style.position !== "fixed" && style.position !== "sticky") {
      return false;
    }
  }
  if (typeof el.checkVisibility === "function") {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      return false;
    }
  } else {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function ownText(el: HTMLElement) {
  if (el.isContentEditable || el === document.activeElement && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    return el.getAttribute("aria-label") ?? "";
  }
  if (el instanceof HTMLInputElement && (el.type === "password" || el.type === "hidden")) {
    return "";
  }
  const labelled = el.getAttribute("aria-label")?.trim();
  if (labelled) {
    return labelled;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value;
  }
  const direct: string[] = [];
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent?.trim();
      if (value) {
        direct.push(value);
      }
    }
  }
  if (direct.length > 0) {
    return direct.join(" ");
  }
  if (
    el instanceof HTMLButtonElement ||
    el instanceof HTMLAnchorElement ||
    el instanceof HTMLLabelElement ||
    el.getAttribute("role") === "button"
  ) {
    return el.textContent?.trim() ?? "";
  }
  return "";
}
