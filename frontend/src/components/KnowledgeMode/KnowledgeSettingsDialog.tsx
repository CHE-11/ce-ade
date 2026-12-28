import { Code2, Folder, Link2, Palette, Save, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { DEFAULT_VAULT_SETTINGS, type VaultSettings } from "@/lib/knowledge-vault";
import { Dialog } from "../Dialogs/Dialog";
import { NumberInput } from "../NumberInput";
import { SettingsSwitch } from "../Settings/SettingsSwitch";
import { knowledgeSettingsSections, visibleKnowledgeSettings, type KnowledgeSetting, type KnowledgeSettingsSection } from "./knowledge-settings";

const icons = { appearance: Palette, editor: Code2, files: Folder, links: Link2, autosave: Save };
const fieldClass = "h-8 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const buttonClass = "rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500";

type Props = {
  open: boolean;
  settings: VaultSettings;
  onChange: (settings: VaultSettings) => void;
  onClose: () => void;
};

function SettingRow({ field, settings, onChange }: Pick<Props, "settings" | "onChange"> & { field: KnowledgeSetting }) {
  const id = "knowledge-settings-" + field.id;
  const wide = "folder" in field || "options" in field || "globs" in field;
  const inputId = wide ? id + "-input" : id;
  const update = (value: VaultSettings[typeof field.key]) => onChange({ ...settings, [field.key]: value });

  return (
    <div
      id={wide ? id : id + "-field"}
      className={cn("flex min-h-11 items-center justify-between gap-3 py-2", wide && "max-sm:flex-col max-sm:items-stretch max-sm:gap-1")}
    >
      <label id={id + "-label"} htmlFor={inputId} className="cursor-pointer text-sm text-zinc-200">{field.label}</label>
      {"options" in field ? (
        <select id={inputId} value={settings[field.key]} className={cn(fieldClass, "sm:w-60")} onChange={event => update(event.target.value)}>
          {field.options.map(option => (
            <option id={"knowledge-settings-" + option.id} key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      ) : "globs" in field ? (
        <div id={id + "-editor"} className="min-w-0 sm:w-60">
          <textarea
            id={inputId}
            aria-describedby={id + "-hint"}
            rows={3}
            value={settings[field.key]}
            onChange={event => update(event.target.value)}
            spellCheck={false}
            className={cn(fieldClass, "block h-auto min-h-16 w-full resize-y py-1.5 font-mono text-xs")}
          />
          <p id={id + "-hint"} className="mt-1 text-xs text-zinc-400">
            One glob per line. Use *.tmp for file names or drafts/** for a folder. Toggle visibility in the explorer.
          </p>
        </div>
      ) : "folder" in field ? (
        <input id={inputId} value={settings[field.key]} spellCheck={false} className={cn(fieldClass, "sm:w-60")} onChange={event => update(event.target.value)} />
      ) : "min" in field ? (
        <NumberInput
          id={inputId}
          value={settings[field.key]}
          min={field.min}
          max={field.max}
          step={"step" in field ? field.step : 1}
          disabled={field.key === "autoSaveDelay" && settings.autoSave !== "afterDelay"}
          onChange={update}
          className={cn(fieldClass, "w-24")}
        />
      ) : (
        <SettingsSwitch id={inputId} checked={settings[field.key]} onChange={event => update(event.target.checked)} />
      )}
    </div>
  );
}

function KnowledgeSettingsForm({ settings, onChange }: Pick<Props, "settings" | "onChange">) {
  const [active, setActive] = useState<KnowledgeSettingsSection["id"]>("appearance");
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const sections = visibleKnowledgeSettings(active, query);
  const searching = !!query.trim();

  useEffect(() => {
    const previous = document.activeElement;
    search.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (results.current) results.current.scrollTop = 0;
  }, [active, query]);

  function clearSearch() {
    setQuery("");
    search.current?.focus();
  }

  return (
    <div id="knowledge-settings-form" data-find-owner="" className="flex h-full flex-col">
      <div id="knowledge-settings-toolbar" className="shrink-0 border-b border-zinc-800 bg-zinc-950/40 px-3 py-2">
        <div id="knowledge-settings-search-field" className="relative">
          <Search id="knowledge-settings-search-icon" size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
          <input
            id="knowledge-settings-search"
            ref={search}
            data-find-input=""
            aria-label="Search knowledge settings"
            placeholder="Search settings…"
            spellCheck={false}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            }}
            className={cn(fieldClass, "w-full pr-16 pl-8 placeholder:text-zinc-500")}
          />
          {query ? (
            <button
              id="knowledge-settings-search-clear"
              type="button"
              title="Clear search"
              aria-label="Clear search"
              onClick={clearSearch}
              className={cn(buttonClass, "absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center p-0")}
            >
              <X id="knowledge-settings-search-clear-icon" size={14} />
            </button>
          ) : (
            <kbd id="knowledge-settings-search-shortcut" className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 sm:inline">Ctrl+F</kbd>
          )}
        </div>
      </div>

      <div id="knowledge-settings-content" className="flex min-h-0 flex-1">
        <nav id="knowledge-settings-nav" aria-label="Knowledge settings" className="flex w-12 shrink-0 flex-col gap-1 overflow-y-auto border-r border-zinc-800 bg-zinc-950/60 p-2 sm:w-44">
          {knowledgeSettingsSections.map(({ id, title }) => {
            const Icon = icons[id];
            const selected = !searching && active === id;
            return (
              <button
                id={"knowledge-settings-tab-" + id}
                key={id}
                type="button"
                title={title}
                aria-label={title}
                aria-current={selected ? "page" : undefined}
                onClick={() => {
                  setActive(id);
                  setQuery("");
                }}
                className={cn(
                  "flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-sky-500",
                  selected ? "bg-sky-500/15 font-medium text-zinc-100 ring-1 ring-sky-500/30" : "text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100",
                )}
              >
                <Icon id={"knowledge-settings-icon-" + id} size={14} className={cn("shrink-0", selected ? "text-sky-400" : "text-zinc-500")} />
                <span id={"knowledge-settings-tab-label-" + id} className="hidden sm:inline">{title}</span>
              </button>
            );
          })}
        </nav>

        <div id="knowledge-settings-results" ref={results} className="min-w-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5">
          {sections.map(section => {
            const id = "knowledge-settings-" + section.id;
            return (
              <section id={id} key={id} aria-labelledby={id + "-heading"}>
                <h3 id={id + "-heading"} className="mb-1 text-sm font-medium text-zinc-100">{section.title}</h3>
                <div id={id + "-body"} className="divide-y divide-zinc-800">
                  {section.fields.map(field => <SettingRow key={field.key} field={field} settings={settings} onChange={onChange} />)}
                </div>
              </section>
            );
          })}
          {!sections.length && (
            <div id="knowledge-settings-empty" className="flex h-full flex-col items-center justify-center gap-2">
              <p id="knowledge-settings-no-matches" role="status" className="text-sm text-zinc-400">No matching settings</p>
              <button id="knowledge-settings-clear-filter" type="button" onClick={clearSearch} className={buttonClass}>Clear search</button>
            </div>
          )}
        </div>
      </div>

      <div id="knowledge-settings-footer" className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-zinc-800 px-3 py-2">
        <button id="knowledge-settings-reset" type="button" className={buttonClass} onClick={() => onChange({ ...DEFAULT_VAULT_SETTINGS })}>
          Restore all defaults
        </button>
        <p id="knowledge-settings-path" className="text-[11px] text-zinc-500">Saved in .ce-ade-vault/settings.json</p>
      </div>
    </div>
  );
}

export function KnowledgeSettingsDialog({ open, settings, onChange, onClose }: Props) {
  return (
    <Dialog
      id="knowledge-settings-dialog"
      title="Knowledge settings"
      open={open}
      onClose={onClose}
      panelClassName="h-[32rem] max-w-3xl"
      bodyClassName="overflow-hidden p-0"
      headerActions={(
        <button id="knowledge-settings-close" type="button" className={buttonClass} onClick={onClose}>Close</button>
      )}
    >
      <KnowledgeSettingsForm settings={settings} onChange={onChange} />
    </Dialog>
  );
}
