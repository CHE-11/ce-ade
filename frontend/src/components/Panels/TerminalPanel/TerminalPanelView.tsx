import { useViewMetrics } from "../../../lib/performance/resource-tracker";
import { profiling, sample } from "../../../lib/performance/profiler";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  clearTerminalQueue,
  holdTerminalOutput,
  setTerminalInspector,
  setTerminalVisible,
  startTerminalOutput,
  subscribeTerminalExit,
  subscribeTerminalOutput,
} from "../../../lib/terminal-output";
import { memo, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { FindBar } from "../../Find/FindBar";
import { CLOSE_TERMINAL_FIND, CLOSE_TEXT_FIND } from "../../../lib/text-find";
import type { TaskEnvVar } from "../../../../../types/workbench";
import { cn } from "../../../lib/cn";
import { cssColor } from "../../../lib/monaco/theme";
import { terminalKeyAction } from "../../../lib/terminal-keys";
import { TERMINAL_METRICS_EVENT, currentTerminalMetrics } from "../../../lib/terminal-metrics";
import { scaleByZoom } from "../../../lib/zoom";
import { messageOf } from "../../../lib/tree";
import { openAppLink } from "../../../lib/open-link";
import { fileName, filePath, isAbsolutePath, projectKey, relativeTo } from "../../../lib/paths";
import { useEditor } from "../../../lib/stores/editor";
import { editorPathForFile, workspaceProjects } from "../../../lib/stores/projects";
import { closeTerminal, indexProject, indexStatus, openTerminal, quickOpen, resizeTerminal, statPath, writeTerminal } from "../../../lib/workbench-client";
import { useTerminals } from "../../../lib/stores/terminals";
import { observeResize } from "../../../lib/observe-resize";
import {
  claimTerminalSession,
  registerTerminalSession,
  releaseTerminalSession,
  type TerminalSessionHandle,
} from "../../../lib/terminal-session";

/** Fit reports NaN while the host is hidden. `??` leaves NaN in place, and the command then receives null. */
function measuredGrid(size: { rows: number; cols: number } | undefined) {
  if (!size || !Number.isFinite(size.rows) || !Number.isFinite(size.cols) || size.rows < 1 || size.cols < 1) return null;
  return { rows: Math.floor(size.rows), cols: Math.floor(size.cols) };
}

export function terminalTheme(): ITheme {
  return {
    background: cssColor("--app-chrome", "#181818"),
    foreground: cssColor("--app-zinc-200", "#e4e4e7"),
    cursor: cssColor("--app-zinc-200", "#e4e4e7"),
    cursorAccent: cssColor("--app-chrome", "#181818"),
    selectionBackground: cssColor("--app-zinc-700", "#3f3f46"),
  };
}

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const FILE_REFERENCE = /(?<![\w@./\\-])(?:[A-Za-z]:[\\/]|\/)?(?:[\w@.-]+[\\/])*[\w@.-]+\.[A-Za-z0-9]{1,12}(?:(?::\d+(?::\d+)?)|(?:\(\d+(?:,\d+)?\)))?/g;
const WEB_URL = /\bhttps?:\/\/[^\s<>"'`]+/gi;
/** Output kept for matching a ready pattern that spans chunks. */
const READY_WINDOW = 4096;

function terminalFileReference(text: string, cwd: string) {
  const location = /(?::(\d+)(?::(\d+))?)|\((\d+)(?:,(\d+))?\)$/.exec(text);
  const path = location ? text.slice(0, location.index) : text;
  const line = location ? Number(location[1] ?? location[3]) : undefined;
  const column = location ? Number(location[2] ?? location[4] ?? 1) : 1;
  const project = useEditor.getState().project;
  if (!project) return null;
  const absolute = isAbsolutePath(path) ? path : filePath(cwd, path);
  return { project, absolute, line, column };
}

function matchingPathSuffix(reference: string[], candidate: string[]) {
  let count = 0;
  while (count < Math.min(reference.length, candidate.length) && reference.at(-1 - count) === candidate.at(-1 - count)) {
    count += 1;
  }
  return count;
}

async function findTerminalFile(root: string, absolute: string) {
  const relative = relativeTo(root, absolute);
  const exists = async (path: string) => {
    const stat = await statPath(root, path).catch(() => null);
    return stat?.exists && !stat.folder;
  };
  if (relative && await exists(relative)) return filePath(root, relative);

  const name = fileName(absolute);
  if (!(await indexStatus(root)).ready) await indexProject(root);
  const referenceParts = projectKey(relative ?? absolute).split("/");
  const hits = await quickOpen(root, name, 500, []);
  const candidates = hits
    .filter(({ path }) => projectKey(fileName(path)) === projectKey(name))
    .map(({ path }) => {
      const parts = projectKey(path).split("/");
      return { path, depth: parts.length, suffix: matchingPathSuffix(referenceParts, parts) };
    })
    .sort((a, b) => b.suffix - a.suffix || a.depth - b.depth || a.path.localeCompare(b.path));
  for (const { path } of candidates) {
    if (path !== relative && await exists(path)) return filePath(root, path);
  }
  return null;
}

async function openTerminalFileReference(text: string, cwd: string) {
  const reference = terminalFileReference(text, cwd);
  if (!reference) return;
  const { project, absolute, line, column } = reference;
  const roots = workspaceProjects(project);
  const root = roots
    ? (roots.find(({ path }) => relativeTo(path, absolute)) ?? roots.find(({ path }) => relativeTo(path, cwd) !== null))?.path
    : project;
  const target = root && await findTerminalFile(root, absolute);
  const editor = useEditor.getState();
  if (editor.project !== project) return;
  const path = target && editorPathForFile(project, target);
  if (!path) throw new Error(`Could not find ${fileName(absolute)} in the project. Terminal path: ${absolute}`);
  editor.openFile(path, { line, column });
}

function terminalSearchOptions(caseSensitive: boolean): ISearchOptions {
  const match = cssColor("--app-amber-400", "#fbbf24");
  const active = cssColor("--app-sky-500", "#0ea5e9");
  return {
    caseSensitive,
    decorations: {
      matchBackground: match,
      matchOverviewRuler: match,
      activeMatchBackground: active,
      activeMatchColorOverviewRuler: active,
    },
  };
}

/** A one-shot task names the outcome. Other exits keep the generic line. */
function terminalExitNote(finiteTask: boolean, code: number | null) {
  if (finiteTask && (code === null || code === 0)) return "\r\n\x1b[32mTask complete.\x1b[0m\r\n";
  if (finiteTask && code != null) return `\r\n\x1b[31mTask failed with code ${code}.\x1b[0m\r\n`;
  if (code != null && code !== 0) return `\r\n\x1b[2m[The process exited with code ${code}.]\x1b[0m\r\n`;
  return "\r\n\x1b[2m[The process exited.]\x1b[0m\r\n";
}

function readyMatcher(pattern: string | undefined) {
  if (!pattern) return null;
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

type Props = {
  outputReaders?: Map<string, () => string>;
  terminalKey: string;
  panelSessionKey?: string;
  editorTabId?: string;
  cwd: string;
  /** Profile id or program to start. Empty uses the platform shell. */
  shell?: string | null;
  /** Shell command to run instead of leaving an interactive prompt. */
  command?: string;
  /** A background task. A finished one-shot task reports completion instead. */
  longRunning?: boolean;
  env?: TaskEnvVar[];
  /** Calls `onReady` once the output matches this pattern. */
  readyPattern?: string;
  visible: boolean;
  /** Bumps when the terminal should take focus. */
  focusNonce: number;
  /** Bumps when the user asks to clear the screen. */
  clearNonce: number;
  /** Layout for a pane inside a split group. */
  style?: CSSProperties;
  /** Outlines the pane that has focus in a split group. */
  highlighted?: boolean;
  /** Outlines the pane that can accept a terminal dropped from the list. */
  dropHighlight?: boolean;
  onActivate?: () => void;
  onFirstInput?: (key: string) => void;
  onOpened: (key: string, id: number, shell: string) => void;
  onExit: (key: string, code: number | null) => void;
  onReady?: (key: string) => void;
  onError: (message: string) => void;
};

function watchVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}
const skipVisibility = () => () => {};

export const TerminalPanelView = memo(function TerminalPanelView({
  outputReaders,
  terminalKey,
  panelSessionKey,
  editorTabId,
  cwd,
  shell,
  command,
  longRunning = false,
  env,
  readyPattern,
  visible: selected,
  focusNonce,
  clearNonce,
  style,
  highlighted = false,
  dropHighlight = false,
  onActivate,
  onFirstInput,
  onOpened,
  onExit,
  onReady,
  onError,
}: Props) {
  const visible = useSyncExternalStore(selected ? watchVisibility : skipVisibility, () => selected && !document.hidden);
  useViewMetrics("terminal", visible);
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  useEffect(() => {
    if (!outputReaders) return;
    outputReaders.set(terminalKey, () => {
      const buffer = termRef.current?.buffer.active;
      if (!buffer) return "";
      const lines: string[] = [];
      let size = 0;
      for (let i = buffer.length - 1; i >= 0 && size < 80_000; i--) {
        const line = buffer.getLine(i);
        const text = line?.translateToString(true) ?? "";
        lines.push((line?.isWrapped ? "" : "\n") + text);
        size += text.length + 1;
      }
      return lines.reverse().join("").trim();
    });
    return () => { outputReaders.delete(terminalKey); };
  }, [outputReaders, terminalKey]);
  const attachView = useRef<(() => () => void) | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const idRef = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const findInputRef = useRef<HTMLInputElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findCount, setFindCount] = useState(0);
  const [findIndex, setFindIndex] = useState(-1);
  const findQueryRef = useRef("");
  const findCaseRef = useRef(false);
  const findOpenRef = useRef(false);
  const openFindRef = useRef<() => void>(() => {});
  const findNextRef = useRef<() => void>(() => {});
  const findPreviousRef = useRef<() => void>(() => {});
  findQueryRef.current = findQuery;
  findCaseRef.current = findCase;
  findOpenRef.current = findOpen;
  const callbacks = useRef({ onOpened, onExit, onReady, onError, onFirstInput });
  callbacks.current = { onOpened, onExit, onReady, onError, onFirstInput };
  const initialFiniteTask = Boolean(command?.trim()) && !longRunning;

  useEffect(() => {
    let unmounted = false;
    const storeAlive = () => {
      if (panelSessionKey !== undefined) {
        return useTerminals.getState().terminals.some((tab) => tab.key === terminalKey && (tab.sessionKey ?? tab.key) === panelSessionKey);
      }
      if (editorTabId === undefined) return true;
      const tab = useEditor.getState().tabs[editorTabId];
      return tab?.kind === "terminal" && tab.key === terminalKey;
    };

    type LiveBinding = {
      isAlive: () => boolean;
      isVisible: () => boolean;
      getHost: () => HTMLDivElement | null;
      onOpened: (id: number, openedShell: string) => void;
      onFirstInput: () => void;
      onExit: (code: number | null) => void;
      onReady: () => void;
      onError: (message: string) => void;
      onFindResults: (count: number, index: number) => void;
      onOpenFind: () => void;
      onFindNext: () => void;
      onFindPrevious: () => void;
      isFindOpen: () => boolean;
      setRefs: (refs: { id: number; term: Terminal | null; search: SearchAddon | null; attach: (() => () => void) | null }) => void;
    };

    const binding: LiveBinding = {
      isAlive: () => !unmounted && storeAlive(),
      isVisible: () => visibleRef.current,
      getHost: () => hostRef.current,
      onOpened: (id, openedShell) => callbacks.current.onOpened(terminalKey, id, openedShell),
      onFirstInput: () => callbacks.current.onFirstInput?.(terminalKey),
      onExit: (code) => callbacks.current.onExit(terminalKey, code),
      onReady: () => callbacks.current.onReady?.(terminalKey),
      onError: (message) => callbacks.current.onError(message),
      onFindResults: (count, index) => {
        setFindCount(count);
        setFindIndex(index);
      },
      onOpenFind: () => openFindRef.current(),
      onFindNext: () => findNextRef.current(),
      onFindPrevious: () => findPreviousRef.current(),
      isFindOpen: () => findOpenRef.current,
      setRefs: ({ id, term, search, attach }) => {
        idRef.current = id;
        termRef.current = term;
        searchRef.current = search;
        attachView.current = attach;
      },
    };

    const clearComponentRefs = () => {
      unmounted = true;
      attachView.current = null;
      termRef.current = null;
      searchRef.current = null;
      idRef.current = 0;
    };

    const claimed = claimTerminalSession(terminalKey);
    if (claimed) {
      claimed.adopt(binding);
      return () => {
        clearComponentRefs();
        releaseTerminalSession(terminalKey, claimed, storeAlive());
      };
    }

    let liveBinding = binding;
    let disposed = false;
    const history = useTerminals.getState().terminals.find((t) => t.key === terminalKey && t.sessionKey === panelSessionKey)?.history;
    let attached = false;
    let activeHost: HTMLDivElement | null = null;
    let windowsBuild: number | null = null;
    let sessionId = 0;
    let sessionTerm: Terminal | null = null;
    let sessionSearch: SearchAddon | null = null;
    let opened = false;
    const pendingInput: string[] = [];
    const matcher = readyMatcher(readyPattern);
    const decoder = new TextDecoder();
    let recent = "";
    let ready = false;
    let selecting = false;
    let resizeTimer = 0;
    let fitted = { rows: 0, cols: 0 };
    let releaseOutput: (() => void) | null = null;
    let releaseExit: (() => void) | null = null;
    let exitNote = "";
    let exitTimer = 0;
    /** Closing the process can clear the screen after the exit event, so the note follows the last bytes. */
    const showExit = () => {
      exitTimer = 0;
      if (!disposed && attached && sessionTerm && exitNote) {
        sessionTerm.write(exitNote);
        exitNote = "";
      }
    };
    const queueExit = () => {
      window.clearTimeout(exitTimer);
      if (attached) exitTimer = window.setTimeout(showExit, 80);
    };

    const checkReady = (bytes: Uint8Array) => {
      if (!matcher || ready) return;
      recent = (recent + decoder.decode(bytes, { stream: true }).replace(ANSI_PATTERN, "")).slice(-READY_WINDOW);
      if (matcher.test(recent)) {
        ready = true;
        recent = "";
        if (sessionId) setTerminalInspector(sessionId, null);
        liveBinding.onReady();
      }
    };

    const write = (bytes: Uint8Array) => {
      if (!sessionTerm) return;
      if (profiling) {
        const at = performance.now();
        sessionTerm.write(bytes, () => sample("terminal.write", at));
      } else sessionTerm.write(bytes);
      if (exitNote) queueExit();
    };

    const attachOutput = (id: number, task: boolean) => {
      releaseOutput?.();
      // Shells can wait for xterm's cursor position reply before running a task.
      if (task && !view) view = createView();
      releaseOutput = subscribeTerminalOutput(id, write, {
        visible: attached,
        processHidden: task,
        onInspect: matcher && !ready ? checkReady : undefined,
      });
    };

    // Parsing can start before the screen is attached.
    // After first display, preserve its parsed screen and selection across switches.
    const createView = () => {
      const metrics = currentTerminalMetrics();
      const openWebLink = (event: MouseEvent, url: string) => {
        const target = event.ctrlKey ? (event.shiftKey ? "default" : "internal") : undefined;
        void openAppLink(url, target).catch((caught: unknown) => liveBinding.onError(messageOf(caught)));
      };
      const term = new Terminal({
        cols: fitted.cols || 100,
        rows: fitted.rows || 24,
        cursorBlink: liveBinding.isVisible(),
        fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'SF Mono', Menlo, monospace",
        fontSize: scaleByZoom(metrics.fontSize),
        lineHeight: metrics.lineHeight / 100,
        scrollback: 10000,
        allowProposedApi: true,
        theme: terminalTheme(),
        linkHandler: { activate: openWebLink },
      });
      const fit = new FitAddon();
      const search = new SearchAddon();
      term.loadAddon(fit);
      term.loadAddon(search);
      const searchResults = search.onDidChangeResults((event) => {
        if (disposed) return;
        liveBinding.onFindResults(event.resultCount, event.resultIndex);
      });
      const screen = document.createElement("div");
      screen.className = "h-full w-full";
      let initialized = false;
      const textLinks = term.registerLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          const bufferLine = term.buffer.active.getLine(bufferLineNumber - 1);
          if (!bufferLine) return callback(undefined);
          const line = bufferLine.translateToString(true);
          // Match indices count UTF-16 units, while xterm link ranges count screen cells.
          const columns: { start: number; end: number }[] = [];
          const cell = bufferLine.getCell(0);
          for (let col = 0; cell && columns.length < line.length && bufferLine.getCell(col, cell); col += 1) {
            const width = cell.getWidth();
            if (!width) continue;
            const chars = cell.getChars() || " ";
            for (let index = 0; index < chars.length; index += 1) {
              columns.push({ start: col + 1, end: col + width });
            }
          }
          const rangeFor = (start: number, length: number) => ({
            start: { x: columns[start]?.start ?? start + 1, y: bufferLineNumber },
            end: { x: columns[start + length - 1]?.end ?? start + length, y: bufferLineNumber },
          });
          const links: NonNullable<Parameters<typeof callback>[0]> = [];
          for (const match of line.matchAll(WEB_URL)) {
            const text = match[0];
            if (!URL.canParse(text)) continue;
            links.push({ range: rangeFor(match.index, text.length), text, activate: openWebLink });
          }
          for (const match of line.matchAll(FILE_REFERENCE)) {
            const text = match[0];
            const start = match.index ?? 0;
            if (/https?:\/\/\S*$/i.test(line.slice(0, start))) continue;
            if (!terminalFileReference(text, cwd)) continue;
            links.push({
              range: rangeFor(start, text.length),
              text,
              activate() {
                void openTerminalFileReference(text, cwd).catch((caught: unknown) => liveBinding.onError(messageOf(caught)));
              },
            });
          }
          callback(links);
        },
      });
      sessionTerm = term;
      sessionSearch = search;
      if (history?.text) term.write(history.text + "\r\n──── Restart ────\r\n");
      const setWindowsBuild = (buildNumber: number) => {
        term.options.windowsPty = { backend: "conpty", buildNumber };
      };
      if (windowsBuild != null) setWindowsBuild(windowsBuild);
      const paste = () => {
        void readText()
          .then((text) => {
            if (!disposed && text) term.paste(text);
          })
          .catch((caught: unknown) => liveBinding.onError(messageOf(caught)));
      };
      const copySelection = (text: string) => {
        if (!text) return;
        void writeText(text).catch((caught: unknown) => liveBinding.onError(messageOf(caught)));
      };
      term.attachCustomKeyEventHandler((event) => {
        if (event.type !== "keydown") return true;
        const action = terminalKeyAction({
          ctrl: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
          shift: event.shiftKey,
          code: event.code,
          hasSelection: term.hasSelection(),
        });
        if (action === "copy") {
          event.preventDefault();
          copySelection(term.getSelection());
          return false;
        }
        if (action === "paste") {
          event.preventDefault();
          paste();
          return false;
        }
        if (action === "find") {
          event.preventDefault();
          event.stopPropagation();
          liveBinding.onOpenFind();
          return false;
        }
        if (action === "find-next" || action === "find-previous") {
          event.preventDefault();
          event.stopPropagation();
          if (!liveBinding.isFindOpen()) liveBinding.onOpenFind();
          else if (action === "find-previous") liveBinding.onFindPrevious();
          else liveBinding.onFindNext();
          return false;
        }
        return true;
      });
      const onContextMenu = (event: MouseEvent) => {
        event.preventDefault();
        if (term.hasSelection()) copySelection(term.getSelection());
        else {
          paste();
        }
      };

      let receivedInput = false;
      const input = term.onData((data) => {
        // xterm also emits automatic cursor, device and focus reports during shell startup.
        if (!receivedInput && data && !/^\x1b\[(?:\??\d+;\d+R|[?>][\d;]+c|[IO])$/.test(data)) {
          receivedInput = true;
          liveBinding.onFirstInput();
        }
        if (!opened) {
          pendingInput.push(data);
          return;
        }
        void writeTerminal(sessionId, data).catch(() => undefined);
      });
      const resize = () => {
        if (!attached || selecting || !activeHost?.offsetParent) return;
        const proposed = measuredGrid(fit.proposeDimensions());
        if (!proposed) return;
        if (proposed.rows !== term.rows || proposed.cols !== term.cols) fit.fit();
        const size = { rows: term.rows, cols: term.cols };
        window.clearTimeout(resizeTimer);
        if (!opened || (size.rows === fitted.rows && size.cols === fitted.cols)) return;
        resizeTimer = window.setTimeout(() => {
          if (!attached || !sessionId) return;
          fitted = size;
          void resizeTerminal(sessionId, size.rows, size.cols).catch(() => undefined);
        }, 60);
      };

      const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || !sessionId) return;
        selecting = true;
        holdTerminalOutput(sessionId, true);
      };
      const onPointerUp = () => {
        if (!selecting) return;
        selecting = false;
        holdTerminalOutput(sessionId, false);
        resize();
      };
      const attach = (host: HTMLDivElement) => {
        activeHost = host;
        host.appendChild(screen);
        if (!initialized) {
          term.open(screen);
          initialized = true;
        }
        attached = true;
        const applyMetrics = () => {
          const metrics = currentTerminalMetrics();
          term.options.fontSize = scaleByZoom(metrics.fontSize);
          term.options.lineHeight = metrics.lineHeight / 100;
          resize();
        };
        applyMetrics();
        if (exitNote) queueExit();
        const stopResize = observeResize(host, resize);
        window.addEventListener(TERMINAL_METRICS_EVENT, applyMetrics);
        host.addEventListener("contextmenu", onContextMenu);
        host.addEventListener("pointerdown", onPointerDown);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerUp);
        window.addEventListener("blur", onPointerUp);
        return () => {
          attached = false;
          activeHost = null;
          window.clearTimeout(resizeTimer);
          window.clearTimeout(exitTimer);
          if (!disposed && sessionId) setTerminalVisible(sessionId, false);
          stopResize();
          window.removeEventListener(TERMINAL_METRICS_EVENT, applyMetrics);
          host.removeEventListener("contextmenu", onContextMenu);
          host.removeEventListener("pointerdown", onPointerDown);
          window.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("pointercancel", onPointerUp);
          window.removeEventListener("blur", onPointerUp);
          selecting = false;
          screen.remove();
        };
      };
      const destroy = () => {
        textLinks.dispose();
        input.dispose();
        if (webglRef.current) {
          const addon = webglRef.current;
          webglRef.current = null;
          try {
            addon.dispose();
          } catch {
            // Ignore disposal errors during teardown.
          }
        }
        searchResults.dispose();
        sessionSearch = null;
        if (history) {
          const buffer = term.buffer.normal;
          const lines: string[] = [];
          let size = 0;
          for (let i = buffer.length - 1; i >= 0 && size < 256 * 1024; i--) {
            const line = buffer.getLine(i)?.translateToString(true) ?? "";
            if (!line && !lines.length) continue;
            lines.push(line);
            size += line.length + 2;
          }
          history.text = lines.reverse().join("\r\n");
        }
        term.dispose();
        sessionTerm = null;
      };
      return { attach, resize, setWindowsBuild, destroy, grid: () => measuredGrid(fit.proposeDimensions()) };
    };
    let view: ReturnType<typeof createView> | undefined;
    const attachToHost = () => {
      const host = liveBinding.getHost();
      if (!host) return () => {};
      if (!view) {
        view = createView();
        liveBinding.setRefs({ id: sessionId, term: sessionTerm, search: sessionSearch, attach: attachToHost });
      }
      return view.attach(host);
    };
    liveBinding.setRefs({ id: sessionId, term: sessionTerm, search: sessionSearch, attach: attachToHost });

    const session: TerminalSessionHandle = {
      adopt: (nextBinding) => {
        sessionSearch?.clearDecorations();
        liveBinding = nextBinding as LiveBinding;
        liveBinding.setRefs({ id: sessionId, term: sessionTerm, search: sessionSearch, attach: attachToHost });
      },
      dispose: () => {
        disposed = true;
        window.clearTimeout(resizeTimer);
        window.clearTimeout(exitTimer);
        releaseOutput?.();
        releaseExit?.();
        if (sessionId > 0) {
          clearTerminalQueue(sessionId);
          void closeTerminal(sessionId);
          sessionId = 0;
        }
        view?.destroy();
        liveBinding.setRefs({ id: 0, term: null, search: null, attach: null });
      },
    };
    registerTerminalSession(terminalKey, session, false);

    // Only panel tasks are registered in useTerminals. Editor tabs and
    // standalone tools own their PTYs independently.
    const panelTab = () => panelSessionKey === undefined ? undefined :
      useTerminals.getState().terminals.find(tab =>
        tab.key === terminalKey && (tab.sessionKey ?? tab.key) === panelSessionKey);
    void startTerminalOutput()
      .then(() => {
        if (disposed || !liveBinding.isAlive()) return null;
        const size = attached ? view?.grid() : null;
        fitted = size ?? { rows: 24, cols: 100 };
        const tab = panelTab();
        if (tab?.task && tab.taskRunId == null) throw new Error(`Missing run ID for ${tab.task}`);
        const task = tab?.task && tab.taskRunId != null ? { project: tab.project, name: tab.task, runId: tab.taskRunId } : null;
        return openTerminal(cwd, fitted.rows, fitted.cols, shell || null, command || null, env ?? null, task);
      })
      .then((info) => {
        if (!info) return;
        if (disposed || !liveBinding.isAlive()) {
          clearTerminalQueue(info.id);
          void closeTerminal(info.id);
          return;
        }
        windowsBuild = info.windowsBuild ?? null;
        if (windowsBuild != null && view) view.setWindowsBuild(windowsBuild);
        sessionId = info.id;
        opened = true;
        liveBinding.setRefs({ id: sessionId, term: sessionTerm, search: sessionSearch, attach: attachToHost });
        attachOutput(info.id, Boolean(panelTab()?.task));
        releaseExit?.();
        // Subscribing can synchronously replay an exit for a short-lived task.
        liveBinding.onOpened(info.id, info.shell);
        releaseExit = subscribeTerminalExit(info.id, (code) => {
          if (disposed || !liveBinding.isAlive()) return;
          exitNote = terminalExitNote(initialFiniteTask, code);
          queueExit();
          liveBinding.onExit(code);
        });
        const queued = pendingInput.join("");
        pendingInput.length = 0;
        if (queued) void writeTerminal(info.id, queued);
        view?.resize();
      })
      .catch((caught) => {
        if (!disposed && liveBinding.isAlive()) {
          exitNote = `\x1b[31m${messageOf(caught)}\x1b[0m\r\n`;
          queueExit();
          liveBinding.onError(messageOf(caught));
          liveBinding.onExit(null);
        }
      });

    return () => {
      clearComponentRefs();
      releaseTerminalSession(terminalKey, session, storeAlive());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalKey, panelSessionKey, editorTabId]);

  useEffect(() => {
    if (visible) return attachView.current?.();
  }, [visible, terminalKey, panelSessionKey, editorTabId]);

  useEffect(() => {
    if (visible && idRef.current > 0) setTerminalVisible(idRef.current, true);
    const term = termRef.current;
    if (!term) return;
    term.options.cursorBlink = visible;
    const refreshPalette = () => { term.options.theme = terminalTheme(); };
    const disposeWebgl = () => {
      if (!webglRef.current) return;
      const addon = webglRef.current;
      webglRef.current = null;
      try {
        addon.dispose();
      } catch {
        // Ignore disposal errors when hiding or unmounting.
      }
    };
    if (visible) {
      refreshPalette();
      window.addEventListener("ce-ade-palette-change", refreshPalette);
    }
    if (visible) {
      if (!webglRef.current) {
        let addon: WebglAddon | null = null;
        try {
          addon = new WebglAddon();
          addon.onContextLoss(() => {
            try {
              addon?.dispose();
            } catch {
              // Ignore disposal errors after context loss.
            }
            if (webglRef.current === addon) webglRef.current = null;
          });
          term.loadAddon(addon);
          webglRef.current = addon;
        } catch {
          try {
            addon?.dispose();
          } catch {
            // Fall back to DOM renderer when WebGL is unavailable.
          }
          webglRef.current = null;
        }
      }
    } else {
      disposeWebgl();
    }
    return () => {
      window.removeEventListener("ce-ade-palette-change", refreshPalette);
      disposeWebgl();
    };
  }, [visible, terminalKey, panelSessionKey, editorTabId]);



  useEffect(() => {
    if (visible && focusNonce > 0) termRef.current?.focus();
  }, [focusNonce, visible]);

  useEffect(() => {
    if (clearNonce > 0) termRef.current?.clear();
  }, [clearNonce]);

  const runSearch = (direction: "next" | "previous", incremental: boolean) => {
    const search = searchRef.current;
    const query = findQueryRef.current;
    if (!search || !query) return;
    const options = { ...terminalSearchOptions(findCaseRef.current), incremental };
    if (direction === "previous") search.findPrevious(query, options);
    else search.findNext(query, options);
  };
  openFindRef.current = () => {
    window.dispatchEvent(new Event(CLOSE_TERMINAL_FIND));
    window.dispatchEvent(new Event(CLOSE_TEXT_FIND));
    setFindOpen(true);
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  };
  findNextRef.current = () => runSearch("next", false);
  findPreviousRef.current = () => runSearch("previous", false);

  const closeFind = () => {
    setFindOpen(false);
    termRef.current?.focus();
  };

  useEffect(() => {
    if (!visible) return;
    const onClose = () => setFindOpen(false);
    window.addEventListener(CLOSE_TERMINAL_FIND, onClose);
    return () => window.removeEventListener(CLOSE_TERMINAL_FIND, onClose);
  }, [visible]);

  useEffect(() => {
    const search = searchRef.current;
    if (!visible || !search) return;
    if (!findOpen || !findQuery) {
      search.clearDecorations();
      setFindCount(0);
      setFindIndex(-1);
      return;
    }
    search.findNext(findQuery, { ...terminalSearchOptions(findCase), incremental: true });
  }, [visible, findOpen, findQuery, findCase]);

  if (!visible) return null;
  return (
    <div
      id={`terminal-host-${terminalKey}`}
      onPointerDown={(event) => {
        onActivate?.();
        if (event.target === event.currentTarget) termRef.current?.focus();
      }}
      style={style}
      className={cn("relative flex min-h-0 min-w-0 flex-1 overflow-hidden py-1 pl-2", highlighted && "terminal-pane-active", dropHighlight && "ring-1 ring-sky-500 ring-inset")}
    >
      {findOpen ? (
        <FindBar
          id={`terminal-find-${terminalKey}`}
          query={findQuery}
          count={findCount}
          index={findIndex}
          caseSensitive={findCase}
          inputRef={findInputRef}
          onQuery={setFindQuery}
          onCase={() => setFindCase((current) => !current)}
          onPrevious={() => runSearch("previous", false)}
          onNext={() => runSearch("next", false)}
          onClose={closeFind}
        />
      ) : null}
      <div id={`terminal-grid-${terminalKey}`} ref={hostRef} className="h-full min-h-0 min-w-0 flex-1" />
    </div>
  );
});
