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
} from "../../lib/terminal-output";
import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { FindBar } from "../Find/FindBar";
import { CLOSE_TERMINAL_FIND, CLOSE_TEXT_FIND } from "../../lib/text-find";
import type { TaskEnvVar } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { cssColor } from "../../lib/monaco/theme";
import { terminalKeyAction } from "../../lib/terminal-keys";
import { TERMINAL_METRICS_EVENT, currentTerminalMetrics, type TerminalMetrics } from "../../lib/terminal-metrics";
import { scaleByZoom } from "../../lib/zoom";
import { messageOf } from "../../lib/tree";
import { openAppLink } from "../../lib/open-link";
import { filePath, isAbsolutePath, relativeTo } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { promptRestart } from "../../lib/stores/tasks";
import { closeTerminal, openTerminal, resizeTerminal, writeTerminal } from "../../lib/workbench-client";
import { useTerminals } from "../../lib/stores/terminals";
import { observeResize } from "../../lib/observe-resize";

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
  const relative = relativeTo(project, absolute);
  return relative ? { path: relative, line, column } : null;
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
  terminalKey: string;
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
  onOpened: (key: string, id: number, shell: string) => void;
  onExit: (key: string, code: number | null) => void;
  onReady?: (key: string) => void;
  onError: (message: string) => void;
};

