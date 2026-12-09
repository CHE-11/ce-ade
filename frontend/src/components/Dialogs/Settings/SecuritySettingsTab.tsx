import { FolderSearch, Plus, Trash2 } from "lucide-react";
import type { SecurityCatalogItem, SecurityCommand, SecuritySeverity } from "../../../../../types/git";
import { Button } from "../../Button";

const SEVERITIES: { id: SecuritySeverity; label: string }[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "critical", label: "Critical" },
];

const MAX_COMMANDS = 20;

type SecuritySettingsTabProps = {
  busy: boolean;
  matchOnly: boolean;
  severity: SecuritySeverity;
  disabled: readonly string[];
  catalog: readonly SecurityCatalogItem[];
  scriptDir: string;
  commands: readonly SecurityCommand[];
  error: string | null;
  onMatchOnlyChange: (value: boolean) => void;
  onSeverityChange: (value: SecuritySeverity) => void;
  onScannerChange: (id: string, enabled: boolean) => void;
  onScriptDirChange: (value: string) => void;
  onBrowseScriptDir: () => void;
  onClearScriptDir: () => void;
  onCommandChange: (id: string, patch: { label?: string; command?: string }) => void;
  onAddCommand: () => void;
  onRemoveCommand: (id: string) => void;
  onSubmit: () => void;
};

