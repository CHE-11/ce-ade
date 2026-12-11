/** Session name used by the ACPX test panel so trials stay out of real chats. */
export const ACPX_TEST_SESSION = "ce-ade-acpx-test";

const PROMPT_TEXT = "Reply with the single word ok.";

export type AcpxShellKind = "powershell" | "cmd" | "posix";

export type AcpxDiagnosis = {
  tone: "ok" | "error" | "info";
  title: string;
  detail: string;
  hint: string;
  code: number | null;
};

export type AcpxCommandContext = {
  shell: string;
  cwd: string;
  agent: string;
  session: string;
  /** `acpx`, a quoted path, or `npx -y acpx@latest`. */
  program: string;
};

export type AcpxPresetGroup = "Setup" | "Sessions" | "Prompt";

export type AcpxPreset = {
  id: string;
  group: AcpxPresetGroup;
  label: string;
  detail: string;
  needsProject: boolean;
  needsAgent: boolean;
  build: (input: AcpxCommandContext) => string;
};

type ExitMeaning = { title: string; detail: string; hint: string };

const EXIT_MEANINGS: Record<number, ExitMeaning> = {
  0: {
    title: "Command finished",
    detail: "Exit code 0. acpx completed the command.",
    hint: "If a chat still fails, compare this command with the one in the Agent log. ce-ade also adds --mcp-config when MCP servers are enabled.",
  },
  2: {
    title: "acpx rejected the arguments",
    detail: "Exit code 2 is a usage error.",
    hint: "Run Help and compare the flags. ce-ade treats this code as a bug in the command line it built.",
  },
  3: {
    title: "The agent timed out",
    detail: "Exit code 3. The turn did not finish before --timeout.",
    hint: "Raise --timeout, or check that the agent process is still running with Status.",
  },
  4: {
    title: "No session",
    detail: "Exit code 4. acpx could not find that session name.",
    hint: "Create session runs sessions new for this agent and name. ce-ade does that with sessions ensure when a chat starts.",
  },
  5: {
    title: "Permissions were denied",
    detail: "Exit code 5. Every permission request in the turn was denied.",
    hint: "The test prompt uses --deny-all, so a prompt that needs to edit files stops here. Chats use the permission mode from Agent settings.",
  },
  130: {
    title: "Cancelled",
    detail: "Exit code 130. The process was stopped.",
    hint: "This is the usual code after Ctrl+C. Start the command again if the stop was accidental.",
  },
};

export const ACPX_EXIT_GUIDE: { code: number; label: string }[] = [
  { code: 0, label: "Finished" },
  { code: 2, label: "Bad arguments" },
  { code: 3, label: "Timed out" },
  { code: 4, label: "No session" },
  { code: 5, label: "Permissions denied" },
  { code: 130, label: "Cancelled" },
];

const OUTPUT_RULES: { test: RegExp; title: string; hint: string }[] = [
  {
    test: /not recognized as the name of a cmdlet|CommandNotFoundException|is not recognized as an internal or external command|command not found/i,
    title: "acpx is not on PATH",
    hint: "Install it with npm install -g acpx, or install Node.js so ce-ade can run npx -y acpx@latest. Then run Version again.",
  },
  {
    test: /npm ERR!|npx: not found|npx is not recognized/i,
    title: "npx could not run acpx",
    hint: "Install Node.js 22.13 or later and confirm node --version works in this terminal.",
  },
  {
    test: /ECONNREFUSED|ENOTFOUND|getaddrinfo|ETIMEDOUT|fetch failed|network error/i,
    title: "acpx could not reach the network",
    hint: "npx needs the npm registry, and a prompt needs the agent's own service. Check the connection, then retry.",
  },
  {
    test: /unauthorized|invalid api key|invalid_api_key|not authenticated|please log in|please sign in|login required|\b401\b/i,
    title: "The agent is not signed in",
    hint: "ce-ade does not store agent credentials. Sign in with that agent's own CLI, then retry the prompt.",
  },
  {
    test: /unknown agent|no such agent|agent not found/i,
    title: "acpx does not know that agent",
    hint: "Pick a built-in agent, or add a custom one in Agent settings. Custom agents are stored in ~/.acpx/config.json.",
  },
  {
    test: /unexpected (argument|option)|unrecognized option|unknown option|unknown command/i,
    title: "acpx rejected the arguments",
    hint: "Run Help and compare the flags. A usage error is exit code 2.",
  },
];

export function shellKind(shell: string): AcpxShellKind {
  const name = shell.toLowerCase();
  if (name.includes("powershell") || name.includes("pwsh")) return "powershell";
  if (name.includes("cmd")) return "cmd";
  return "posix";
}

export function assumedShell() {
  return typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent) ? "powershell.exe" : "sh";
}

