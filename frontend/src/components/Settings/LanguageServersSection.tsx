import { SettingsSwitch } from "./SettingsSwitch";
import { useEffect, useState } from "react";
import sqlServers from "../../../../types/sql-servers.json";
import { Check, Copy, Plus, RotateCw, Trash2 } from "lucide-react";
import type { LanguageServerConfig, LspDetection } from "../../../../types/git";
import { cn } from "@/lib/cn";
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

const windows = /win/i.test(navigator.platform);
const mac = /mac/i.test(navigator.platform);
const npmInstall = windows ? "npm.cmd install -g" : "npm install -g";
const installCommands = new Map([
  ["typescript-language-server", `${npmInstall} typescript-language-server typescript`],
  ["pyright-langserver", `${npmInstall} pyright`],
  ["rust-analyzer", "rustup component add rust-analyzer"],
  ["gopls", "go install golang.org/x/tools/gopls@latest"],
  ["clangd", windows ? "winget install --id LLVM.clangd --exact" : mac ? "brew install llvm" : "sudo apt install clangd"],
]);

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

const extracted = `${npmInstall} vscode-langservers-extracted`;
type Preset = { label: string; languages: string; command: string; install: string; id?: string };
const sqlIds = new Set(sqlServers.map(server => server.id));
const presets: Preset[] = [
  ...sqlServers.map(server => ({
    id: server.id, label: server.label, languages: joinList(server.languages), command: joinCommand(server.command),
    install: "pipx install sqlfluff\ncargo install sqlfluff-lsp",
  })),
  { label: "CSS / SCSS / Less", languages: "css, scss, less", command: "vscode-css-language-server --stdio", install: extracted },
  { label: "HTML", languages: "html", command: "vscode-html-language-server --stdio", install: extracted },
  { label: "JSON", languages: "json", command: "vscode-json-language-server --stdio", install: extracted },
  { label: "YAML", languages: "yaml", command: "yaml-language-server --stdio", install: `${npmInstall} yaml-language-server` },
  { label: "Bash", languages: "shell", command: "bash-language-server start", install: `${npmInstall} bash-language-server` },
  { label: "Lua", languages: "lua", command: "lua-language-server", install: windows ? "scoop install lua-language-server" : "brew install lua-language-server" },
  { label: "Ruby", languages: "ruby", command: "ruby-lsp", install: "gem install ruby-lsp" },
  { label: "PHP (Intelephense)", languages: "php", command: "intelephense --stdio", install: `${npmInstall} intelephense` },
];

for (const preset of presets) {
  installCommands.set(splitCommand(preset.command)[0], preset.install);
}

