import { useEffect, useState } from "react";
import { Plus, RotateCw, Trash2 } from "lucide-react";
import type { LanguageServerConfig, LspDetection } from "../../../../types/git";
import { cn } from "@/lib/cn";
import { restartServers } from "@/lib/lsp/manager";
import { useEditor } from "@/lib/stores/editor";
import { lspKey, useLsp, type LspState } from "@/lib/stores/lsp";
import { DEFAULT_LANGUAGE_SERVERS } from "@/lib/stores/settings";
import { lspDetect } from "@/lib/workbench-client";
import { ChangedMark, useChangedClass } from "./setting-changed";

type Props = {
  busy: boolean;
  enabled: boolean;
  servers: LanguageServerConfig[];
  onEnabledChange: (enabled: boolean) => void;
  onServersChange: (servers: LanguageServerConfig[]) => void;
};

const INSTALL_HINTS: Record<string, string> = {
  typescript: "pnpm add -g typescript-language-server typescript",
  python: "pnpm add -g pyright",
  rust: "rustup component add rust-analyzer",
  go: "go install golang.org/x/tools/gopls@latest",
  clangd: "Install LLVM (winget install LLVM.LLVM, brew install llvm)",
};

const STATE_LABELS: Record<LspState, string> = {
  starting: "Starting",
  ready: "Running",
  notFound: "Not found",
  crashed: "Crashed",
  error: "Failed",
  stopped: "Stopped",
};

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const labelClass = "mb-1 block text-xs text-zinc-400";

const BUILT_IN = new Set(DEFAULT_LANGUAGE_SERVERS.map((server) => server.id));

/** Splits a command line on spaces. Double quotes keep a part with spaces together. */
export function splitCommand(text: string) {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;
  for (const character of text) {
    if (character === '"') {
      quoted = !quoted;
      started = true;
    } else if (/\s/.test(character) && !quoted) {
      if (started) parts.push(current);
      current = "";
      started = false;
    } else {
      current += character;
      started = true;
    }
  }
  if (started) parts.push(current);
  return parts;
}

export function joinCommand(parts: string[]) {
  return parts.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");
}

