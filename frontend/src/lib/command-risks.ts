import type { PermissionPreview } from "./permission-preview";
import { isAbsolutePath, relativeTo } from "./paths";

export type RiskNote = { id: string; label: string; severe: boolean };
type Rule = RiskNote & { tests: RegExp[] };

/** Where a command name can start: a new line, after an operator or quote, or after a wrapper such as sudo. */
const START = String.raw`(?:^|[\n;&|({\x60"'$]|\b(?:sudo|doas|gsudo|xargs|env|exec|then|do|else|time|nohup|cmd(?:\.exe)?\s+/c)\s)\s*(?:[\w:.~\\/-]*[\\/])?`;
const named = (names: string) => new RegExp(START + `(?:${names})(?:\\.exe)?(?=$|[\\s;&|)"'\\x60])`, "im");

const RULES: Rule[] = [
  {
    id: "remote-script", label: "Runs a downloaded script", severe: true,
    tests: [
      /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n;]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node|iex|invoke-expression)\b/i,
      /\b(?:iex|invoke-expression)\b[^\n]*\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b/i,
      /\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b/i,
    ],
  },
  {
    id: "hidden", label: "Hides what it runs", severe: true,
    tests: [
      /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*\s-e(?:c|nc|ncodedcommand)?\s+["']?[a-z0-9+/=]{16,}/i,
      /\bfrombase64string\b/i,
      /\bbase64\s+(?:-d|--decode)\b[^\n;]*\|/i,
    ],
  },
  {
    id: "delete", label: "Deletes files", severe: true,
    tests: [named("rm|rmdir|del|erase|rd|ri|remove-item|unlink|shred|rimraf"), /\bgit\s+clean\b/i, /\bfind\b[^\n;|]*\s-delete\b/i, /\b(?:npx|dlx|exec)\s+rimraf\b/i],
  },
  {
    id: "discard", label: "Discards Git changes", severe: true,
    // Case matters: `branch -D` forces a delete, `branch -d` does not.
    tests: [
      /\bgit\s+reset\s+[^\n;&|]*--hard\b/,
      /\bgit\s+restore\b(?![^\n;&|]*--staged)/,
      /\bgit\s+checkout\s+(?:[^\n;&|]*\s)?(?:--(?=\s)|\.(?=$|[\s;&|]))/m,
      /\bgit\s+stash\s+(?:drop|clear)\b/,
      /\bgit\s+branch\s+[^\n;&|]*-D\b/,
    ],
  },
  {
    id: "history", label: "Rewrites Git history", severe: false,
    tests: [/\bgit\s+(?:rebase|filter-branch|filter-repo)\b/i, /\bgit\s+commit\b[^\n;&|]*\s--amend\b/i],
  },
  { id: "force-push", label: "Force-pushes to a remote", severe: true, tests: [/\bgit\s+push\b[^\n;&|]*\s(?:-f\b|--force\b|--force-with-lease\b|\+\S)/i] },
  { id: "push", label: "Pushes to a remote", severe: false, tests: [/\bgit\s+push\b/i] },
  {
    id: "publish", label: "Publishes or deploys", severe: true,
    tests: [
      /\b(?:npm|pnpm|yarn|bun|cargo)\s+publish\b/i, /\bdocker\s+push\b/i, /\btwine\s+upload\b/i, /\bgh\s+(?:release\s+create|pr\s+merge)\b/i,
      /\bvercel\b[^\n;&|]*--prod\b/i, /\b(?:wrangler|netlify|firebase|fly|flyctl)\s+deploy\b/i, /\bterraform\s+(?:apply|destroy)\b/i, /\bkubectl\s+(?:apply|delete)\b/i,
    ],
  },
  {
    id: "system", label: "Changes system settings", severe: true,
    tests: [
      named("shutdown|restart-computer|stop-computer|diskpart|bcdedit|schtasks|systemctl|launchctl|crontab|netsh|set-executionpolicy"),
      /\bformat(?:\.com)?\s+[a-z]:/i, /\bmkfs(?:\.\w+)?\s/i, /\bdd\s+[^\n;|]*\bof=/i, /\breg(?:\.exe)?\s+(?:add|delete|import)\b/i,
      /\bsc(?:\.exe)?\s+(?:create|delete|stop|config)\b/i,
    ],
  },
  { id: "database", label: "Deletes database data", severe: true, tests: [/\bdrop\s+(?:table|database|schema)\b/i, /\btruncate\s+table\b/i, /\bdelete\s+from\s+\w/i] },
  { id: "admin", label: "Runs as administrator", severe: true, tests: [named("sudo|doas|runas|gsudo"), /-verb\s+runas\b/i] },
  {
    id: "secrets", label: "Touches keys or secrets", severe: true,
    tests: [
      /(?:^|[\s"'=/\\:])(?:\.env(?!\.(?:example|sample|template)\b)(?:\.[\w-]+)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)|credentials\.json|secrets?\.(?:json|ya?ml|toml))(?=$|[\s"';&|)])/i,
      /[\s"'=/\\~](?:\.ssh|\.aws|\.gnupg)(?=[/\\\s"']|$)/i,
    ],
  },
  { id: "permissions", label: "Changes file permissions", severe: false, tests: [named("chmod|chown|icacls|takeown|set-acl")] },
  { id: "kill", label: "Stops processes", severe: false, tests: [named("taskkill|stop-process|kill|pkill|killall")] },
  {
    id: "install", label: "Installs packages", severe: false,
    tests: [
      /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b/i, /\bpip3?\s+install\b/i, /\buv\s+(?:add|pip\s+install)\b/i, /\bcargo\s+(?:install|add)\b/i,
      /\b(?:winget|choco|scoop|brew)\s+install\b/i, /\bapt(?:-get)?\s+(?:-\w+\s+)*install\b/i, /\binstall-(?:module|package)\b/i, /\bgo\s+install\b/i,
    ],
  },
  { id: "network", label: "Uses the network", severe: false, tests: [named("curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|ssh|scp|rsync|ftp|sftp")] },
];

/** The first note already says what the second one would. */
const COVERS: Record<string, string> = { "force-push": "push", "remote-script": "network" };

/** What stands out in a command. It only matches text, so an empty list never means the command is safe. */
export function commandRisks(text: string): RiskNote[] {
  const found = RULES.filter(rule => rule.tests.some(test => test.test(text)));
  const covered = new Set(found.map(rule => COVERS[rule.id]));
  return found.filter(rule => !covered.has(rule.id)).map(({ id, label, severe }) => ({ id, label, severe }));
}

/** True when a path leaves the project folder. Git Bash writes `C:\` as `/c/`. */
function outside(project: string, path: string) {
  if (path.startsWith("~")) return true;
  const windows = path.replace(/^\/([a-z])(?:\/|$)/i, "$1:/");
  const relative = isAbsolutePath(windows) ? relativeTo(project, windows) : windows;
  if (relative === null) return true;
  let depth = 0;
  for (const part of relative.split(/[\\/]+/)) {
    if (part === "..") depth -= 1;
    else if (part && part !== ".") depth += 1;
    if (depth < 0) return true;
  }
  return false;
}

/** Notes for one approval, including where it acts. */
export function requestRisks(preview: Pick<PermissionPreview, "kind" | "detail" | "path" | "cwd">, project: string | null): RiskNote[] {
  const runs = preview.kind === "execute";
  const notes = runs ? commandRisks(preview.detail ?? "") : commandRisks(preview.path ?? "").filter(note => note.id === "secrets");
  const place = runs ? preview.cwd : preview.path;
  if (project && place && outside(project, place)) {
    notes.push({ id: "outside", label: runs ? "Runs outside the project" : "Outside the project", severe: preview.kind !== "read" });
  }
  return notes;
}