/** Quotes one argument for the shell that owns the test terminal. */
export function shellQuote(shell: string, value: string) {
  const kind = shellKind(shell);
  if (kind === "cmd") return `"${value.replaceAll('"', '""')}"`;
  if (kind === "powershell") return `'${value.replaceAll("'", "''")}'`;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Same token rule as the acpx backend: no spaces, no leading dash. */
export function acpxTokenProblem(value: string, label: string) {
  const name = value.trim();
  if (!name) return `Enter ${label}.`;
  if (name.length > 80) return `${label} can be 80 characters.`;
  if (name.startsWith("-")) return `${label} cannot start with a dash.`;
  if (![...name].every((character) => /[A-Za-z0-9]/.test(character) || "-_./:@".includes(character))) {
    return `${label} can use letters, numbers, and . _ - / : @.`;
  }
  return null;
}

export function acpxInvocation(runtime: { viaNpx: boolean; acpxPath: string | null } | null, shell: string) {
  if (runtime?.viaNpx) return "npx -y acpx@latest";
  const path = runtime?.acpxPath?.trim();
  if (!path) return "acpx";
  if (/[^\w.\\/:-]/.test(path)) return shellQuote(shell, path);
  return path;
}

function acpxArgs(input: AcpxCommandContext, args: string) {
  return `${input.program} --cwd ${shellQuote(input.shell, input.cwd)} ${args}`;
}

function promptLine(input: AcpxCommandContext) {
  const args = acpxArgs(
    input,
    `--deny-all --timeout 45 ${shellQuote(input.shell, input.agent)} prompt -s ${shellQuote(input.shell, input.session)} --file -`,
  );
  const text = shellQuote(input.shell, PROMPT_TEXT);
  if (shellKind(input.shell) === "cmd") return `echo ${PROMPT_TEXT}| ${args}`;
  if (shellKind(input.shell) === "posix") return `printf '%s\\n' ${text} | ${args}`;
  return `${text} | ${args}`;
}

export const ACPX_PRESETS: AcpxPreset[] = [
  {
    id: "version",
    group: "Setup",
    label: "Version",
    detail: "Prints the acpx version. A missing command means ce-ade cannot start agents.",
    needsProject: false,
    needsAgent: false,
    build: (input) => `${input.program} --version`,
  },
  {
    id: "help",
    group: "Setup",
    label: "Help",
    detail: "Lists acpx commands and flags. Use it when a command exits with code 2.",
    needsProject: false,
    needsAgent: false,
    build: (input) => `${input.program} --help`,
  },
  {
    id: "where",
    group: "Setup",
    label: "Find acpx",
    detail: "Shows which acpx binary the shell runs. ce-ade searches PATH, then falls back to npx.",
    needsProject: false,
    needsAgent: false,
    build: (input) => {
      const kind = shellKind(input.shell);
      if (kind === "powershell") return "Get-Command acpx | Format-List Name,Source,Version";
      if (kind === "cmd") return "where acpx";
      return "command -v acpx";
    },
  },
  {
    id: "node",
    group: "Setup",
    label: "Node version",
    detail: "acpx and the npx fallback both need Node.js.",
    needsProject: false,
    needsAgent: false,
    build: () => "node --version",
  },
  {
    id: "npx",
    group: "Setup",
    label: "Version through npx",
    detail: "Slow the first time. This is what ce-ade runs when acpx is not on PATH.",
    needsProject: false,
    needsAgent: false,
    build: () => "npx -y acpx@latest --version",
  },
  {
    id: "config-path",
    group: "Setup",
    label: "Config path",
    detail: "Prints the path of ~/.acpx/config.json. Custom agents live in that file. The file itself is not read.",
    needsProject: false,
    needsAgent: false,
    build: (input) => {
      const kind = shellKind(input.shell);
      if (kind === "powershell") return "Join-Path $env:USERPROFILE '.acpx\\config.json'";
      if (kind === "cmd") return "echo %USERPROFILE%\\.acpx\\config.json";
      return "printf '%s/.acpx/config.json\\n' \"$HOME\"";
    },
  },
  {
    id: "sessions",
    group: "Sessions",
    label: "List sessions",
    detail: "Plain-text session list for this agent in the project folder.",
    needsProject: true,
    needsAgent: true,
    build: (input) => acpxArgs(input, `${shellQuote(input.shell, input.agent)} sessions list --local`),
  },
  {
    id: "sessions-json",
    group: "Sessions",
    label: "List sessions (JSON)",
    detail: "Prints the full saved record, including the transcript and command catalog. ce-ade reads the record header from disk instead.",
    needsProject: true,
    needsAgent: true,
    build: (input) => acpxArgs(input, `--format json --json-strict ${shellQuote(input.shell, input.agent)} sessions list --local`),
  },
  {
    id: "status",
    group: "Sessions",
    label: "Session status",
    detail: "Checks the test session without starting a prompt. Exit 4 means it has not been created yet.",
    needsProject: true,
    needsAgent: true,
    build: (input) => acpxArgs(input, `--format json --json-strict ${shellQuote(input.shell, input.agent)} status -s ${shellQuote(input.shell, input.session)}`),
  },
  {
    id: "create",
    group: "Sessions",
    label: "Create session",
    detail: "Runs sessions new. This is the command acpx prints when a session is missing.",
    needsProject: true,
    needsAgent: true,
    build: (input) => acpxArgs(input, `${shellQuote(input.shell, input.agent)} sessions new --name ${shellQuote(input.shell, input.session)}`),
  },
  {
    id: "ensure",
    group: "Sessions",
    label: "Ensure session",
    detail: "Creates the test session if it is missing. ce-ade also passes --mcp-config when MCP servers are enabled.",
    needsProject: true,
    needsAgent: true,
    build: (input) => acpxArgs(input, `--format json --json-strict ${shellQuote(input.shell, input.agent)} sessions ensure --name ${shellQuote(input.shell, input.session)}`),
  },
  {
    id: "close",
    group: "Sessions",
    label: "Close session",
    detail: "Closes the test session. Your other chats are left alone.",
    needsProject: true,
    needsAgent: true,
    build: (input) => acpxArgs(input, `--format json --json-strict ${shellQuote(input.shell, input.agent)} sessions close ${shellQuote(input.shell, input.session)}`),
  },
  {
    id: "prompt",
    group: "Prompt",
    label: "Test prompt",
    detail: `Sends "${PROMPT_TEXT}" with --deny-all. This contacts the agent and cannot edit files. Create the session first if you get exit 4.`,
    needsProject: true,
    needsAgent: true,
    build: promptLine,
  },
];

/** Appends a marker on its own line. `%ERRORLEVEL%` is delayed so cmd reports this command, not the previous one. */
export function wrapAcpxCommand(shell: string, command: string) {
  const line = command.replaceAll("\r", "").trim();
  const kind = shellKind(shell);
  if (kind === "powershell") return `$LASTEXITCODE = $null; ${line}; Write-Host ACPX_EXIT:$LASTEXITCODE`;
  if (kind === "cmd") return `${line} & call echo ACPX_EXIT:%^ERRORLEVEL%`;
  return `${line}; printf 'ACPX_EXIT:%s\\n' "$?"`;
}

export function decodeTerminalChunk(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export function stripTerminalText(value: string) {
  return value
    .replace(/\u001b\][\s\S]*?(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[()][AB012]/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001a\u001c-\u001f]/g, "")
    .replaceAll("\r", "");
}

function lastUsefulLine(text: string) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line.startsWith("ACPX_EXIT:")) continue;
    if (/^PS [A-Za-z]:\\.*>/.test(line)) continue;
    if (/^[$%#>]\s*$/.test(line)) continue;
    return line.slice(0, 500);
  }
  return "";
}

