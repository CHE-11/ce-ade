import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { closeSecurityTerminal, openSecurityTerminal, resizeSecurityTerminal, writeSecurityTerminal } from "../../lib/git-client";
import { terminalKeyAction } from "../../lib/terminal-keys";
import { messageOf } from "../../lib/tree";

type TerminalChunk = {
  id: number;
  data: string;
};

type SecurityTerminalProps = {
  path: string | null;
  onReady: (ready: boolean) => void;
  onError: (message: string) => void;
};

function decodeChunk(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function SecurityTerminalSession({ path, onReady, onError }: { path: string; onReady: (ready: boolean) => void; onError: (message: string) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  onReadyRef.current = onReady;
  onErrorRef.current = onError;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "Cascadia Mono, Cascadia Code, Consolas, monospace",
      fontSize: 13,
      scrollback: 5000,
      theme: {
        background: "#09090b",
        foreground: "#e4e4e7",
        cursor: "#e4e4e7",
        selectionBackground: "#3f3f46",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();
    const pendingOutput: TerminalChunk[] = [];
    const pendingInput: string[] = [];
    let generation = 0;
    let opened = false;
    let disposed = false;
    const writeChunk = (chunk: TerminalChunk) => {
      if (chunk.id === generation) {
        term.write(decodeChunk(chunk.data));
      }
    };
    const unlistenPromise = listen<TerminalChunk>("terminal-data", (event) => {
      if (!opened) {
        pendingOutput.push(event.payload);
        return;
      }
      writeChunk(event.payload);
    });
    const pasteClipboard = () => {
      void navigator.clipboard
        .readText()
        .then((text) => {
          if (!disposed && text) {
            term.paste(text);
          }
        })
        .catch((caught: unknown) => {
          if (!disposed) {
            onErrorRef.current(messageOf(caught));
          }
        });
    };
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") {
        return true;
      }
      const action = terminalKeyAction({
        ctrl: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
        shift: event.shiftKey,
        code: event.code,
        hasSelection: term.hasSelection(),
      });
      if (action === "copy") {
        const selection = term.getSelection();
        if (selection) {
          void navigator.clipboard.writeText(selection).catch((caught: unknown) => {
            if (!disposed) {
              onErrorRef.current(messageOf(caught));
            }
          });
        }
        return false;
      }
      if (action === "paste") {
        pasteClipboard();
        return false;
      }
      return true;
    });
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      pasteClipboard();
    };
    host.addEventListener("contextmenu", onContextMenu);
    const input = term.onData((data) => {
      if (!opened) {
        pendingInput.push(data);
        return;
      }
      void writeSecurityTerminal(data);
    });
    const resize = () => {
      fit.fit();
      const dimensions = fit.proposeDimensions();
      if (opened && dimensions && dimensions.rows > 0 && dimensions.cols > 0) {
        void resizeSecurityTerminal(dimensions.rows, dimensions.cols);
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    const dimensions = fit.proposeDimensions();
    void openSecurityTerminal(path, dimensions?.rows ?? 24, dimensions?.cols ?? 80)
      .then((session) => {
        if (disposed) {
          void closeSecurityTerminal(session.generation);
          return;
        }
        generation = session.generation;
        opened = true;
        for (const chunk of pendingOutput) {
          writeChunk(chunk);
        }
        pendingOutput.length = 0;
        const queued = pendingInput.join("");
        pendingInput.length = 0;
        if (queued) {
          void writeSecurityTerminal(queued);
        }
        resize();
        term.focus();
        onReadyRef.current(true);
      })
      .catch((caught) => {
        if (!disposed) {
          onErrorRef.current(messageOf(caught));
        }
      });
    return () => {
      disposed = true;
      opened = false;
      onReadyRef.current(false);
      observer.disconnect();
      host.removeEventListener("contextmenu", onContextMenu);
      input.dispose();
      void unlistenPromise.then((unlisten) => unlisten());
      const closing = generation;
      term.dispose();
      if (closing > 0) {
        void closeSecurityTerminal(closing);
      }
    };
  }, [path]);

  return (
    <section id="security-terminal" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <p id="security-terminal-hint" className="border-b border-zinc-800 px-3 py-1 text-[11px] text-zinc-500">
        Ctrl+C copies a selection. Ctrl+V pastes.
      </p>
      <div id="security-terminal-host" ref={hostRef} className="min-h-0 flex-1 overflow-hidden px-2 py-2" />
    </section>
  );
}

export function SecurityTerminal({ path, onReady, onError }: SecurityTerminalProps) {
  useEffect(() => {
    if (!path) {
      onReady(false);
    }
  }, [path, onReady]);

  if (!path) {
    return (
      <section id="security-terminal" className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-zinc-950">
        <p id="security-terminal-empty" className="text-sm text-zinc-500">
          Select a repository to open a terminal.
        </p>
      </section>
    );
  }

  return <SecurityTerminalSession key={path} path={path} onReady={onReady} onError={onError} />;
}
