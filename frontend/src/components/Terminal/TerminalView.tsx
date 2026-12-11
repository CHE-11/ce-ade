import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { holdTerminalOutput, startTerminalOutput, subscribeTerminalOutput } from "../../lib/terminal-output";
import { useEffect, useRef, type CSSProperties } from "react";
import type { TaskEnvVar, TerminalExit } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { cssColor } from "../../lib/monaco/theme";
import { terminalKeyAction } from "../../lib/terminal-keys";
import { TERMINAL_METRICS_EVENT, currentTerminalMetrics, type TerminalMetrics } from "../../lib/terminal-metrics";
import { scaleByZoom } from "../../lib/zoom";
import { messageOf } from "../../lib/tree";
import { closeTerminal, openTerminal, resizeTerminal, writeTerminal } from "../../lib/workbench-client";

/** Fit reports NaN while the host is hidden. `??` leaves NaN in place, and the command then receives null. */
function measuredGrid(size: { rows: number; cols: number } | undefined) {
  if (!size || !Number.isFinite(size.rows) || !Number.isFinite(size.cols) || size.rows < 1 || size.cols < 1) return null;
  return { rows: Math.floor(size.rows), cols: Math.floor(size.cols) };
}

export function terminalTheme(): ITheme {
  return {
    background: cssColor("--app-zinc-950", "#09090b"),
    foreground: cssColor("--app-zinc-200", "#e4e4e7"),
    cursor: cssColor("--app-zinc-200", "#e4e4e7"),
    cursorAccent: cssColor("--app-zinc-950", "#09090b"),
    selectionBackground: cssColor("--app-zinc-700", "#3f3f46"),
  };
}

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
/** Output kept for matching a ready pattern that spans chunks. */
const READY_WINDOW = 4096;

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
  /** Shell command to run instead of leaving an interactive prompt. */
  command?: string;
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
  onActivate?: () => void;
  onOpened: (key: string, id: number, shell: string) => void;
  onExit: (key: string, code: number | null) => void;
  onReady?: (key: string) => void;
  onError: (message: string) => void;
};

/** One shell session. It stays mounted while hidden so the process and scrollback survive tab switches. */
export function TerminalView({
  terminalKey,
  cwd,
  command,
  env,
  readyPattern,
  visible,
  focusNonce,
  clearNonce,
  style,
  highlighted = false,
  onActivate,
  onOpened,
  onExit,
  onReady,
  onError,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const idRef = useRef(0);
  const callbacks = useRef({ onOpened, onExit, onReady, onError });
  callbacks.current = { onOpened, onExit, onReady, onError };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const metrics = currentTerminalMetrics();
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'SF Mono', Menlo, monospace",
      fontSize: scaleByZoom(metrics.fontSize),
      lineHeight: metrics.lineHeight / 100,
      scrollback: 10000,
      allowProposedApi: true,
      theme: terminalTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    let opened = false;
    let disposed = false;
    const pendingInput: string[] = [];
    const matcher = readyMatcher(readyPattern);
    const decoder = new TextDecoder();
    let recent = "";
    let ready = false;
    let selecting = false;
    let resizeTimer = 0;
    let fitted = { rows: 0, cols: 0 };
    let releaseOutput: (() => void) | null = null;

    const write = (bytes: Uint8Array) => {
      term.write(bytes);
      if (!matcher || ready) return;
      recent = (recent + decoder.decode(bytes, { stream: true }).replace(ANSI_PATTERN, "")).slice(-READY_WINDOW);
      if (matcher.test(recent)) {
        ready = true;
        recent = "";
        callbacks.current.onReady?.(terminalKey);
      }
    };

    const attachOutput = (id: number) => {
      releaseOutput?.();
      releaseOutput = subscribeTerminalOutput(id, (bytes) => write(bytes));
    };
    const unlistenExit = listen<TerminalExit>("terminal-exit", (event) => {
      if (event.payload.id !== idRef.current || disposed) return;
      const code = event.payload.code ?? null;
      term.write(code != null && code !== 0 ? `\r\n\x1b[2m[The process exited with code ${code}.]\x1b[0m\r\n` : "\r\n\x1b[2m[The process exited.]\x1b[0m\r\n");
      callbacks.current.onExit(terminalKey, code);
    });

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
    const observer = new ResizeObserver(resize);
    observer.observe(host.parentElement ?? host);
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
    void Promise.all([startTerminalOutput(), unlistenExit])
      .then(() => {
        if (disposed) return null;
        const size = measuredGrid(fit.proposeDimensions());
        return openTerminal(cwd, size?.rows ?? 24, size?.cols ?? 100, null, command || null, env ?? null);
      })
      .then((info) => {
        if (!info) return;
        if (disposed) {
          void closeTerminal(info.id);
          return;
        }
        if (info.windowsBuild != null) term.options.windowsPty = { backend: "conpty", buildNumber: info.windowsBuild };
        idRef.current = info.id;
        opened = true;
        attachOutput(info.id);
        const queued = pendingInput.join("");
        pendingInput.length = 0;
        if (queued) void writeTerminal(info.id, queued);
        callbacks.current.onOpened(terminalKey, info.id, info.shell);
        resize();
      })
      .catch((caught) => {
        if (!disposed) {
          term.write(`\x1b[31m${messageOf(caught)}\x1b[0m\r\n`);
          callbacks.current.onError(messageOf(caught));
          callbacks.current.onExit(terminalKey, null);
        }
      });

    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      releaseOutput?.();
      if (idRef.current) holdTerminalOutput(idRef.current, false);
      observer.disconnect();
      themeObserver.disconnect();
      host.removeEventListener("contextmenu", onContextMenu);
      host.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      input.dispose();
      void unlistenExit.then((stop) => stop());
      if (idRef.current > 0) void closeTerminal(idRef.current);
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

  return (
    <div
      id={`terminal-host-${terminalKey}`}
      onPointerDown={(event) => {
        onActivate?.();
        if (event.target === event.currentTarget) termRef.current?.focus();
      }}
      style={visible ? style : undefined}
      className={visible ? cn("flex min-h-0 min-w-0 flex-1 overflow-hidden py-1 pl-2", highlighted && "terminal-pane-active") : "hidden"}
    >
      <div id={`terminal-grid-${terminalKey}`} ref={hostRef} className="h-full min-h-0 min-w-0 flex-1" />
    </div>
  );
}
