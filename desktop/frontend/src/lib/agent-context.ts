/** A piece of editor context the user attached to the next agent prompt. */
export type AgentContext = {
  id: string;
  /** Project-relative path, page URL, or display label for a clipboard attachment. */
  path: string;
  startLine: number | null;
  endLine: number | null;
  /** The selected text. Null attaches the whole file or folder by path. */
  text: string | null;
  language: string;
  /** Clipboard text is self-contained, never a file to resolve or open. */
  pasted?: boolean;
  /** Diagnostics reported on the attached lines when the context was captured. */
  diagnostics?: string[];
  /** The path is a directory. The prompt mentions it with a trailing slash. */
  folder?: boolean;
  /** Set when this chip is an element from the editor browser. */
  page?: { url: string; title: string; selector: string; name: string };
  /** Set when this chip is an open agent chat. `text` holds the transcript sent with the prompt. */
  chat?: { agent: string; session: string; title: string; project?: string; recordId?: string; mention?: boolean; savedId?: string };
};

export type ProjectDrop =
  | { kind: "folders"; paths: string[] }
  | { kind: "file"; path: string }
  | { kind: "browser"; url: string; title: string }
  | { kind: "chat"; chat: NonNullable<AgentContext["chat"]> & { project: string }; closed?: boolean };

export const PROJECT_DROP_EVENT = "ce-ade-attach-project-item";

const WINDOWS_AGENT = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