export function explainAcpxExit(code: number): AcpxDiagnosis {
  const known = EXIT_MEANINGS[code];
  if (known) return { tone: code === 0 ? "ok" : "info", code, ...known };
  return {
    tone: "info",
    code,
    title: `Exit code ${code}`,
    detail: "acpx returned a code ce-ade does not map on its own.",
    hint: "Read the last lines in the terminal. Codes other than 0, 2, 3, 4, 5, and 130 are shown as a generic agent error.",
  };
}

/** A marker counts only when it is the whole line, so the echoed command that contains the marker text is ignored. */
function markerResult(text: string) {
  const lines = text.split("\n").map((line) => line.trim());
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /^ACPX_EXIT:(-?\d+)?$/.exec(lines[index]);
    if (!match) continue;
    if (!match[1]) return { saw: true, code: null as number | null };
    const code = Number(match[1]);
    return { saw: true, code: Number.isFinite(code) ? code : null };
  }
  return { saw: false, code: null as number | null };
}

/** Reads the test terminal. Returns null until a marker or a known failure is present. */
export function diagnoseAcpxOutput(text: string): AcpxDiagnosis | null {
  const plain = stripTerminalText(text);
  const marker = markerResult(plain);
  const sample = plain.slice(Math.max(0, plain.length - 5000));
  const rule = marker.code === 0 ? undefined : OUTPUT_RULES.find((item) => item.test.test(sample));
  if (!marker.saw && !rule) return null;
  const line = lastUsefulLine(plain);
  const code = marker.code;
  if (marker.saw && code === null && !rule) {
    return {
      tone: "ok",
      code: null,
      title: "Command finished",
      detail: line || "The shell finished without an acpx exit code.",
      hint: "Built-in shell commands do not set an acpx exit code. Run an acpx command to see 0, 2, 3, 4, 5, or 130.",
    };
  }
  if (code === 0) {
    const known = EXIT_MEANINGS[0];
    return { tone: "ok", code: 0, title: known.title, detail: line || known.detail, hint: known.hint };
  }
  const known = code === null ? undefined : EXIT_MEANINGS[code];
  return {
    tone: "error",
    code,
    title: rule?.title ?? known?.title ?? (code !== null ? `acpx exited with code ${code}` : "acpx reported a problem"),
    detail: line || known?.detail || "See the terminal output.",
    hint: rule?.hint ?? known?.hint ?? "Read the last lines in the terminal. ce-ade classifies acpx by this exit code.",
  };
}
