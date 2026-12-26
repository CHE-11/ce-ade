import { useContext } from "react";
import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { SettingsActions } from "@/lib/settings-window";
import { SettingsSwitch } from "./SettingsSwitch";
import { useSettings } from "@/lib/stores/settings";
import { openGithubUrl, backupSettingsNow, migrationStatus, patchAppSettings, transcriptSettings } from "@/lib/git-client";
import { fileManagerLabel } from "@/lib/changes";
import { pickedFolderPath } from "@/lib/tree";
import type { UpdateCheck } from "../../lib/use-app-update";
import { ExternalLink, FileJson, FolderOpen, FolderSearch, Keyboard, Loader2, RefreshCcw, Trash2 } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { Button } from "../Button";
import { indexIgnore, saveIndexIgnore } from "../../lib/workbench-client";
import { writeProjectsTreeView as updateTreeView } from "../Panels/ProjectsPanel/projects-tree-view";
import { useProjectsTreeView } from "../Panels/ProjectsPanel/useProjectsTreeView";
import { ChangedMark, useChangedClass } from "./setting-changed";
import { TimeZoneCombobox } from "./TimeZoneCombobox";

type AppSettingsProps = {
  busy: boolean;
  exePath: string;
  lastCheck: UpdateCheck | null;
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
  lastCheck,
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
  const [releaseNotesError, setReleaseNotesError] = useState("");
  const versionLabel = version.trim().replace(/^v/i, "");
  const openReleaseNotes = async () => {
    setReleaseNotesError("");
    try {
      await openGithubUrl("https://github.com/CHE-11/ce-ade/releases");
    } catch (error) {
      setReleaseNotesError(String(error));
    }
  };
  const settingsFile = settingsFilePath(activeFolder);
  const revealLabel = fileManagerLabel();
  const send = useContext(SettingsActions);
  const treeView = useProjectsTreeView();
  const [backupBusy, setBackupBusy] = useState(false);
  const [savingZone, setSavingZone] = useState<string | null>(null);
  const zone = useSettings(state => state.settings?.backupTimeZone ?? "UTC");
  const [zoneError, setZoneError] = useState("");
  const savedDefaultProjectsFolder = useSettings(state => state.settings?.defaultProjectsFolder ?? "");
  const [defaultProjectsFolder, setDefaultProjectsFolder] = useState(savedDefaultProjectsFolder);
  const [savingDefaultProjectsFolder, setSavingDefaultProjectsFolder] = useState(false);
  const [defaultProjectsFolderError, setDefaultProjectsFolderError] = useState("");

  useEffect(() => {
    setDefaultProjectsFolder(savedDefaultProjectsFolder);
  }, [savedDefaultProjectsFolder]);

  async function saveDefaultProjectsFolder(nextFolder: string) {
    const trimmed = nextFolder.trim();
    if (trimmed === savedDefaultProjectsFolder.trim()) {
      setDefaultProjectsFolder(savedDefaultProjectsFolder);
      setDefaultProjectsFolderError("");
      return;
    }
    setSavingDefaultProjectsFolder(true);
    setDefaultProjectsFolderError("");
    try {
      await patchAppSettings({ defaultProjectsFolder: trimmed });
      await useSettings.getState().load();
    } catch (caught) {
      setDefaultProjectsFolderError(`Couldn’t save the default new project folder. ${String(caught)}`);
    } finally {
      setSavingDefaultProjectsFolder(false);
    }
  }

  async function browseDefaultProjectsFolder() {
    setDefaultProjectsFolderError("");
    try {
      const picked = await openFolder({
        directory: true,
        multiple: false,
        title: "Choose default new project folder",
        defaultPath: defaultProjectsFolder.trim() || undefined,
      });
      const path = pickedFolderPath(picked);
      if (path) {
        setDefaultProjectsFolder(path);
        await saveDefaultProjectsFolder(path);
      }
    } catch (caught) {
      setDefaultProjectsFolderError(String(caught));
    }
  }

  async function saveZone(backupTimeZone: string) {
    setSavingZone(backupTimeZone);
    setZoneError("");
    try {
      await patchAppSettings({ backupTimeZone });
      await useSettings.getState().load();
    } catch (caught) {
      setZoneError(`Couldn’t save the time zone. ${String(caught)}`);
    } finally {
      setSavingZone(null);
    }
  }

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

        <p id="app-settings-connect" className="text-sm text-zinc-400">
          To set up mobile chat,{" "}
          <button
            id="app-settings-open-connect"
            type="button"
            className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
            onClick={() => send({ kind: "connect" })}
          >
            open the Connect panel
          </button>.
        </p>
        <SettingsSection id="app-settings-application" title="Application">
          <div id="app-settings-application-fields" className="flex flex-col gap-4">
            <div id="app-settings-version-block" className="flex flex-wrap items-center justify-between gap-4">
              <div id="app-settings-version-copy" className="min-w-0 flex-1 basis-48">
                <p id="app-settings-version-label" className="text-xs font-medium text-zinc-400">
                  App version
                </p>
                <div id="app-settings-version-row" className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <p id="app-settings-version" className="font-mono text-sm leading-5 text-zinc-200 tabular-nums">
                    {versionLabel ? `v${versionLabel}` : "Unavailable"}
                  </p>
                  <Button
                    id="app-settings-release-notes"
                    type="button"
                    variant="link"
                    size="xs"
                    className="shrink-0"
                    disabled={busy}
                    title="Open release notes on GitHub"
                    onClick={() => void openReleaseNotes()}
                  >
                    <span id="app-settings-release-notes-label">Release notes</span>
                    <ExternalLink id="app-settings-release-notes-icon" className="size-3" aria-hidden="true" />
                  </Button>
                </div>
                {releaseNotesError ? (
                  <p id="app-settings-release-notes-error" className="mt-1 text-xs leading-5 text-amber-300">
                    {releaseNotesError}
                  </p>
                ) : null}
                {lastCheck && (
                  <p id="app-settings-update-status" role="status" className="mt-1 flex flex-wrap items-center gap-1.5 text-xs leading-5 text-zinc-500">
                    Last checked {lastCheck.at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                    <span aria-hidden="true">·</span>
                    <span title={lastCheck.error} className={lastCheck.error ? "text-amber-300" : lastCheck.available ? "text-sky-400" : "text-emerald-300"}>
                      {lastCheck.error ? "Check failed" : lastCheck.available ? "Update available" : "Up to date"}
                    </span>
                  </p>
                )}
              </div>
              <Button
                id="app-settings-check-updates"
                type="button"
                size="sm"
                variant="outline"
                className={checkingUpdates ? "shrink-0 disabled:opacity-100" : "shrink-0"}
                disabled={busy || checkingUpdates}
                aria-busy={checkingUpdates}
                onClick={onCheckForUpdates}
              >
                {checkingUpdates ? (
                  <Loader2 id="app-settings-check-updates-spinner" className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCcw id="app-settings-check-updates-icon" className="size-3.5" aria-hidden="true" />
                )}
                <span id="app-settings-check-updates-label">{checkingUpdates ? "Checking…" : "Check for updates"}</span>
              </Button>
            </div>

            <div id="app-settings-exe-block">
              <p id="app-settings-exe-label" className="mb-1.5 text-xs font-medium text-zinc-400">
                Install location
              </p>
              <div id="app-settings-exe-row" className="flex min-w-0 items-center gap-2">
                <p
                  id="app-settings-exe"
                  className="min-w-0 flex-1 truncate rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs leading-5 text-zinc-200 select-all"
                  title={exePath}
                >
                  {exePath || "Looking up this application…"}
                </p>
                <Button
                  id="app-settings-exe-reveal"
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  aria-label={revealLabel}
                  title={revealLabel}
                  disabled={busy || exePath.length === 0}
                  onClick={onRevealExe}
                >
                  <FolderSearch id="app-settings-exe-reveal-icon" className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        </SettingsSection>

        <SettingsSection
          id="app-settings-location"
          title="App Config"
          hint="This folder stores settings, themes, keybindings, skills, plugins and any chats you choose to sync."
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
          <TranscriptPreference key={`autosave-${savedFolder}`} folder={savedFolder} disabled={busy || pendingFolder} />
          <SettingsBackup
            key={activeFolder}
            folder={savedFolder}
            disabled={busy || pendingFolder || !savedFolder || savingZone !== null}
            running={backupBusy}
            setRunning={setBackupBusy}
          />
        </SettingsSection>

        {warning ? (
          <p id="app-settings-warning" className="mt-3 text-sm text-amber-200" role="status">
            {warning}
          </p>
        ) : null}
        <MigrationNotice key={`migration-${activeFolder}`} />
        <SettingsSection id="app-settings-time-zone" title="Time Zone"
          hint="Used for dates and times in the chat sidebar and for settings backups.">
          <div id="app-settings-time-zone-row" className="space-y-2 text-xs">
            <TimeZoneCombobox
              id="app-settings-time-zone-select"
              labelId="app-settings-time-zone-heading"
              value={savingZone ?? zone}
              disabled={busy || pendingFolder || !savedFolder || backupBusy || savingZone !== null}
              onChange={saveZone}
            />
            {zoneError && <p id="app-settings-time-zone-error" role="alert" className="text-red-300">{zoneError}</p>}
          </div>
        </SettingsSection>
        <SettingsSection id="app-settings-projects" title="Projects">
          <div id="app-settings-projects-fields" className="flex flex-col gap-3">
            <div id="app-settings-default-projects-folder-field" className="border-b border-zinc-800 pb-3">
              <label
                id="app-settings-default-projects-folder-label"
                htmlFor="app-settings-default-projects-folder-input"
                className="mb-1 block text-xs font-medium text-zinc-400"
              >
                Default new project folder
              </label>
              <div id="app-settings-default-projects-folder-row" className="flex items-center gap-2">
                <div id="app-settings-default-projects-folder-input-wrap" className="relative min-w-0 flex-1">
                  <input
                    id="app-settings-default-projects-folder-input"
                    value={defaultProjectsFolder}
                    onChange={(event) => {
                      setDefaultProjectsFolder(event.target.value);
                      setDefaultProjectsFolderError("");
                    }}
                    onBlur={(event) => {
                      const next = event.relatedTarget;
                      if (
                        next instanceof HTMLElement &&
                        (next.id === "app-settings-default-projects-folder-browse" ||
                          next.id === "app-settings-default-projects-folder-clear")
                      ) {
                        return;
                      }
                      void saveDefaultProjectsFolder(defaultProjectsFolder);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void saveDefaultProjectsFolder(defaultProjectsFolder);
                      }
                    }}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy || pendingFolder || savingDefaultProjectsFolder}
                    placeholder="Choose a folder for new projects"
                    className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-20 pl-3 font-mono text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
                  />
                  <Button
                    id="app-settings-default-projects-folder-clear"
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="absolute top-1/2 right-1 -translate-y-1/2"
                    onClick={() => {
                      setDefaultProjectsFolder("");
                      void saveDefaultProjectsFolder("");
                    }}
                    disabled={busy || pendingFolder || savingDefaultProjectsFolder || defaultProjectsFolder.trim().length === 0}
                  >
                    <Trash2 id="app-settings-default-projects-folder-clear-icon" className="size-3.5" aria-hidden="true" />
                    <span id="app-settings-default-projects-folder-clear-label">Clear</span>
                  </Button>
                </div>
                <Button
                  id="app-settings-default-projects-folder-browse"
                  type="button"
                  onClick={() => void browseDefaultProjectsFolder()}
                  disabled={busy || pendingFolder || savingDefaultProjectsFolder}
                >
                  <FolderSearch id="app-settings-default-projects-folder-browse-icon" className="size-3.5" aria-hidden="true" />
                  <span id="app-settings-default-projects-folder-browse-label">Browse</span>
                </Button>
              </div>
              <p id="app-settings-default-projects-folder-hint" className="mt-1.5 text-xs leading-5 text-zinc-500">
                New projects created from the command palette, Projects panel, or Companion mobile app are initialized here as Git repositories with a default .gitignore.
              </p>
              {defaultProjectsFolderError ? (
                <p id="app-settings-default-projects-folder-error" role="alert" className="mt-1.5 text-xs text-red-300">
                  {defaultProjectsFolderError}
                </p>
              ) : null}
            </div>
            <label
              id="app-settings-single-project-label"
              htmlFor="app-settings-single-project"
              className={`flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200 ${useChangedClass("app-settings-single-project-label")}`}
            >
              <ChangedMark id="app-settings-single-project-label" />
              <SettingsSwitch
                id="app-settings-single-project"
                checked={singleProjectOpen}
                disabled={busy}
                onChange={(event) => onSingleProjectOpenChange(event.target.checked)}
                className="mt-0.5"
              />
              <span id="app-settings-single-project-text">
                <span className="block text-sm text-zinc-100">Keep one project open at a time</span>
                <span className="block text-xs text-zinc-500">Opening a project in the Projects tree collapses the others.</span>
              </span>
            </label>

            <label
              id="app-settings-running-first-label"
              htmlFor="app-settings-running-first"
              className="flex cursor-pointer items-start gap-2.5 text-sm text-zinc-200"
            >
              <SettingsSwitch
                id="app-settings-running-first"
                checked={treeView.runningFirst}
                disabled={busy}
                onChange={(event) => updateTreeView({ runningFirst: event.target.checked })}
                className="mt-0.5"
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
              <SettingsSwitch
                id="app-settings-chat-details"
                checked={treeView.chatDetails}
                disabled={busy}
                onChange={(event) => updateTreeView({ chatDetails: event.target.checked })}
                className="mt-0.5"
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

