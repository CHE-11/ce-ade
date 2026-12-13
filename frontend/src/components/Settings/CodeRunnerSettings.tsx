import { Plus, Trash2 } from "lucide-react";
import { memo, useState, type FormEvent } from "react";
import { acceptedExtensionKey, acceptedLanguageKey, type CodeRunnerSettings as CodeRunnerSettingsData } from "../../lib/code-runner";

type CodeRunnerSettingsProps = {
  busy: boolean;
  value: CodeRunnerSettingsData;
  error: string | null;
  /** When set, the settings search owns filtering and this tab's own filter box stays hidden. */
  externalFilter?: string;
  onChange: (value: CodeRunnerSettingsData) => void;
  onReset: () => void;
  onSubmit: () => void;
};

export function codeRunnerRowId(sectionId: string, key: string) {
  const slug = key
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return `${sectionId}-row-${slug || "item"}`;
}

const inputClass =
  "h-8 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

function fieldId(prefix: string, key: string) {
  const slug = key
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return `${prefix}-${slug || "item"}`;
}

function sortedEntries(map: Record<string, string>) {
  return Object.entries(map).sort(([left], [right]) => left.localeCompare(right));
}

/** Commands used by the editor's Run button. A blank command skips that language or extension. */
export const CodeRunnerSettings = memo(function CodeRunnerSettings({ busy, value, error, externalFilter, onChange, onReset, onSubmit }: CodeRunnerSettingsProps) {
  const [query, setQuery] = useState("");
  const needle = (externalFilter ?? query).trim().toLowerCase();
  const languages = sortedEntries(value.executorMap).filter(([key, command]) => matches(needle, key, command));
  const extensions = sortedEntries(value.executorMapByFileExtension).filter(([key, command]) => matches(needle, key, command));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form id="settings-panel-runner" role="tabpanel" aria-labelledby="settings-tab-runner" className="mt-4 flex flex-col gap-3" onSubmit={submit}>
      <p id="code-runner-intro" className="text-sm leading-5 text-zinc-300">
        The command for each language is what Run sends to the terminal. The first word is the program. Use <code id="code-runner-placeholder-file" className="font-mono text-zinc-200">$fileName</code>,{" "}
        <code id="code-runner-placeholder-stem" className="font-mono text-zinc-200">$fileNameWithoutExt</code>,{" "}
        <code id="code-runner-placeholder-full" className="font-mono text-zinc-200">$fullFileName</code>,{" "}
        <code id="code-runner-placeholder-dir" className="font-mono text-zinc-200">$dir</code>, or{" "}
        <code id="code-runner-placeholder-root" className="font-mono text-zinc-200">$workspaceRoot</code>. A command with none of these gets the file path added at the end.
      </p>

      {externalFilter === undefined ? (
        <div id="code-runner-filter-field">
          <label id="code-runner-filter-label" htmlFor="code-runner-filter" className="mb-1 block text-xs text-zinc-400">
            Filter
          </label>
          <input
            id="code-runner-filter"
            value={query}
            disabled={busy}
            spellCheck={false}
            placeholder="Language, extension, or command"
            onChange={(event) => setQuery(event.target.value)}
            className={`${inputClass} w-full`}
          />
        </div>
      ) : null}

      <CommandSection
        id="code-runner-languages"
        title="Languages"
        hint="Used when the open file's language matches. A blank command skips that language."
        entries={languages}
        keyWidth="w-40"
        addLabel="Language"
        addPlaceholder="language"
        accept={acceptedLanguageKey}
        busy={busy}
        onCommand={(key, command) => onChange({ ...value, executorMap: { ...value.executorMap, [key]: command } })}
        onRemove={(key) => onChange({ ...value, executorMap: without(value.executorMap, key) })}
        onAdd={(key, command) => onChange({ ...value, executorMap: { ...value.executorMap, [key]: command } })}
      />

      <CommandSection
        id="code-runner-extensions"
        title="File extensions"
        hint="Used when the language has no command. Include the dot, for example .kt."
        entries={extensions}
        keyWidth="w-24"
        addLabel="Extension"
        addPlaceholder=".ext"
        accept={acceptedExtensionKey}
        busy={busy}
        onCommand={(key, command) => onChange({ ...value, executorMapByFileExtension: { ...value.executorMapByFileExtension, [key]: command } })}
        onRemove={(key) => onChange({ ...value, executorMapByFileExtension: without(value.executorMapByFileExtension, key) })}
        onAdd={(key, command) => onChange({ ...value, executorMapByFileExtension: { ...value.executorMapByFileExtension, [key]: command } })}
      />

      <div id="code-runner-footer" className="flex items-center justify-between">
        <button id="code-runner-reset" type="button" disabled={busy} onClick={onReset} className="text-xs text-zinc-500 hover:text-zinc-200 disabled:opacity-50">
          Restore defaults
        </button>
      </div>
      {error ? (
        <p id="code-runner-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
});

function matches(needle: string, key: string, command: string) {
  if (!needle) return true;
  return key.toLowerCase().includes(needle) || command.toLowerCase().includes(needle);
}

function without(map: Record<string, string>, key: string) {
  const next = { ...map };
  delete next[key];
  return next;
}

function CommandSection({
  id,
  title,
  hint,
  entries,
  keyWidth,
  addLabel,
  addPlaceholder,
  accept,
  busy,
  onCommand,
  onRemove,
  onAdd,
}: {
  id: string;
  title: string;
  hint: string;
  entries: [string, string][];
  keyWidth: string;
  addLabel: string;
  addPlaceholder: string;
  accept: (value: string) => string;
  busy: boolean;
  onCommand: (key: string, command: string) => void;
  onRemove: (key: string) => void;
  onAdd: (key: string, command: string) => void;
}) {
  const [draftKey, setDraftKey] = useState("");
  const [draftCommand, setDraftCommand] = useState("");
  const [addError, setAddError] = useState("");

  const add = () => {
    const key = accept(draftKey);
    if (!key) {
      setAddError(`Enter a ${addLabel.toLowerCase()} such as ${addPlaceholder}.`);
      return;
    }
    onAdd(key, draftCommand.trim());
    setDraftKey("");
    setDraftCommand("");
    setAddError("");
  };

  return (
    <section id={id} className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <h3 id={`${id}-heading`} className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
        {title}
      </h3>
      <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-zinc-500">
        {hint}
      </p>
      <div id={`${id}-rows`} className="mt-3 flex flex-col gap-1.5">
        {entries.length === 0 ? (
          <p id={`${id}-empty`} className="text-xs text-zinc-500">
            Nothing matches.
          </p>
        ) : (
          entries.map(([key, command]) => (
            <div id={codeRunnerRowId(id, key)} key={key} className="flex items-center gap-2">
              <span id={fieldId(`${id}-key`, key)} title={key} className={`${keyWidth} shrink-0 truncate font-mono text-xs text-zinc-300`}>
                {key}
              </span>
              <input
                id={fieldId(`${id}-command`, key)}
                value={command}
                disabled={busy}
                spellCheck={false}
                aria-label={`Command for ${key}`}
                onChange={(event) => onCommand(key, event.target.value)}
                className={`${inputClass} flex-1`}
              />
              <button
                id={fieldId(`${id}-remove`, key)}
                type="button"
                title={`Remove ${key}`}
                aria-label={`Remove ${key}`}
                disabled={busy}
                onClick={() => onRemove(key)}
                className="flex size-8 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
              >
                <Trash2 id={fieldId(`${id}-remove-icon`, key)} size={14} />
              </button>
            </div>
          ))
        )}
      </div>
      <div id={`${id}-add`} className="mt-3 flex items-center gap-2">
        <input
          id={`${id}-add-key`}
          value={draftKey}
          disabled={busy}
          spellCheck={false}
          aria-label={addLabel}
          placeholder={addPlaceholder}
          onChange={(event) => {
            setDraftKey(event.target.value);
            setAddError("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          className={`${inputClass} ${keyWidth} shrink-0`}
        />
        <input
          id={`${id}-add-command`}
          value={draftCommand}
          disabled={busy}
          spellCheck={false}
          aria-label={`Command for a new ${addLabel.toLowerCase()}`}
          placeholder="command"
          onChange={(event) => setDraftCommand(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          className={`${inputClass} flex-1`}
        />
        <button
          id={`${id}-add-button`}
          type="button"
          disabled={busy}
          onClick={add}
          className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-zinc-700 px-2 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
        >
          <Plus id={`${id}-add-icon`} size={14} />
          Add
        </button>
      </div>
      {addError ? (
        <p id={`${id}-add-error`} className="mt-1 text-xs text-red-400" role="alert">
          {addError}
        </p>
      ) : null}
    </section>
  );
}
