import { useSettings } from "@/lib/stores/settings";
import { backupSettingsNow, chatMaintenance, migrationStatus, patchAppSettings } from "@/lib/git-client";
import { fileManagerLabel } from "@/lib/changes";
import { cn } from "@/lib/cn";
import { FileJson, FolderOpen, FolderSearch, Keyboard, Loader2, RefreshCcw, Trash2 } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { Button } from "../Button";
import { indexIgnore, saveIndexIgnore } from "../../lib/workbench-client";
import { writeProjectsTreeView as updateTreeView } from "../SidePanels/ProjectsPanel/projects-tree-view";
import { useProjectsTreeView } from "../SidePanels/ProjectsPanel/useProjectsTreeView";
import { ChangedMark, useChangedClass } from "./setting-changed";

type AppSettingsProps = {
  busy: boolean;
  exePath: string;
  version: string;
  folder: string;
  /** Resolved local default when the folder is blank. */
  defaultFolder: string;
  warning: string | null;
  error: string | null;
  onFolderChange: (folder: string) => void;
  onFolderCommit: () => void;
  onBrowse: () => void;
  onClearFolder: () => void;
  onRevealExe: () => void;
  onOpenSettingsFile: (path: string) => void;
  onRevealFolder: (folder: string) => void;
  onCheckForUpdates: () => void;
  checkingUpdates: boolean;
  singleProjectOpen: boolean;
  savedFolder: string;
  pendingFolder: boolean;
  keybindingCount: number;
  onOpenShortcuts: () => void;
  onSingleProjectOpenChange: (singleProjectOpen: boolean) => void;
  onSubmit: () => void;
};