function splitList(text: string) {
  return text
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** A text field that keeps what the user typed while the parsed value goes to the draft. */
function ParsedInput({
  id,
  value,
  format,
  parse,
  disabled,
  placeholder,
  onChange,
}: {
  id: string;
  value: string[];
  format: (value: string[]) => string;
  parse: (text: string) => string[];
  disabled: boolean;
  placeholder?: string;
  onChange: (value: string[]) => void;
}) {
  const [text, setText] = useState(() => format(value));
  useEffect(() => {
    setText((current) => (JSON.stringify(parse(current)) === JSON.stringify(value) ? current : format(value)));
  }, [value, format, parse]);
  return (
    <input
      id={id}
      value={text}
      disabled={disabled}
      spellCheck={false}
      placeholder={placeholder}
      onChange={(event) => {
        setText(event.target.value);
        onChange(parse(event.target.value));
      }}
      className={`${inputClass} font-mono text-xs`}
    />
  );
}

const joinList = (value: string[]) => value.join(", ");

function newServerId(servers: LanguageServerConfig[]) {
  let index = 1;
  while (servers.some((server) => server.id === `custom-${index}`)) index += 1;
  return `custom-${index}`;
}

/** Language servers the editor starts for each project, with whether each program can be found. */
export function LanguageServersSection({ busy, enabled, servers, onEnabledChange, onServersChange }: Props) {
  const project = useEditor((state) => state.project);
  const statuses = useLsp((state) => state.servers);
  const [detections, setDetections] = useState<Record<string, LspDetection>>({});
  const programs = servers.map((server) => server.command[0] ?? "").filter(Boolean);
  const programsKey = programs.join("\u0000");

  useEffect(() => {
    if (!programsKey) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void lspDetect(programsKey.split("\u0000"))
        .then((found) => {
          if (!cancelled) setDetections(Object.fromEntries(found.map((item) => [item.program, item])));
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [programsKey]);

  const update = (index: number, patch: Partial<LanguageServerConfig>) => {
    onServersChange(servers.map((server, at) => (at === index ? { ...server, ...patch } : server)));
  };

  return (
    <section id="editor-settings-lsp" className={cn("rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3", useChangedClass("editor-settings-lsp"))}>
      <div id="editor-settings-lsp-header" className="flex items-start justify-between gap-3">
        <div id="editor-settings-lsp-titles">
          <h3 id="editor-settings-lsp-heading" className="flex items-center text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
            <ChangedMark id="editor-settings-lsp" />
            Language servers
          </h3>
          <p id="editor-settings-lsp-hint" className="mt-1 text-xs leading-5 text-zinc-500">
            Completions, hovers, go to definition, rename and errors come from these programs. Each runs once per project, in the project folder, when a matching file opens.
          </p>
        </div>
        <label id="editor-settings-lsp-enabled-label" htmlFor="editor-settings-lsp-enabled" className={cn("flex shrink-0 cursor-pointer items-center gap-2 text-sm text-zinc-200", useChangedClass("editor-settings-lsp-enabled-label"))}>
          <ChangedMark id="editor-settings-lsp-enabled-label" />
          <input
            id="editor-settings-lsp-enabled"
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => onEnabledChange(event.target.checked)}
            className="size-4 accent-sky-500"
          />
          On
        </label>
      </div>

      <div id="editor-settings-lsp-list" className={cn("mt-3 flex flex-col gap-2", !enabled && "opacity-60")}>
        {servers.map((server, index) => {
          const program = server.command[0] ?? "";
          const detection = program ? detections[program] : undefined;
          const live = project ? statuses[lspKey(project, server.id)] : undefined;
          const builtIn = BUILT_IN.has(server.id);
          const rowId = `editor-settings-lsp-${server.id}`;
          return (
            <div id={rowId} key={server.id} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
              <div id={`${rowId}-top`} className="flex items-center gap-2">
                <input
                  id={`${rowId}-enabled`}
                  type="checkbox"
                  checked={server.enabled}
                  disabled={busy || !enabled}
                  onChange={(event) => update(index, { enabled: event.target.checked })}
                  className="size-4 accent-sky-500"
                  aria-label={`Use ${server.label}`}
                />
                {builtIn ? (
                  <span id={`${rowId}-label`} className="text-sm font-medium text-zinc-100">
                    {server.label}
                  </span>
                ) : (
                  <input
                    id={`${rowId}-label`}
                    value={server.label}
                    disabled={busy}
                    onChange={(event) => update(index, { label: event.target.value })}
                    className="h-7 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-sm font-medium text-zinc-100 outline-none hover:border-zinc-700 focus:border-sky-500"
                  />
                )}
                <span id={`${rowId}-spacer`} className="flex-1" />
                {live && live.state !== "stopped" ? (
                  <span
                    id={`${rowId}-state`}
                    title={live.message ?? undefined}
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[11px]",
                      live.state === "ready" && "bg-emerald-950 text-emerald-400",
                      live.state === "starting" && "bg-sky-950 text-sky-400",
                      (live.state === "crashed" || live.state === "error" || live.state === "notFound") && "bg-red-950 text-red-400",
                    )}
                  >
                    {STATE_LABELS[live.state]}
                  </span>
                ) : null}
                {detection ? (
                  <span
                    id={`${rowId}-found`}
                    title={detection.path ?? undefined}
                    className={cn("text-[11px]", detection.found ? "text-emerald-400" : "text-amber-300")}
                  >
                    {detection.found ? "Installed" : "Not installed"}
                  </span>
                ) : null}
                {project ? (
                  <button
                    id={`${rowId}-restart`}
                    type="button"
                    disabled={busy || !enabled || !server.enabled}
                    title="Restart for this project"
                    onClick={() => void restartServers(project, server.id)}
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
                  >
                    <RotateCw id={`${rowId}-restart-icon`} className="size-3.5" />
                  </button>
                ) : null}
                {!builtIn ? (
                  <button
                    id={`${rowId}-remove`}
                    type="button"
                    disabled={busy}
                    title="Remove"
                    onClick={() => onServersChange(servers.filter((_, at) => at !== index))}
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-red-400 disabled:opacity-40"
                  >
                    <Trash2 id={`${rowId}-remove-icon`} className="size-3.5" />
                  </button>
                ) : null}
              </div>
              <div id={`${rowId}-fields`} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[2fr_1fr]">
                <div id={`${rowId}-command-field`}>
                  <label id={`${rowId}-command-label`} htmlFor={`${rowId}-command`} className={labelClass}>
                    Command
                  </label>
                  <ParsedInput
                    id={`${rowId}-command`}
                    value={server.command}
                    format={joinCommand}
                    parse={splitCommand}
                    disabled={busy}
                    placeholder="program --stdio"
                    onChange={(command) => update(index, { command })}
                  />
                </div>
                <div id={`${rowId}-languages-field`}>
                  <label id={`${rowId}-languages-label`} htmlFor={`${rowId}-languages`} className={labelClass}>
                    Languages
                  </label>
                  <ParsedInput
                    id={`${rowId}-languages`}
                    value={server.languages}
                    format={joinList}
                    parse={splitList}
                    disabled={busy}
                    placeholder="python, lua"
                    onChange={(languages) => update(index, { languages })}
                  />
                </div>
              </div>
              {detection && !detection.found && INSTALL_HINTS[server.id] ? (
                <p id={`${rowId}-install`} className="mt-1.5 text-[11px] text-zinc-500">
                  Install with <code id={`${rowId}-install-command`} className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-zinc-300">{INSTALL_HINTS[server.id]}</code>, then restart it here.
                </p>
              ) : null}
              {live && (live.state === "crashed" || live.state === "error") && live.message ? (
                <p id={`${rowId}-message`} className="mt-1.5 text-[11px] text-red-400">
                  {live.message}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      <button
        id="editor-settings-lsp-add"
        type="button"
        disabled={busy}
        onClick={() => onServersChange([...servers, { id: newServerId(servers), label: "New server", languages: [], command: [], enabled: true }])}
        className="mt-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
      >
        <Plus id="editor-settings-lsp-add-icon" className="size-3.5" />
        Add server
      </button>
    </section>
  );
}