export function SecuritySettingsTab({
  busy,
  matchOnly,
  severity,
  disabled,
  catalog,
  scriptDir,
  commands,
  error,
  onMatchOnlyChange,
  onSeverityChange,
  onScannerChange,
  onScriptDirChange,
  onBrowseScriptDir,
  onClearScriptDir,
  onCommandChange,
  onAddCommand,
  onRemoveCommand,
  onSubmit,
}: SecuritySettingsTabProps) {
  const commandError = securityCommandsError(commands);
  const shownError = error ?? commandError;
  const groups = catalogGroups(catalog);

  return (
    <form
      id="settings-panel-security"
      role="tabpanel"
      aria-labelledby="settings-tab-security"
      className="mt-4 flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <p id="security-settings-intro" className="text-sm text-zinc-300">
        Choose which dependency scanners appear for a repository. The panel runs the ones that match files in that repository.
      </p>

      <label id="security-settings-match" className="flex items-center gap-2 text-sm text-zinc-200">
        <input
          id="security-settings-match-input"
          type="checkbox"
          checked={matchOnly}
          disabled={busy}
          onChange={(event) => onMatchOnlyChange(event.target.checked)}
          className="size-4 accent-sky-500 disabled:opacity-50"
        />
        <span id="security-settings-match-text">Only show tests that match the selected repository</span>
      </label>

      <div id="security-settings-severity-block">
        <label id="security-settings-severity-label" htmlFor="security-settings-severity" className="mb-1 block text-xs font-medium text-zinc-400">
          Severity
        </label>
        <select
          id="security-settings-severity"
          value={severity}
          disabled={busy}
          onChange={(event) => onSeverityChange(event.target.value as SecuritySeverity)}
          className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
        >
          {SEVERITIES.map((option) => (
            <option id={`security-settings-severity-${option.id}`} key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
        <p id="security-settings-severity-hint" className="mt-1 text-xs text-zinc-500">
          npm, pnpm, yarn, and Snyk use this severity. cargo audit, pip-audit, govulncheck, composer audit, bundle-audit, dotnet, and OSV Scanner report every finding.
        </p>
      </div>

      <fieldset id="security-settings-scanners" className="flex flex-col gap-3" disabled={busy}>
        <legend id="security-settings-scanners-label" className="mb-1 text-xs font-medium text-zinc-400">
          Scanners
        </legend>
        {groups.map((group) => (
          <section id={`security-settings-group-${group.slug}`} key={group.slug} className="flex flex-col gap-1">
            <h3 id={`security-settings-group-${group.slug}-label`} className="text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
              {group.name}
            </h3>
            {group.items.map((item) => {
              const enabled = !disabled.includes(item.id);
              return (
                <label id={`security-settings-scanner-${item.id}`} key={item.id} className="flex items-center gap-2 text-sm text-zinc-200">
                  <input
                    id={`security-settings-scanner-${item.id}-input`}
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) => onScannerChange(item.id, event.target.checked)}
                    className="size-4 accent-sky-500 disabled:opacity-50"
                  />
                  <span id={`security-settings-scanner-${item.id}-label`}>{item.label}</span>
                </label>
              );
            })}
          </section>
        ))}
      </fieldset>

      <div id="security-settings-script-dir-block">
        <label id="security-settings-script-dir-label" htmlFor="security-settings-script-dir" className="mb-1 block text-xs font-medium text-zinc-400">
          Extra PowerShell scripts
        </label>
        <div id="security-settings-script-dir-row" className="flex items-center gap-2">
          <div id="security-settings-script-dir-field" className="relative min-w-0 flex-1">
            <input
              id="security-settings-script-dir"
              value={scriptDir}
              onChange={(event) => onScriptDirChange(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder="Folder of extra scripts"
              className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-20 pl-3 font-mono text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
            />
            <Button
              id="security-settings-script-dir-clear"
              type="button"
              variant="ghost"
              size="xs"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              onClick={onClearScriptDir}
              disabled={busy || scriptDir.trim().length === 0}
            >
              <Trash2 id="security-settings-script-dir-clear-icon" className="size-3.5" aria-hidden="true" />
              <span id="security-settings-script-dir-clear-label">Clear</span>
            </Button>
          </div>
          <Button id="security-settings-script-dir-browse" type="button" onClick={onBrowseScriptDir} disabled={busy}>
            <FolderSearch id="security-settings-script-dir-browse-icon" className="size-3.5" aria-hidden="true" />
            <span id="security-settings-script-dir-browse-label">Browse</span>
          </Button>
        </div>
        <p id="security-settings-script-dir-hint" className="mt-1 text-xs text-zinc-500">
          Leave this blank to hide the extra scripts. Commands already covered by a built-in scanner stay on the built-in button.
        </p>
      </div>

      <div id="security-settings-commands">
        <div id="security-settings-commands-heading" className="mb-1 flex items-center justify-between gap-2">
          <h3 id="security-settings-commands-label" className="text-xs font-medium text-zinc-400">
            Extra commands
          </h3>
          <Button id="security-settings-command-add" type="button" variant="ghost" size="sm" onClick={onAddCommand} disabled={busy || commands.length >= MAX_COMMANDS}>
            <Plus id="security-settings-command-add-icon" className="size-3.5" aria-hidden="true" />
            <span id="security-settings-command-add-label">Add</span>
          </Button>
        </div>
        {commands.length === 0 ? (
          <p id="security-settings-commands-empty" className="text-xs text-zinc-500">
            Add a one-line command to run it from the security panel.
          </p>
        ) : (
          <div id="security-settings-command-list" className="flex flex-col gap-2">
            {commands.map((command, index) => (
              <div id={`security-settings-command-${command.id}`} key={command.id} className="flex items-start gap-2">
                <input
                  id={`security-settings-command-${command.id}-label`}
                  value={command.label}
                  disabled={busy}
                  placeholder="Name"
                  aria-label={`Command ${index + 1} name`}
                  onChange={(event) => onCommandChange(command.id, { label: event.target.value })}
                  className="h-8 w-36 shrink-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
                />
                <input
                  id={`security-settings-command-${command.id}-command`}
                  value={command.command}
                  disabled={busy}
                  spellCheck={false}
                  placeholder="Command"
                  aria-label={`Command ${index + 1}`}
                  onChange={(event) => onCommandChange(command.id, { command: event.target.value })}
                  className="h-8 min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 font-mono text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
                />
                <Button
                  id={`security-settings-command-${command.id}-remove`}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="size-8 shrink-0 px-0"
                  aria-label={`Remove ${command.label || "command"}`}
                  title="Remove"
                  onClick={() => onRemoveCommand(command.id)}
                  disabled={busy}
                >
                  <Trash2 id={`security-settings-command-${command.id}-remove-icon`} className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {shownError ? (
        <p id="security-settings-error" className="text-sm text-red-400" role="alert">
          {shownError}
        </p>
      ) : null}
    </form>
  );
}

export function securityCommandsError(commands: readonly SecurityCommand[]) {
  if (commands.length > MAX_COMMANDS) {
    return "Save up to 20 extra commands.";
  }
  for (const command of commands) {
    const label = command.label.trim();
    const body = command.command.trim();
    if (!label || !body) {
      return "Enter a name and a command for each extra command.";
    }
    if (label.length > 80) {
      return "Command names are limited to 80 characters.";
    }
    if (body.length > 2000) {
      return "Commands are limited to 2000 characters.";
    }
    if (/[\r\n\0]/.test(body)) {
      return "Each extra command must be a single line.";
    }
  }
  return null;
}

function catalogGroups(catalog: readonly SecurityCatalogItem[]) {
  const groups: { name: string; slug: string; items: SecurityCatalogItem[] }[] = [];
  for (const item of catalog) {
    const slug = item.group.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "group";
    const existing = groups.find((group) => group.slug === slug);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.push({ name: item.group, slug, items: [item] });
    }
  }
  return groups;
}