function SettingsBackup({ folder, disabled, running, setRunning }: {
  folder: string; disabled: boolean; running: boolean; setRunning: (running: boolean) => void;
}) {
  const devBuild = import.meta.env.DEV;
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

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
      <div id="app-settings-backup-row" className="flex items-center gap-3">
        <p id="app-settings-backup-description" className="flex-1">
          {devBuild
            ? "Settings backups are disabled in development builds."
            : "While running, ce-ade backs up settings hourly to .backups. It keeps hourly backups for 24 hours, daily backups through day 7, then weekly backups for up to 3 months from creation. Older automatic backups are deleted. Manual backups never expire. Snapshots exclude .git, .backups and links."}
        </p>
        <Button id="app-settings-backup-now" type="button" size="sm" variant="outline"
          disabled={devBuild || disabled || running} aria-busy={running} onClick={backup}>
          {running && <Loader2 id="app-settings-backup-spinner" className="size-3.5 animate-spin" aria-hidden="true" />}
          {running ? "Backing up…" : "Back up now"}
        </Button>
      </div>
      {message && <p id="app-settings-backup-result" role="status" className="break-all">{message}</p>}
      {error && <p id="app-settings-backup-error" role="alert" className="text-red-300">{error}</p>}
    </div>
  );
}

function TranscriptPreference({ disabled, folder }: { disabled: boolean; folder: string }) {
  const send = useContext(SettingsActions);
  const [choosing, setChoosing] = useState(false);
  const [auto, setAuto] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void transcriptSettings().then(info => setAuto(info.autoTranscripts), reason => setError(String(reason)));
  }, []);

  async function change(value: boolean, moveHistory = false) {
    setSaving(true);
    setError("");
    try {
      const info = await transcriptSettings(value, moveHistory, folder);
      setChoosing(false);
      setAuto(info.autoTranscripts);
      send({ kind: "transcript" });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id="chat-autosave" className="mt-5 space-y-3">
      <label id="agent-transcript-label" className="flex items-start gap-2 text-sm text-zinc-100">
        <SettingsSwitch id="agent-auto-transcripts" className="mt-1" disabled={disabled || saving || choosing || auto === undefined}
          checked={!!auto} onChange={event => event.target.checked ? setChoosing(true) : void change(false)} />
        <span id="agent-transcript-copy">
          Sync chats through App Config
          <span id="agent-transcript-description" className="block text-xs text-zinc-500">
            Includes Agent Chat, sidebar AI Chat and Chat Mode. Open synced agent chats directly in Projects or Agent History. Your first reply sends the visible conversation to the local agent. When off, new messages stay on this computer.
            Turning this off leaves previously synced copies in place.
          </span>
          {error && <span id="agent-transcript-error" role="alert" className="text-red-300">{error}</span>}
        </span>
      </label>
      {auto && !choosing && (
        <Button id="chat-sync-existing" type="button" size="sm" variant="outline"
          disabled={disabled || saving} onClick={() => setChoosing(true)}>Include existing chats...</Button>
      )}
      {choosing && (
        <fieldset id="chat-history-choice" disabled={disabled || saving} className="ml-5 space-y-2 rounded-md border border-zinc-700 p-3 text-xs">
          <legend id="chat-history-question" className="px-1 text-zinc-100">Include existing chats in sync?</legend>
          <p id="chat-history-location" className="break-all text-zinc-400">{folder}</p>
          <p id="chat-history-warning" className="text-zinc-400">
            {!auto && "Keep history local to sync only brand-new chats. Replies in older chats stay local. "}
            Including history shares private messages with devices that sync this folder. Enabled agents copy their history as you open each project.
          </p>
          <div id="chat-history-actions" className="flex flex-wrap gap-2">
            {!auto && <Button id="chat-history-local" type="button" size="sm" onClick={() => void change(true)}>Sync new chats only</Button>}
            <Button id="chat-history-move" type="button" size="sm" onClick={() => void change(true, true)}>Sync all history</Button>
            <Button id="chat-history-cancel" type="button" size="sm" variant="outline" onClick={() => setChoosing(false)}>Cancel</Button>
          </div>
        </fieldset>
      )}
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
