import { Code2, Folder, FolderOpen, Keyboard, Link2, Monitor, Moon, Palette, RotateCcw, Save, Search, Sun, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { COLOR_MODE_OPTIONS, THEMES, normalizeTheme, publishAppearance, readAppearance } from "@/lib/appearance";
import { patchAppSettings } from "@/lib/git-client";
import { folderPathColor } from "@/lib/tree-style";
import { scaleByZoom, scaledPx, useZoomLevel } from "@/lib/zoom";
import { cn } from "@/lib/cn";
import { vaultName } from "@/lib/knowledge-recent";
import { DEFAULT_VAULT_SETTINGS, type VaultSettings } from "@/lib/knowledge-vault";
import { Dialog } from "../Dialogs/Dialog";
import { NumberInput } from "../NumberInput";
import { SettingsSwitch } from "../Settings/SettingsSwitch";
import { KnowledgeShortcuts, matchingShortcuts } from "./KnowledgeShortcuts";
import { knowledgeFonts, knowledgeSettingsSections, knowledgeSidebarMetrics, visibleKnowledgeSettings, type KnowledgeSetting, type KnowledgeSettingsSection } from "./knowledge-settings";

const icons = { vault: FolderOpen, appearance: Palette, shortcuts: Keyboard, editor: Code2, files: Folder, links: Link2, autosave: Save, recovery: RotateCcw };
const fieldClass = "h-8 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const buttonClass = "rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500";

type Props = {
  open: boolean;
  vaultPath: string;
  settings: VaultSettings;
  onChange: (settings: VaultSettings) => void;
  onOpenVault: () => void;
  onClose: () => void;
};

const modeIcons = { dark: Moon, light: Sun, system: Monitor };
const themeNames = THEMES.map(theme => theme.label).join(" ");
type Appearance = ReturnType<typeof readAppearance>;

function AppSettingRow({ field, appearance, onChange }: {
  field: Extract<KnowledgeSetting, { app: true }>;
  appearance: Appearance;
  onChange: (patch: Partial<Appearance>) => void;
}) {
  const id = "knowledge-settings-" + field.id;
  return (
    <div id={id} className="flex min-h-11 items-center justify-between gap-2 py-2 max-sm:flex-col max-sm:items-stretch">
      <label id={id + "-label"} htmlFor={field.key === "theme" ? id + "-input" : undefined} className="text-sm text-zinc-200">
        {field.label}
      </label>
      {field.key === "theme" ? (
        <div id={id + "-picker"} className="relative sm:w-60">
          <span id={id + "-swatch"} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-3 -translate-y-1/2 rounded-full bg-sky-400 ring-2 ring-zinc-700" />
          <select id={id + "-input"} className={cn(fieldClass, "w-full pl-8")} value={appearance.theme}
            onChange={event => onChange({ theme: normalizeTheme(event.target.value) })}>
            {THEMES.map(theme => <option id={id + "-" + theme.id} key={theme.id} value={theme.id}>{theme.label}</option>)}
          </select>
        </div>
      ) : (
        <div id={id + "-options"} role="radiogroup" aria-labelledby={id + "-label"} className="flex rounded-md border border-zinc-700 bg-zinc-950 p-0.5 sm:w-60">
          {COLOR_MODE_OPTIONS.map(mode => {
            const Icon = modeIcons[mode.id];
            return (
              <label id={id + "-" + mode.id} key={mode.id} title={mode.label}
                className={cn("relative flex h-7 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded text-xs has-focus-visible:outline-2 has-focus-visible:outline-sky-500",
                  appearance.colorMode === mode.id ? "bg-zinc-800 font-medium text-zinc-100" : "text-zinc-400 hover:text-zinc-100")}>
                <input id={id + "-" + mode.id + "-input"} className="sr-only" type="radio" name={id} value={mode.id}
                  checked={appearance.colorMode === mode.id} onChange={() => onChange({ colorMode: mode.id })} />
                <Icon id={id + "-" + mode.id + "-icon"} size={13} aria-hidden="true" />
                {mode.id === "system" ? "System" : mode.label}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AppearancePreview({ settings }: Pick<Props, "settings">) {
  const id = "knowledge-settings-preview";
  const zoom = useZoomLevel();
  const sidebar = knowledgeSidebarMetrics(settings);
  return (
    <div id={id} aria-hidden="true" style={{ fontFamily: knowledgeFonts[settings.fontFamily] }}
      className="mt-3 flex items-stretch overflow-hidden rounded-md border border-zinc-800 bg-zinc-950">
      <div id={id + "-files"} className="flex min-w-0 flex-1 flex-col justify-center border-r border-zinc-800 bg-chrome px-3 py-2 text-zinc-300"
        style={{ fontSize: scaledPx(settings.sidebarFontSize, zoom) }}>
        {["Projects", "Journal"].map(name => (
          <div id={id + "-" + name} key={name} className="flex items-center gap-1 leading-[1.2]"
            style={{ height: scaledPx(sidebar.rowHeight, zoom), color: settings.coloredFolders ? folderPathColor(name) : undefined }}>
            <Folder id={id + "-" + name + "-icon"} size={scaleByZoom(sidebar.iconSize, zoom)} className={cn("shrink-0", !settings.coloredFolders && "text-sky-300/80")} />
            <span id={id + "-" + name + "-name"} className="truncate">{name}</span>
          </div>
        ))}
      </div>
      <div id={id + "-pane"} className="flex min-w-0 flex-[1.5] flex-col">
        <div id={id + "-tabs"} className="flex items-center border-b border-zinc-800 px-1" style={{ height: `${settings.tabHeight / 16}rem` }}>
          <div id={id + "-tab"} className="flex min-w-0 items-center gap-1 rounded bg-zinc-800 pr-1 pl-2 leading-tight text-zinc-100"
            style={{ fontSize: `${settings.tabFontSize / 16}rem`, maxWidth: `${settings.tabMaxWidth / 16}rem`, height: `${Math.max(24, settings.tabHeight - 12) / 16}rem` }}>
            <span id={id + "-tab-title"} className="truncate">Weekend field notes.md</span>
            <X id={id + "-tab-close"} size={12} className="mx-1 shrink-0 text-zinc-400" />
          </div>
        </div>
        <div id={id + "-note"} className="flex flex-1 flex-col justify-center px-3 py-2" style={{ fontSize: scaledPx(settings.fontSize, zoom) }}>
          <strong id={id + "-title"} className="truncate font-semibold text-zinc-100">Field notes</strong>
          <span id={id + "-body"} className="truncate text-zinc-400">The trail follows the river.</span>
        </div>
      </div>
    </div>
  );
}

function SettingRow({ field, settings, onChange }: Pick<Props, "settings" | "onChange"> & { field: Exclude<KnowledgeSetting, { app: true } | { action: true }> }) {
  const id = "knowledge-settings-" + field.id;
  const wide = "folder" in field || "options" in field || "globs" in field;
  const inputId = wide ? id + "-input" : id;
  const rowHeight = field.key === "sidebarRowHeight" ? knowledgeSidebarMetrics(settings).rowHeight : undefined;
  const [folderDraft, setFolderDraft] = useState<string | null>(null);
  const update = (value: VaultSettings[typeof field.key]) => onChange({ ...settings, [field.key]: value });

  return (
    <div
      id={wide ? id : id + "-field"}
      className={cn("flex min-h-11 items-center justify-between gap-3 py-2", wide && "max-sm:flex-col max-sm:items-stretch max-sm:gap-1")}
    >
      <label id={id + "-label"} htmlFor={inputId} className="cursor-pointer text-sm text-zinc-200">{field.label}
        {("editorWidth" in field || ("min" in field && field.key !== "tabSize" && field.key !== "autoSaveDelay" && field.key !== "recoveryLimit")) &&
          <span id={id + "-unit"} className="ml-1 text-xs text-zinc-400">(px)</span>}
        {field.key === "fontSize" && <span id={id + "-hint"} className="block text-xs text-zinc-400">Live Preview and Reading</span>}
        {field.key === "splitMaxWidth" && <span id={id + "-hint"} className="block text-xs text-zinc-400">Both panes combined</span>}
        {rowHeight !== undefined && rowHeight > settings.sidebarRowHeight && (
          <span id={id + "-hint"} className="block text-xs text-zinc-400">
            Using {rowHeight} px to fit the current font.
          </span>
        )}
      </label>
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
      ) : field.key === "attachmentFolder" ? (
        <div id={id + "-editor"} className="min-w-0 sm:w-60">
          <input
            id={inputId}
            aria-describedby={id + "-hint"}
            value={folderDraft ?? settings.attachmentFolder}
            spellCheck={false}
            className={cn(fieldClass, "w-full")}
            onChange={event => {
              // Keep trailing slashes while typing a nested folder.
              setFolderDraft(event.target.value);
              update(event.target.value);
            }}
            onBlur={() => setFolderDraft(null)}
          />
          <p id={id + "-hint"} className="mt-1 text-xs text-zinc-400">Relative to this vault. Created on first paste.</p>
        </div>
      ) : "folder" in field ? (
        <input id={inputId} value={settings[field.key]} spellCheck={false} className={cn(fieldClass, "sm:w-60")} onChange={event => update(event.target.value)} />
      ) : "editorWidth" in field ? (
        <input
          id={inputId}
          inputMode="numeric"
          placeholder="Full width"
          title="Leave blank for full width"
          value={settings[field.key] ?? ""}
          className={cn(fieldClass, "w-24 text-right tabular-nums placeholder:text-zinc-400")}
          onChange={event => {
            const text = event.target.value.trim();
            if (!text) update(null);
            else if (/^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text))) update(Number(text));
          }}
        />
      ) : "min" in field ? (
        <NumberInput
          id={inputId}
          value={settings[field.key]}
          min={field.min}
          max={field.max}
          step={"step" in field ? field.step : 1}
          disabled={(field.key === "autoSaveDelay" && settings.autoSave !== "afterDelay") || (field.key === "recoveryLimit" && !settings.recoveryEnabled)}
          onChange={update}
          className={cn(fieldClass, "w-24 text-right tabular-nums")}
        />
      ) : (
        <SettingsSwitch id={inputId} checked={settings[field.key]} onChange={event => update(event.target.checked)} />
      )}
    </div>
  );
}

function KnowledgeSettingsForm({ vaultPath, settings, onChange, onOpenVault }: Omit<Props, "open" | "onClose">) {
  const [active, setActive] = useState<KnowledgeSettingsSection["id"]>(knowledgeSettingsSections[0].id);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const shortcuts = active === "shortcuts" || query.trim() ? matchingShortcuts(query, settings.shortcuts) : [];
  const sections = visibleKnowledgeSettings(active, query, themeNames, shortcuts.length > 0);
  const [appearance, setAppearance] = useState(readAppearance);
  const [appearanceError, setAppearanceError] = useState("");
  const [saving, setSaving] = useState(false);

  async function changeAppearance(patch: Partial<Appearance>) {
    if (saving) return;
    const next = { ...appearance, ...patch };
    setSaving(true);
    setAppearanceError("");
    setAppearance(publishAppearance(next.theme, next.colorMode));
    try {
      await patchAppSettings(patch);
    } catch (error) {
      setAppearance(publishAppearance(appearance.theme, appearance.colorMode));
      setAppearanceError("Couldn’t save app appearance. Try again. " + String(error));
    } finally {
      setSaving(false);
    }
  }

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
        <nav id="knowledge-settings-nav" aria-label="Knowledge settings" className="flex w-12 shrink-0 flex-col gap-1 overflow-y-auto border-r border-zinc-800 bg-zinc-950/60 p-2 sm:w-52">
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
                  "flex min-h-8 shrink-0 items-center gap-2 rounded-md px-2 py-1 text-left text-xs focus-visible:outline-2 focus-visible:outline-sky-500",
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
                <h3 id={id + "-heading"} className="mb-1 text-base font-medium text-zinc-100">{section.title}</h3>
                {section.id === "recovery" && (
                  <p id={id + "-scope"} className="mb-2 text-xs leading-5 text-zinc-400">
                    Each save keeps the previous version in this vault. Open a note and choose Recovery to preview or restore a snapshot. Turning this off keeps existing snapshots.
                  </p>
                )}
                {section.fields.some(field => "app" in field) && (
                  <p id={id + "-scope"} className="mb-1 text-xs text-zinc-400">Theme and color mode apply across ce-ade.</p>
                )}
                <div id={id + "-body"} className="divide-y divide-zinc-800">
                  {section.fields.map(field => field.key === "shortcuts" ? (
                    <KnowledgeShortcuts key={field.key} items={shortcuts} value={settings.shortcuts}
                      onChange={shortcuts => onChange({ ...settings, shortcuts })} />
                  ) : "action" in field ? (
                    <div id="knowledge-settings-current-vault" key={field.key}
                      className="flex flex-wrap items-center gap-3 py-3">
                      <div id="knowledge-settings-vault-details" className="min-w-0 flex-[1_1_14rem] select-text">
                        <p id="knowledge-settings-vault-name" className="text-sm font-medium wrap-anywhere text-zinc-100">
                          {vaultName(vaultPath)}
                        </p>
                        <p id="knowledge-settings-vault-path" className="mt-1 text-xs wrap-anywhere text-zinc-400">
                          {vaultPath}
                        </p>
                      </div>
                      <button id="knowledge-open-vault" type="button" onClick={onOpenVault}
                        className={cn(buttonClass, "inline-flex h-8 shrink-0 items-center gap-2 rounded-md border border-zinc-700 px-3 font-medium")}>
                        <FolderOpen id="knowledge-open-vault-icon" size={14} aria-hidden="true" />
                        <span id="knowledge-open-vault-label">{field.label}</span>
                      </button>
                    </div>
                  ) : "app" in field ? (
                    <AppSettingRow key={field.key} field={field} appearance={appearance} onChange={changeAppearance} />
                  ) : (
                    <div id={id + "-row-" + field.id} key={field.key}>
                      {!searching && "group" in field && (
                        <h4 id={id + "-group-" + field.id} className="pt-3 pb-1 text-xs font-medium text-zinc-400">{field.group}</h4>
                      )}
                      <SettingRow field={field} settings={settings} onChange={onChange} />
                    </div>
                  ))}
                </div>
                {section.id === "appearance" && !searching && <AppearancePreview settings={settings} />}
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

      {appearanceError && <p id="knowledge-settings-error" role="alert" className="px-4 py-2 text-xs wrap-anywhere text-red-400">{appearanceError}</p>}
      <div id="knowledge-settings-footer" className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-zinc-800 px-3 py-2">
        <button id="knowledge-settings-reset" type="button" className={buttonClass} onClick={() => onChange({ ...DEFAULT_VAULT_SETTINGS })}>
          Restore vault defaults
        </button>
        <p id="knowledge-settings-path" className="text-[11px] wrap-anywhere text-zinc-400">Vault settings save to .ce-ade-vault/settings.json</p>
      </div>
    </div>
  );
}

export function KnowledgeSettingsDialog({ open, vaultPath, settings, onChange, onOpenVault, onClose }: Props) {
  return (
    <Dialog
      id="knowledge-settings-dialog"
      title="Knowledge settings"
      open={open}
      onClose={onClose}
      panelClassName="h-[42rem] max-w-3xl"
      bodyClassName="overflow-hidden p-0"
      headerActions={(
        <button id="knowledge-settings-close" type="button" className={buttonClass} onClick={onClose}>Close</button>
      )}
    >
      <KnowledgeSettingsForm vaultPath={vaultPath} settings={settings} onChange={onChange} onOpenVault={onOpenVault} />
    </Dialog>
  );
}