export const AppSettings = memo(function AppSettings({
  busy,
  exePath,
  version,
  folder,
  defaultFolder,
  warning,
  error,
  onFolderChange,
  onFolderCommit,
  onBrowse,
  onClearFolder,
  onRevealExe,
  onOpenSettingsFile,
  onRevealFolder,
  onCheckForUpdates,
  checkingUpdates,
  singleProjectOpen,
  savedFolder,
  pendingFolder,
  keybindingCount,
  onOpenShortcuts,
  onSingleProjectOpenChange,
  onSubmit,
}: AppSettingsProps) {
  const activeFolder = folder.trim() || defaultFolder;
  const settingsFile = settingsFilePath(activeFolder);
  const revealLabel = fileManagerLabel();
  const treeView = useProjectsTreeView();

  return (
    <>
      <form
        id="settings-panel-app"
        role="tabpanel"
        aria-labelledby="settings-tab-app"
        className="mt-4 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <p id="app-settings-intro" className="text-sm leading-5 text-zinc-400">
          Choose a local folder or a private folder synced between your computers.
        </p>

        <section id="app-settings-application" className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2">
          <span id="app-settings-exe-label" className="shrink-0 text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
            Application
          </span>
          <p id="app-settings-exe" className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200 select-all" title={exePath}>
            {exePath || "Looking up this application…"}
          </p>
          <Button
            id="app-settings-exe-reveal"
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            title={revealLabel}
            disabled={busy || exePath.length === 0}
            onClick={onRevealExe}
          >
            <FolderSearch id="app-settings-exe-reveal-icon" className="size-3.5" aria-hidden="true" />
          </Button>
          {version ? (
            <p id="app-settings-version" className="shrink-0 text-xs text-zinc-400 tabular-nums" title={`ce-ade ${version}`}>
              <span id="app-settings-version-label" className="text-zinc-500">
                Version{" "}
              </span>
              <span id="app-settings-version-value" className="text-zinc-200">
                {version}
              </span>
            </p>
          ) : null}
          <Button
            id="app-settings-check-updates"
            type="button"
            size="sm"
            variant="outline"
            className={cn("shrink-0", checkingUpdates && "disabled:opacity-100")}
            disabled={busy || checkingUpdates}
            aria-busy={checkingUpdates}
            onClick={onCheckForUpdates}
          >
            {checkingUpdates ? (
              <Loader2 id="app-settings-check-updates-spinner" className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCcw id="app-settings-check-updates-icon" className="size-3.5" aria-hidden="true" />
            )}
            <span id="app-settings-check-updates-label">{checkingUpdates ? "Checking…" : "Check for updates"}</span>
          </Button>
        </section>

        <SettingsSection
          id="app-settings-location"
          title="App Config"
          hint="Settings, themes, keybindings, skills, plugins and conversations share this folder. Workspace state and temporary files stay on this computer."
        >
          <div id="app-settings-folder-field" className={useChangedClass("app-settings-folder-field")}>
            <label id="app-settings-folder-label" htmlFor="app-settings-folder-input" className="mb-1 flex items-center text-xs font-medium text-zinc-400">
              <ChangedMark id="app-settings-folder-field" />
              Folder
            </label>
            <div id="app-settings-folder-row" className="flex items-center gap-2">
              <div id="app-settings-folder-input-wrap" className="relative min-w-0 flex-1">
                <input
                  id="app-settings-folder-input"
                  value={folder}
                  onChange={(event) => onFolderChange(event.target.value)}
                  onBlur={(event) => {
                    const next = event.relatedTarget;
                    if (next instanceof HTMLElement && (next.id === "app-settings-browse" || next.id === "app-settings-clear")) {
                      return;
                    }
                    onFolderCommit();
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  placeholder={defaultFolder || "~/.ce-ade"}
                  className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-36 pl-3 font-mono text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
                />
                <Button
                  id="app-settings-clear"
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="absolute top-1/2 right-1 -translate-y-1/2"
                  onClick={onClearFolder}
                  disabled={busy || folder.trim().length === 0}
                >
                  <Trash2 id="app-settings-clear-icon" className="size-3.5" aria-hidden="true" />
                  <span id="app-settings-clear-label">Reset to default</span>
                </Button>
              </div>
              <Button id="app-settings-browse" type="button" onClick={onBrowse} disabled={busy}>
                <FolderSearch id="app-settings-browse-icon" className="size-3.5" aria-hidden="true" />
                <span id="app-settings-browse-label">Browse</span>
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p id="app-settings-folder-file" className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-500" title={settingsFile || undefined}>
                {settingsFile ? `Settings file: ${settingsFile}` : "Settings file: ~/.ce-ade/ce-ade.json"}
              </p>
              <div className="flex shrink-0 items-center gap-1.5">
                {settingsFile ? (
                  <Button
                    id="app-settings-open-json"
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onOpenSettingsFile(settingsFile)}
                  >
                    <FileJson size={12} />
                    Open ce-ade.json
                  </Button>
                ) : null}
                {activeFolder ? (
                  <Button
                    id="app-settings-reveal-folder"
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => onRevealFolder(activeFolder)}
                  >
                    <FolderOpen size={12} />
                    Reveal folder
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
          <SettingsBackup
            key={activeFolder}
            folder={savedFolder}
            disabled={busy || pendingFolder || !savedFolder}
          />
        </SettingsSection>

        {warning ? (
          <p id="app-settings-warning" className="mt-3 text-sm text-amber-200" role="status">
            {warning}
          </p>
        ) : null}
        <MigrationNotice key={`migration-${activeFolder}`} />
        <SettingsSection id="app-settings-chat-history" title="AI Chat history">
          <HistoryMaintenance key={activeFolder} />
        </SettingsSection>
        <SettingsSection id="app-settings-projects" title="Projects">
          <div className="flex flex-col gap-3">
            <label
              id="app-settings-single-project-label"
              htmlFor="app-settings-single-project"
              className={`flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200 ${useChangedClass("app-settings-single-project-label")}`}
            >
              <ChangedMark id="app-settings-single-project-label" />
              <input
                id="app-settings-single-project"
                type="checkbox"
                checked={singleProjectOpen}
                disabled={busy}
                onChange={(event) => onSingleProjectOpenChange(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-sky-500"
              />
              <span id="app-settings-single-project-text">
                <span className="block text-sm text-zinc-100">Keep one project open at a time</span>
                <span className="block text-xs text-zinc-500">Opening a project in the Projects tree collapses the others.</span>
              </span>
            </label>

            <label
              id="app-settings-all-projects-label"
              htmlFor="app-settings-all-projects"
              className="flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200"
            >
              <input
                id="app-settings-all-projects"
                type="checkbox"
                checked={treeView.showAllProjects}
                disabled={busy}
                onChange={(event) => updateTreeView({ showAllProjects: event.target.checked })}
                className="mt-0.5 size-4 shrink-0 accent-sky-500"
              />
              <span>
                <span className="block text-sm text-zinc-100">Show "All Projects" folder</span>
                <span className="block text-xs text-zinc-500">Include a combined folder at the top when two or more projects are open.</span>
              </span>
            </label>

            <label
              id="app-settings-pinned-first-label"
              htmlFor="app-settings-pinned-first"
              className="flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200"
            >
              <input
                id="app-settings-pinned-first"
                type="checkbox"
                checked={treeView.pinnedFirst}
                disabled={busy}
                onChange={(event) => updateTreeView({ pinnedFirst: event.target.checked })}
                className="mt-0.5 size-4 shrink-0 accent-sky-500"
              />
              <span>
                <span className="block text-sm text-zinc-100">Pin favorite projects first</span>
                <span className="block text-xs text-zinc-500">Keep pinned projects at the top of the project sidebar.</span>
              </span>
            </label>

            <label
              id="app-settings-running-first-label"
              htmlFor="app-settings-running-first"
              className="flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200"
            >
              <input
                id="app-settings-running-first"
                type="checkbox"
                checked={treeView.runningFirst}
                disabled={busy}
                onChange={(event) => updateTreeView({ runningFirst: event.target.checked })}
                className="mt-0.5 size-4 shrink-0 accent-sky-500"
              />
              <span>
                <span className="block text-sm text-zinc-100">Show running chats first</span>
                <span className="block text-xs text-zinc-500">Sort active agent sessions ahead of idle chats.</span>
              </span>
            </label>

            <label
              id="app-settings-chat-details-label"
              htmlFor="app-settings-chat-details"
              className="flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200"
            >
              <input
                id="app-settings-chat-details"
                type="checkbox"
                checked={treeView.chatDetails}
                disabled={busy}
                onChange={(event) => updateTreeView({ chatDetails: event.target.checked })}
                className="mt-0.5 size-4 shrink-0 accent-sky-500"
              />
              <span>
                <span className="block text-sm text-zinc-100">Wrap long chat titles</span>
                <span className="block text-xs text-zinc-500">Display multi-line chat titles instead of truncating in the project tree.</span>
              </span>
            </label>
          </div>
        </SettingsSection>

        <SettingsSection
          id="app-settings-indexing"
          title="Indexing"
          hint="These gitignore-style rules exclude files and folders from the index and content search in every project. Use one pattern per line; # starts a comment and ! makes an exception. A project's .ce-ade/ignore/index.ignore can add rules or override these with ! exceptions."
        >
          <IndexIgnoreEditor folder={savedFolder} disabled={busy || pendingFolder} pendingFolder={pendingFolder} />
        </SettingsSection>

        <SettingsSection
          id="app-settings-shortcuts"
          title="Keyboard shortcuts"
          hint="Customize global and editor keybindings for commands, panels, and navigation."
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-zinc-400">
              {keybindingCount === 0
                ? "All shortcuts are currently using their built-in defaults."
                : `${keybindingCount} custom shortcut override${keybindingCount === 1 ? "" : "s"} active.`}
            </p>
            <Button id="app-settings-open-shortcuts" type="button" size="sm" variant="outline" onClick={onOpenShortcuts}>
              <Keyboard size={14} />
              Open Keyboard Shortcuts
            </Button>
          </div>
        </SettingsSection>
      </form>
      {error ? (
        <p id="app-settings-error" className="mt-3 text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
});

function SettingsBackup({ folder, disabled }: { folder: string; disabled: boolean }) {
  const devBuild = import.meta.env.DEV;
  const zone = useSettings(state => state.settings?.backupTimeZone ?? "UTC");
  const [zones] = useState(() => Intl.supportedValuesOf("timeZone"));
  const [savingZone, setSavingZone] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function saveZone(backupTimeZone: string) {
    setSavingZone(backupTimeZone);
    setMessage("");
    setError("");
    try {
      await patchAppSettings({ backupTimeZone });
      await useSettings.getState().load();
    } catch (caught) {
      setError(`Couldn’t save the backup time zone. ${String(caught)}`);
    } finally {
      setSavingZone(null);
    }
  }

  async function backup() {
    setRunning(true);
    setMessage("");
    setError("");
    try {
      const name = await backupSettingsNow({ settingsFolder: folder });
      setMessage(`Saved to .backups/${name}`);
    } catch (caught) {
      setError(`Backup failed. ${String(caught)}`);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div id="app-settings-backups" className="mt-3 space-y-2 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
      <div id="app-settings-backup-zone-row" className="flex flex-wrap items-center justify-between gap-2">
        <label id="app-settings-backup-zone-label" htmlFor="app-settings-backup-zone">Backup time zone</label>
        <select
          id="app-settings-backup-zone"
          className="min-w-0 max-w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100"
          value={savingZone ?? zone}
          disabled={disabled || running || savingZone !== null}
          onChange={event => void saveZone(event.target.value)}
        >
          <option id="app-settings-backup-zone-utc" value="UTC">UTC</option>
          {zone !== "UTC" && !zones.includes(zone) && (
            <option id="app-settings-backup-zone-saved" value={zone}>{zone}</option>
          )}
          {zones.map(name => (
            <option id={`app-settings-backup-zone-${name}`} key={name} value={name}>
              {name.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </div>
      <div id="app-settings-backup-row" className="flex items-center gap-3">
        <p id="app-settings-backup-description" className="flex-1">
          {devBuild
            ? "Settings backups are disabled in development builds."
            : "While running, ce-ade backs up settings hourly to .backups. It keeps hourly backups for 24 hours, daily backups through day 7, then weekly backups for up to 3 months from creation. Older automatic backups are deleted. Manual backups never expire. Snapshots exclude .git, .backups and links."}
        </p>
        <Button id="app-settings-backup-now" type="button" size="sm" variant="outline"
          disabled={devBuild || disabled || running || savingZone !== null} aria-busy={running} onClick={backup}>
          {running && <Loader2 id="app-settings-backup-spinner" className="size-3.5 animate-spin" aria-hidden="true" />}
          {running ? "Backing up…" : "Back up now"}
        </Button>
      </div>
      {message && <p id="app-settings-backup-result" role="status" className="break-all">{message}</p>}
      {error && <p id="app-settings-backup-error" role="alert" className="text-red-300">{error}</p>}
    </div>
  );
}

function IndexIgnoreEditor({ folder, disabled, pendingFolder }: { folder: string; disabled: boolean; pendingFolder: boolean }) {
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void indexIgnore()
      .then((rules) => {
        if (!active) return;
        setText(rules);
        setSavedText(rules);
      })
      .catch((caught) => {
        if (active) setError(String(caught));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [folder]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await saveIndexIgnore(text);
      setSavedText(text);
    } catch (caught) {
      setError(String(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div id="app-settings-indexing-editor">
      <label htmlFor="app-settings-indexing-rules" className="mb-1 block text-xs font-medium text-zinc-400">Ignore rules</label>
      <textarea
        id="app-settings-indexing-rules"
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={disabled || loading || saving}
        rows={7}
        spellCheck={false}
        placeholder={"build/\n*.log\n!important.log"}
        className="w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs leading-5 text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500 disabled:opacity-50"
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <p id="app-settings-indexing-file" className="min-w-0 truncate font-mono text-[11px] text-zinc-500">
          Index rules are stored on this computer.
        </p>
        <Button id="app-settings-indexing-save" type="button" size="sm" disabled={disabled || loading || saving || text === savedText} onClick={() => void save()}>
          {saving ? "Saving…" : "Save rules"}
        </Button>
      </div>
      {pendingFolder ? <p id="app-settings-indexing-disabled" className="mt-1 text-xs text-zinc-500">Save the settings folder before editing these rules.</p> : null}
      {error ? <p id="app-settings-indexing-error" role="alert" className="mt-2 text-xs text-red-400">{error}</p> : null}
    </div>
  );
}

function SettingsSection({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={id} className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <h3 id={`${id}-heading`} className="flex items-center text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
        <ChangedMark id={id} />
        {title}
      </h3>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-zinc-500">
          {hint}
        </p>
      ) : null}
      <div id={`${id}-body`} className="mt-3">
        {children}
      </div>
    </section>
  );
}

function settingsFilePath(folder: string) {
  return settingsChildPath(folder, "ce-ade.json");
}

function settingsChildPath(folder: string, name: string) {
  const trimmed = folder.trim().replace(/[\\/]+$/, "");
  if (!trimmed) {
    return "";
  }
  const separator = trimmed.includes("/") && !trimmed.includes("\\") ? "/" : "\\";
  return `${trimmed}${separator}${name}`;
}

function HistoryMaintenance() {
  const projects = useSettings(state => state.settings?.projects);
  const [days, setDays] = useState(0);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof chatMaintenance>>>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function run(review?: string, legacy?: string, projectId?: string) {
    setBusy(true);
    setPreview(undefined);
    try {
      const result = await chatMaintenance(days, review, legacy, projectId);
      setMessage(review ? "Removed " + result.expired + " chats." : legacy ? "Project linked." : "History checked.");
      if (!review) setPreview(result);
    } catch (error) {
      setMessage(String(error));
    } finally { setBusy(false); }
  }
  return <details id="history-maintenance" className="text-xs text-zinc-300">
    <summary id="history-maintenance-title" className="cursor-pointer">Recover and clean up AI Chat history</summary>
    <p id="history-retention-info" className="my-2">Keep all chats by default. Cleanup deletes older AI chats across all synced devices. Agent transcripts are separate.</p>
    <select id="history-age" aria-label="AI Chat cleanup age" disabled={busy} className="mr-2 rounded bg-zinc-900 p-1" value={days}
      onChange={e => { setDays(Number(e.target.value)); setPreview(undefined); setMessage(""); }}>
      <option id="history-keep" value="0">Keep all</option>
      {[30,90,180,365].map(n => <option id={"history-age-" + n} key={n} value={n}>Older than {n} days</option>)}
    </select>
    <Button id="history-preview" type="button" disabled={busy} onClick={() => void run()}>Scan and preview</Button>
    {preview && preview.expired > 0 && <Button id="history-prune" type="button" disabled={busy} onClick={() => void run(preview.review)}>Delete {preview.expired} old chats</Button>}
    <p id="history-maintenance-message" role="status" className="mt-2">{message}</p>
    {preview?.legacy.map((path,i) => <label id={"legacy-path-" + i} key={path} className="mt-2 block break-all">
      Link chats from {path}
      <select id={"legacy-choice-" + i} defaultValue="" disabled={busy} className="ml-2 rounded bg-zinc-900 p-1"
        onChange={e => { if (e.target.value) void run(undefined,path,e.target.value); }}>
        <option id={"legacy-none-" + i} value="">Choose project</option>
        {projects?.filter(p => p.localPath).map(p => <option id={"legacy-" + i + "-" + p.id} key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>)}
  </details>;
}

function MigrationNotice() {
  const [notice, setNotice] = useState<Awaited<ReturnType<typeof migrationStatus>>>();
  const [error, setError] = useState("");
  const load = (choice?: string) => {
    setError("");
    void migrationStatus(choice, notice?.token).then(setNotice, reason => setError(String(reason)));
  };
  useEffect(() => { load(); }, []);
  if (!notice?.message && !error) return null;
  return <div id="app-config-migration" role="alert" className="my-2 space-y-2 break-all text-sm">
    <p id="app-config-warning">{error || notice?.message}</p>
    {notice?.token && !error && <div id="app-config-decisions" className="flex gap-2">
      <Button id="app-config-keep" type="button" onClick={() => load("keep")}>Keep destination</Button>
      <Button id="app-config-use" type="button" onClick={() => load("incoming")}>Use incoming and back up destination</Button>
      {notice.both && <Button id="app-config-both" type="button" onClick={() => load("both")}>Keep both</Button>}
    </div>}
    <Button id="app-config-retry" type="button" onClick={() => load()}>Retry migration</Button>
  </div>;
}