function isAbsPath(path: string) {
  return path.startsWith("\\\\") || path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

function normalizedProjectKey(path: string) {
  const slashed = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return WINDOWS_AGENT ? slashed.toLowerCase() : slashed;
}

function joinProjectPath(root: string, relative: string) {
  if (!relative) return root;
  const separator = root.includes("\\") ? "\\" : "/";
  const tail = relative.replaceAll("/", separator).replaceAll("\\", separator);
  return root.endsWith(separator) ? `${root}${tail}` : `${root}${separator}${tail}`;
}

function fullProjectPath(root: string, path: string) {
  return isAbsPath(path) ? path : joinProjectPath(root, path);
}

function relativeProjectPath(root: string, path: string) {
  const base = root.replaceAll("/", "\\").replace(/\\+$/g, "").toLowerCase();
  const full = path.replaceAll("/", "\\").replace(/\\+$/g, "").toLowerCase();
  if (full === base) return "";
  if (!full.startsWith(`${base}\\`)) return null;
  return path.slice(root.replace(/[\\/]+$/, "").length + 1).replaceAll("\\", "/");
}

/** Resolves the context chip path and optional media disk path for an attached Explorer or tab path. */
export function resolveAttachedPath(
  activeProject: string | null,
  multiProject: boolean,
  sourceProject: string | null | undefined,
  path: string,
): { contextPath: string; mediaPath: string } {
  const source = sourceProject?.trim() || null;
  const crossProject = Boolean(source && (!activeProject || normalizedProjectKey(source) !== normalizedProjectKey(activeProject)));
  const contextPath = crossProject
    ? fullProjectPath(source!, path)
    : !multiProject && activeProject
      ? (relativeProjectPath(activeProject, path) ?? path)
      : path;
  const mediaPath = source
    ? fullProjectPath(source, path)
    : multiProject
      ? path
      : activeProject
        ? fullProjectPath(activeProject, path)
        : path;
  return { contextPath, mediaPath };
}

/** Use the same absolute location the tree offers for Copy Path and Reveal. */
export function projectTabDrop(tab: { kind: string; path?: string | null; url?: string }, location: string | null, title: string): ProjectDrop {
  if (tab.kind === "browser" && tab.url) return { kind: "browser", url: tab.url, title };
  if (tab.path && location) return { kind: "file", path: location };
  return { kind: "folders", paths: location ? [location] : [] };
}

export function projectFolders(projects: readonly { id: string; localPath: boolean; path: string }[], ids?: readonly string[]): ProjectDrop {
  const local = new Map(projects.filter(p => p.localPath && p.path).map(p => [p.id, p.path]));
  const paths = ids ? ids.flatMap(id => local.get(id) ?? []) : [...local.values()];
  return { kind: "folders", paths: [...new Set(paths)] };
}

export const AGENT_CONTEXT_EVENT = "ce-ade:agent-context";
export const AGENT_FOCUS_EVENT = "ce-ade:agent-focus";
export const AGENT_FLUSH_DRAFT_EVENT = "ce-ade:agent-flush-draft";
export const AGENT_MOVE_DRAFT_EVENT = "ce-ade:agent-move-draft";
export const AGENT_DRAFT_PRESENCE_EVENT = "ce-ade:agent-draft-presence";

export function requestAgentFocus() {
  window.dispatchEvent(new Event(AGENT_FOCUS_EVENT));
}

export type AgentContextInput = Omit<AgentContext, "id">;

/** Bound both unbroken strings and the number of lines WebView would insert. */
export function isLargePaste(text: string) {
  if (text.length > 8192) return true;
  let lines = 1;
  for (const _ of text.matchAll(/\r\n|[\r\n]/g)) if (++lines > 100) return true;
  return false;
}

export function pastedTextContext(text: string, code = false): AgentContextInput {
  const path = `Pasted ${code ? "code" : "text"} · ${text.length.toLocaleString()} chars`;
  return { pasted: true, path, text, startLine: null, endLine: null, language: "" };
}

/** The prompt includes pasted text, so bound the total even when copying several chips. */
export function pasteLimitError(context: AgentContextInput[]) {
  const length = context.reduce((sum, item) => sum + (item.pasted ? item.text?.length ?? 0 : 0), 0);
  return length > 2_000_000 ? "Pasted text exceeds 2 million characters. Attach a project file or paste a smaller excerpt." : null;
}

/** Like a screenshot, pasted text can be sent without an additional caption. */
export function hasPromptAttachment(context: AgentContext[], media: readonly unknown[]) {
  return media.length > 0 || context.some(item => item.pasted && item.text);
}

export function pathMentionToken(path: string, folder = false) {
  const label = path.replace(/[\\/]+$/, "") + (folder ? "/" : "");
  return /[\s@"]/.test(label) ? JSON.stringify(label) : label;
}

export function insertPathMentions(text: string, caret: number, tokens: string[]) {
  if (!text.trim() || !tokens.length) return null;
  return insertMentionTokens(text, caret, tokens);
}

export function insertMentionTokens(text: string, caret: number, tokens: string[]) {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const prefix = /\S$/.test(before) ? " " : "";
  const head = before + prefix + tokens.map((token) => "@" + token).join(" ");
  const gap = after.startsWith(" ") ? "" : " ";
  return { text: head + gap + after, caret: head.length + 1 };
}

export function fileContext(project: string | null, multiProject: boolean, path: string): AgentContextInput {
  const { contextPath } = resolveAttachedPath(project, multiProject, null, path);
  return { path: contextPath, startLine: null, endLine: null, text: null, language: "" };
}

export type AgentContextRequest = {
  contexts: AgentContextInput[];
  newChatForProject?: string;
};

/** Remote drafts only include user-selected disk paths and explicit text selections. */
export function remoteAttachmentContext(project: string, context: AgentContext[], media: { path: string }[]) {
  const paths = new Set<string>();
  const inline: string[] = [];
  let skipped = false;
  for (const item of context) {
    if (item.page || item.chat) { skipped = true; continue; }
    if (item.text != null) inline.push(item.text);
    else paths.add(fullProjectPath(project, item.path));
  }
  for (const item of media) paths.add(fullProjectPath(project, item.path));
  return { paths: [...paths], inline, skipped };
}

/** A dropped or @mentioned image has both a path chip and a separate media block. */
export function simpleAttachmentContext(project: string, context: AgentContext[], media: { path: string }[]) {
  const key = (path: string) => normalizedProjectKey(fullProjectPath(project, path));
  const mediaPaths = new Set(media.map(item => key(item.path)));
  const files: string[] = [];
  const inline: AgentContext[] = [];
  for (const item of context) {
    if (item.page || item.text != null) inline.push(item);
    else if (!mediaPaths.has(key(item.path))) files.push(item.path);
  }
  // The regular page fallback suggests browser MCP tools which Simple doesn't load.
  const content = inline.map(item => item.page && !item.text?.trim()
    ? `Browser page: ${item.page.url}`
    : formatAgentContext(item)).join("\n\n");
  return { files, inline, content };
}

/** Formats a single attached context item into the prompt snippet sent to the agent. */
export function formatAgentContext(item: AgentContextInput): string {
  if (item.page) {
    if (item.page.selector === "body" && !item.text?.trim()) {
      const title = item.page.title.trim();
      return `Internal browser page: ${item.page.url}${title ? ` ("${title}")` : ""} — inspect with read_browser, console_browser, inspect_browser, or screenshot_browser.`;
    }
    const label = item.page.name || item.page.selector;
    return `Browser element on ${item.page.url}\n${item.page.selector}\n\`\`\`${item.language || "html"}\n${item.text ?? label}\n\`\`\``;
  }
  if (item.chat) {
    const title = item.chat.title.trim() || item.chat.session;
    const source = [item.chat.agent, item.chat.project].filter(Boolean).join(" · ");
    return `Chat ${title} (${source})\n\`\`\`\n${item.text ?? title}\n\`\`\``;
  }
  const range = item.startLine ? `:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}` : "";
  const path = item.folder ? `${item.path.replace(/\/+$/, "")}/` : item.path;
  if (item.text === null) return `@${path}${range}`;
  const diagnostics = item.diagnostics?.length ? `\nDiagnostics:\n${item.diagnostics.join("\n")}` : "";
  return `${path}${range}\n\`\`\`${item.language}\n${item.text}\n\`\`\`${diagnostics}`;
}

export function attachToAgent(context: AgentContextInput | AgentContextInput[], newChatForProject?: string) {
  window.dispatchEvent(new CustomEvent<AgentContextRequest>(AGENT_CONTEXT_EVENT, {
    detail: { contexts: Array.isArray(context) ? context : [context], newChatForProject },
  }));
}

export type ErrorDiagnosticInput = {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  severityLabel: string;
  source?: string;
  code?: string;
  message: string;
  related?: Array<{ path: string; line: number; column: number; message: string }>;
};

export function buildErrorAgentContext({
  path,
  language,
  lines,
  markers,
  range,
}: {
  path: string;
  language: string;
  lines: readonly string[];
  markers: readonly ErrorDiagnosticInput[];
  range: { startLineNumber: number; endLineNumber: number };
}): AgentContextInput {
  const maxLine = Math.max(1, lines.length);
  const rawMinLine = markers.length
    ? Math.min(range.startLineNumber, ...markers.map((m) => m.startLineNumber))
    : range.startLineNumber;
  const rawMaxLine = markers.length
    ? Math.max(range.endLineNumber, ...markers.map((m) => m.endLineNumber))
    : range.endLineNumber;
  const minMarkerLine = Math.min(Math.max(1, rawMinLine), maxLine);
  const maxMarkerLine = Math.min(Math.max(minMarkerLine, rawMaxLine), maxLine);

  let startLine = Math.max(1, minMarkerLine - 2);
  let endLine = Math.min(maxLine, maxMarkerLine + 2);
  while (startLine < minMarkerLine && !(lines[startLine - 1] ?? "").trim()) startLine++;
  while (endLine > maxMarkerLine && !(lines[endLine - 1] ?? "").trim()) endLine--;

  const text = lines.slice(startLine - 1, endLine).join("\n");
  const diagnostics: string[] = [];
  const seen = new Set<string>();
  for (const marker of markers) {
    const label = [marker.severityLabel, marker.source, marker.code].filter(Boolean).join(" ");
    const entryLines = [`${marker.startLineNumber}:${marker.startColumn} ${label}: ${marker.message}`];
    for (const rel of marker.related ?? []) {
      entryLines.push(`  at ${rel.path}:${rel.line}:${rel.column} — ${rel.message}`);
    }
    const formatted = entryLines.join("\n");
    if (!seen.has(formatted)) {
      seen.add(formatted);
      diagnostics.push(formatted);
    }
  }

  return {
    path,
    startLine,
    endLine,
    text,
    language,
    diagnostics,
  };
}