/** One shell session. It stays mounted while hidden so the process and scrollback survive tab switches. */
export const TerminalView = memo(function TerminalView({
  terminalKey,
  cwd,
  shell,
  command,
  longRunning = false,
  env,
  readyPattern,
  visible,
  focusNonce,
  clearNonce,
  style,
  highlighted = false,
  dropHighlight = false,
  onActivate,
  onOpened,
  onExit,
  onReady,
  onError,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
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
  const callbacks = useRef({ onOpened, onExit, onReady, onError });
  callbacks.current = { onOpened, onExit, onReady, onError };
  const finiteTask = useRef(false);
  finiteTask.current = Boolean(command?.trim()) && !longRunning;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const metrics = currentTerminalMetrics();
    const term = new Terminal({
      cursorBlink: visibleRef.current,
      fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'SF Mono', Menlo, monospace",
      fontSize: scaleByZoom(metrics.fontSize),
      lineHeight: metrics.lineHeight / 100,
      scrollback: 10000,
      allowProposedApi: true,
      theme: terminalTheme(),
      linkHandler: {
        activate(_event, text) {
          void openAppLink(text).catch((caught: unknown) => callbacks.current.onError(messageOf(caught)));
        },
      },
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    let disposed = false;
    const searchResults = search.onDidChangeResults((event) => {
      if (disposed) return;
      setFindCount(event.resultCount);
      setFindIndex(event.resultIndex);
    });
    term.open(host);
    const fileLinks = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const line = term.buffer.active.getLine(bufferLineNumber - 1)?.translateToString() ?? "";
        const links: NonNullable<Parameters<typeof callback>[0]> = [];
        for (const match of line.matchAll(FILE_REFERENCE)) {
          const text = match[0];
          const start = match.index ?? 0;
          if (/https?:\/\/\S*$/i.test(line.slice(0, start))) continue;
          if (!terminalFileReference(text, cwd)) continue;
          links.push({
            range: {
              start: { x: start + 1, y: bufferLineNumber },
              end: { x: start + text.length, y: bufferLineNumber },
            },
            text,
            activate() {
              const reference = terminalFileReference(text, cwd);
              if (reference) useEditor.getState().openFile(reference.path, { line: reference.line, column: reference.column });
            },
          });
        }
        callback(links);
      },
    });
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;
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
      if (!disposed && exitNote) term.write(exitNote);
    };
    const queueExit = () => {
      window.clearTimeout(exitTimer);
      exitTimer = window.setTimeout(showExit, 80);
    };

    const checkReady = (bytes: Uint8Array) => {
      if (!matcher || ready) return;
      recent = (recent + decoder.decode(bytes, { stream: true }).replace(ANSI_PATTERN, "")).slice(-READY_WINDOW);
      if (matcher.test(recent)) {
        ready = true;
        recent = "";
        if (idRef.current) setTerminalInspector(idRef.current, null);
        callbacks.current.onReady?.(terminalKey);
      }
    };

    const write = (bytes: Uint8Array) => {
      term.write(bytes);
      if (exitNote) queueExit();
      checkReady(bytes);
    };

    const attachOutput = (id: number) => {
      releaseOutput?.();
      releaseOutput = subscribeTerminalOutput(id, write, {
        visible: visibleRef.current,
        onInspect: matcher && !ready ? checkReady : undefined,
      });
    };

    const paste = () => {
      void readText()
        .then((text) => {
          if (!disposed && text) term.paste(text);
        })
        .catch((caught: unknown) => callbacks.current.onError(messageOf(caught)));
    };
    const copySelection = (text: string) => {
      if (!text) return;
      void writeText(text).catch((caught: unknown) => callbacks.current.onError(messageOf(caught)));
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
        openFindRef.current();
        return false;
      }
      if (action === "find-next" || action === "find-previous") {
        event.preventDefault();
        event.stopPropagation();
        if (!findOpenRef.current) openFindRef.current();
        else if (action === "find-previous") findPreviousRef.current();
        else findNextRef.current();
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
    host.addEventListener("contextmenu", onContextMenu);
    const input = term.onData((data) => {
      if (!opened) {
        pendingInput.push(data);
        return;
      }
      void writeTerminal(idRef.current, data).catch(() => undefined);
    });
    const resize = () => {
      if (selecting || !host.offsetParent) return;
      const proposed = measuredGrid(fit.proposeDimensions());
      if (!proposed || (proposed.rows === term.rows && proposed.cols === term.cols)) return;
      fit.fit();
      const size = measuredGrid(fit.proposeDimensions());
      if (!size || (size.rows === fitted.rows && size.cols === fitted.cols)) return;
      fitted = size;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (opened && idRef.current) void resizeTerminal(idRef.current, size.rows, size.cols).catch(() => undefined);
      }, 60);
    };
    const stopResize = observeResize(host.parentElement ?? host, resize);
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !idRef.current) return;
      selecting = true;
      holdTerminalOutput(idRef.current, true);
    };
    const onPointerUp = () => {
      if (!selecting) return;
      selecting = false;
      holdTerminalOutput(idRef.current, false);
      resize();
    };
    host.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    const themeObserver = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "data-mode"] });

    if (host.offsetParent) resize();
    const session = useTerminals.getState().terminals.find((tab) => tab.key === terminalKey)?.sessionKey;
    const currentSession = () => !disposed && useTerminals.getState().terminals.some(
      (tab) => tab.key === terminalKey && tab.sessionKey === session,
    );
    void startTerminalOutput()
      .then(() => {
        if (!currentSession()) return null;
        const size = measuredGrid(fit.proposeDimensions());
        const tab = useTerminals.getState().terminals.find((tab) => tab.key === terminalKey);
        const task = tab?.task ? { project: tab.project, name: tab.task, runId: tab.taskRunId ?? null } : null;
        return openTerminal(cwd, size?.rows ?? 24, size?.cols ?? 100, shell || null, command || null, env ?? null, task);
      })
      .then((info) => {
        if (!info) return;
        if (!currentSession()) {
          clearTerminalQueue(info.id);
          void closeTerminal(info.id);
          return;
        }
        if (info.windowsBuild != null) term.options.windowsPty = { backend: "conpty", buildNumber: info.windowsBuild };
        idRef.current = info.id;
        opened = true;
        attachOutput(info.id);
        releaseExit?.();
        // Subscribing can synchronously replay an exit for a short-lived task.
        callbacks.current.onOpened(terminalKey, info.id, info.shell);
        releaseExit = subscribeTerminalExit(info.id, (code) => {
          if (!currentSession()) return;
          exitNote = terminalExitNote(finiteTask.current, code);
          queueExit();
          callbacks.current.onExit(terminalKey, code);
        });
        const queued = pendingInput.join("");
        pendingInput.length = 0;
        if (queued) void writeTerminal(info.id, queued);
        resize();
      })
      .catch((caught) => {
        if (currentSession()) {
          const tab = useTerminals.getState().terminals.find((item) => item.key === terminalKey);
          if (tab?.task && messageOf(caught) === "TASK_ALREADY_RUNNING") {
            callbacks.current.onExit(terminalKey, null);
            void promptRestart(tab.project, tab.task).catch((error) => callbacks.current.onError(messageOf(error)));
            return;
          }
          term.write(`\x1b[31m${messageOf(caught)}\x1b[0m\r\n`);
          callbacks.current.onError(messageOf(caught));
          callbacks.current.onExit(terminalKey, null);
        }
      });

    return () => {
      disposed = true;
      fileLinks.dispose();
      window.clearTimeout(resizeTimer);
      window.clearTimeout(exitTimer);
      releaseOutput?.();
      releaseExit?.();
      if (idRef.current) {
        holdTerminalOutput(idRef.current, false);
        clearTerminalQueue(idRef.current);
      }
      stopResize();
      themeObserver.disconnect();
      host.removeEventListener("contextmenu", onContextMenu);
      host.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      input.dispose();
      if (idRef.current > 0) void closeTerminal(idRef.current);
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
      searchRef.current = null;
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalKey]);

  useEffect(() => {
    const apply = (metrics: TerminalMetrics) => {
      const term = termRef.current;
      const fit = fitRef.current;
      const host = hostRef.current;
      if (!term || !fit) return;
      term.options.fontSize = scaleByZoom(metrics.fontSize);
      term.options.lineHeight = metrics.lineHeight / 100;
      if (!host?.offsetParent) return;
      const proposed = measuredGrid(fit.proposeDimensions());
      if (!proposed || (proposed.rows === term.rows && proposed.cols === term.cols)) return;
      fit.fit();
      const size = measuredGrid(fit.proposeDimensions());
      if (idRef.current && size) {
        void resizeTerminal(idRef.current, size.rows, size.cols).catch(() => undefined);
      }
    };
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<TerminalMetrics>).detail;
      apply(detail ?? currentTerminalMetrics());
    };
    apply(currentTerminalMetrics());
    window.addEventListener(TERMINAL_METRICS_EVENT, onChange);
    return () => window.removeEventListener(TERMINAL_METRICS_EVENT, onChange);
  }, []);

  useEffect(() => {
    if (idRef.current > 0) {
      setTerminalVisible(idRef.current, visible);
    }
    const term = termRef.current;
    if (!term) return;
    term.options.cursorBlink = visible;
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
    } else if (webglRef.current) {
      const addon = webglRef.current;
      webglRef.current = null;
      try {
        addon.dispose();
      } catch {
        // Ignore disposal errors when hiding.
      }
    }
  }, [visible, terminalKey]);

  useEffect(() => {
    if (!visible) return;
    const frame = window.requestAnimationFrame(() => {
      const term = termRef.current;
      const fit = fitRef.current;
      const host = hostRef.current;
      if (!term || !fit || !host?.offsetParent) return;
      const proposed = measuredGrid(fit.proposeDimensions());
      if (!proposed || (proposed.rows === term.rows && proposed.cols === term.cols)) return;
      fit.fit();
      const size = measuredGrid(fit.proposeDimensions());
      if (idRef.current && size) void resizeTerminal(idRef.current, size.rows, size.cols).catch(() => undefined);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [visible]);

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
    const onClose = () => setFindOpen(false);
    window.addEventListener(CLOSE_TERMINAL_FIND, onClose);
    return () => window.removeEventListener(CLOSE_TERMINAL_FIND, onClose);
  }, []);

  useEffect(() => {
    const search = searchRef.current;
    if (!search) return;
    if (!findOpen || !findQuery) {
      search.clearDecorations();
      setFindCount(0);
      setFindIndex(-1);
      return;
    }
    search.findNext(findQuery, { ...terminalSearchOptions(findCase), incremental: true });
  }, [findOpen, findQuery, findCase]);

  return (
    <div
      id={`terminal-host-${terminalKey}`}
      onPointerDown={(event) => {
        onActivate?.();
        if (event.target === event.currentTarget) termRef.current?.focus();
      }}
      style={visible ? style : undefined}
      className={visible ? cn("relative flex min-h-0 min-w-0 flex-1 overflow-hidden py-1 pl-2", highlighted && "terminal-pane-active", dropHighlight && "ring-1 ring-sky-500 ring-inset") : "hidden"}
    >
      {visible && findOpen ? (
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