function InstallCommand({ id, command }: { id: string; command: string }) {
  const [status, setStatus] = useState<"Copy" | "Copied" | "Copy failed">("Copy");
  useEffect(() => {
    if (status === "Copy") return;
    const timer = window.setTimeout(() => setStatus("Copy"), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed");
    }
  }

  return (
    <div id={id} className="mt-2 text-xs text-zinc-400">
      Install in a terminal
      {command.startsWith("sudo apt") && " (Debian / Ubuntu)"}
      {command.startsWith("pipx ") && " (requires pipx and Cargo)"}
      <div id={id + "-row"} className="mt-1 flex items-center gap-2 rounded bg-zinc-800 px-2 py-1">
        <code id={id + "-command"} className="min-w-0 flex-1 font-mono break-all whitespace-pre-wrap text-zinc-200 select-all">{command}</code>
        <button id={id + "-copy"} type="button" title="Copy install command" onClick={copy}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-zinc-300 hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-sky-400">
          {status === "Copied" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          <span aria-live="polite">{status}</span>
        </button>
      </div>
      {status === "Copy failed" && <p role="alert">Select the command and press {mac ? "⌘C" : "Ctrl+C"}.</p>}
      {command === "brew install llvm" && <p>Set Command to the full path from <code>brew --prefix llvm</code> followed by <code>/bin/clangd</code>.</p>}
    </div>
  );
}

const fields = [
  ["label", "Server name", "My language server", "Choose a name for the settings list."],
  ["command", "Command", "program --stdio", "Include arguments for stdio. Use double quotes around paths with spaces."],
  ["languages", "Language IDs", "css, scss, less", "Separate Monaco IDs with commas. JSX uses javascript and TSX uses typescript."],
] as const;

function AddServer({ busy, servers, onServersChange }: Pick<Props, "busy" | "servers" | "onServersChange">) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Omit<Preset, "install">>();
  function selectPreset(preset: Preset) {
    const existing = servers.find(server => server.id === preset.id);
    setDraft(existing ? {
      id: existing.id, label: existing.label, command: joinCommand(existing.command), languages: joinList(existing.languages),
    } : preset);
  }
  function close(focusId = "editor-settings-lsp-add") {
    setOpen(false);
    setDraft(undefined);
    setQuery("");
    requestAnimationFrame(() => document.getElementById(focusId)?.focus());
  }
  const button = "rounded-md px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50";
  if (!open) return (
    <button id="editor-settings-lsp-add" type="button" disabled={busy} onClick={() => setOpen(true)}
      className={cn(button, "mt-2 flex items-center gap-1.5")}>
      <Plus id="editor-settings-lsp-add-icon" className="size-3.5" />
      Add server
    </button>
  );

  const matches = presets.filter(p =>
    [p.label, p.languages, p.command].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const command = splitCommand(draft?.command ?? "");
  const languages = [...new Set(splitList(draft?.languages ?? ""))];
  const existing = servers.find(server => server.id === draft?.id);
  const conflicts = languages.filter(id => servers.some(s => s.id !== existing?.id && s.enabled && s.languages.includes(id)));
  const hint = installCommands.get(command[0]);
  const problem = !draft?.label.trim() ? "Enter a server name."
    : !command[0]?.trim() ? "Enter a command."
    : draft.command.split('"').length % 2 === 0 ? "Close the double quote in the command."
    : !languages.length ? "Enter at least one language ID."
    : languages.some(id => id.startsWith(".")) ? "Use language IDs such as python instead of file extensions."
    : servers.some(s => s.id !== existing?.id && joinCommand(s.command) === joinCommand(command) && languages.every(id => s.languages.includes(id)))
      ? "This command is already configured for these languages." : "";

  return (
    <form id="lsp-picker" className="mt-3 space-y-3 rounded-md border border-zinc-700 bg-zinc-900 p-3 text-xs text-zinc-400"
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
      onSubmit={event => {
        event.preventDefault();
        if (!draft) {
          if (matches.length === 1) selectPreset(matches[0]);
          return;
        }
        if (busy || problem) return;
        const id = draft.id ?? newServerId(servers);
        const entry = { id, label: draft.label.trim(), command, languages, enabled: true };
        onServersChange(existing ? servers.map(s => s.id === id ? entry : s) : [...servers, entry]);
        close(`editor-settings-lsp-${id}-${draft.id ? "command" : "label"}`);
      }}>
      <div id="lsp-picker-heading" className="flex items-center justify-between">
        <h4 id="lsp-picker-title" className="text-sm font-medium text-zinc-100">Add language server</h4>
        <button id="lsp-picker-cancel" type="button" className={button} onClick={() => close()}>Cancel</button>
      </div>
      {!draft ? (
        <div id="lsp-preset-picker" key="picker" className="space-y-2">
          <input id="lsp-preset-search" type="search" autoFocus aria-label="Search server presets"
            placeholder="Search by language or command" className={cn(inputClass, "w-full")}
            value={query} onChange={event => setQuery(event.target.value)} />
          <div id="lsp-preset-results" className="max-h-56 overflow-y-auto">
            {matches.map(p => {
              const id = "lsp-preset-" + (p.id ?? p.languages.split(",")[0]);
              return (
                <button id={id} key={id} type="button" onClick={() => selectPreset(p)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-2 rounded px-2 py-2 text-left hover:bg-zinc-800 focus-visible:bg-zinc-800">
                  <span id={id + "-name"} className="text-zinc-200">{p.label}</span>
                  <code id={id + "-command"} className="text-[11px]">{p.command}</code>
                </button>
              );
            })}
            {!matches.length && <p id="lsp-no-presets" className="p-2">No matching presets. Try a custom command below.</p>}
          </div>
          <button id="lsp-custom" type="button" className={cn(button, "text-sky-400")}
            onClick={() => setDraft({ label: "", command: "", languages: "" })}>Configure a custom server</button>
        </div>
      ) : (
        <div id="lsp-server-draft" key="draft" className="space-y-3">
          {existing && <p id="lsp-draft-existing">This updates the existing {existing.label} entry. SQLFluff provides dialect-specific diagnostics for .sql files.</p>}
          {fields.map(([key, title, placeholder, help]) => (
            <div id={`lsp-draft-field-${key}`} key={key}>
              <label id={`lsp-draft-label-${key}`} htmlFor={`lsp-draft-${key}`} className="mb-1 block text-zinc-200">{title}</label>
              <input id={`lsp-draft-${key}`} autoFocus={key === "label"} spellCheck={false} placeholder={placeholder}
                maxLength={key === "label" ? 80 : undefined} disabled={busy} value={draft[key]}
                aria-describedby={`lsp-draft-help-${key}`} className={cn(inputClass, "w-full", key !== "label" && "font-mono text-xs")}
                onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
              <p id={`lsp-draft-help-${key}`} className="mt-1 leading-4">{help}</p>
            </div>
          ))}
          {hint && <InstallCommand key={hint} id="lsp-draft-install" command={hint} />}
          {!!conflicts.length && <p id="lsp-draft-conflicts" className="text-amber-400">Multiple servers cover {conflicts.join(", ")}. The first enabled server in the list takes priority.</p>}
          <div id="lsp-draft-actions" className="flex flex-wrap items-center gap-2">
            <button id="lsp-draft-back" type="button" className={button} onClick={() => setDraft(undefined)}>Back</button>
            <span id="lsp-draft-problem" aria-live="polite" className="flex-1">{problem}</span>
            <button id="lsp-draft-add" type="submit" disabled={busy || !!problem}
              className="rounded-md bg-sky-400 px-3 py-1.5 font-medium text-zinc-950 hover:bg-sky-300 disabled:opacity-40">
              {existing ? existing.enabled ? "Update server" : "Enable server" : "Add server"}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

/** Language servers the editor starts for each project, with whether each program can be found. */
export function LanguageServersSection({ busy, enabled, servers, onEnabledChange, onServersChange }: Props) {
  const project = useEditor((state) => state.project);
  const statuses = useLsp((state) => state.servers);
  const [detections, setDetections] = useState<Record<string, LspDetection>>({});
  const programs = [...new Set(servers.map((server) => server.command[0] ?? "").filter(Boolean))];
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
            {" "}After installing a server, make sure it’s on PATH and restart ce-ade.
          </p>
        </div>
        <label id="editor-settings-lsp-enabled-label" htmlFor="editor-settings-lsp-enabled" className={cn("flex shrink-0 cursor-pointer items-center gap-2 text-sm text-zinc-200", useChangedClass("editor-settings-lsp-enabled-label"))}>
          <ChangedMark id="editor-settings-lsp-enabled-label" />
          <SettingsSwitch
            id="editor-settings-lsp-enabled"
            checked={enabled}
            disabled={busy}
            onChange={(event) => onEnabledChange(event.target.checked)}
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
          const sql = sqlIds.has(server.id);
          const priority = sql && server.enabled && server.languages.includes("sql")
            ? servers.slice(0, index).find(s => s.enabled && s.languages.includes("sql")) : undefined;
          const hint = installCommands.get(program);
          const rowId = `editor-settings-lsp-${server.id}`;
          return (
            <div id={rowId} key={server.id} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2.5">
              <div id={`${rowId}-top`} className="flex items-center gap-2">
                <SettingsSwitch
                  id={`${rowId}-enabled`}
                  checked={server.enabled}
                  disabled={busy || !enabled}
                  onChange={(event) => update(index, { enabled: event.target.checked })}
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
                    onClick={() => void import("@/lib/lsp/manager").then(({ restartServers }) => restartServers(project, server.id))}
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
              {priority && <p id={`${rowId}-priority`} className="mt-2 text-xs text-amber-400">{priority.label} takes priority for .sql files.</p>}
              {detection && !detection.found && hint && (!sql || server.enabled) ? (
                <InstallCommand key={hint} id={`${rowId}-install`} command={hint} />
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

      <AddServer busy={busy} servers={servers} onServersChange={onServersChange} />
    </section>
  );
}
