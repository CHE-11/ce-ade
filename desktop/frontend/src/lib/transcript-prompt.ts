import type { AgentContext } from "./agent-context";

const start = "<!-- ce-ade-attachments -->";
const end = "<!-- /ce-ade-attachments -->";

/** Keep generated prompts, attachment contents, chat titles and page URLs out of glob matching. */
export function rulePaths(text: string, context: AgentContext[], media: { path: string }[]) {
  const paths = new Set<string>();
  for (const entry of context) {
    if (!entry.chat && !entry.page && !entry.pasted && !entry.folder) paths.add(entry.path);
  }
  for (const file of media) paths.add(file.path);
  // Preserve quoted paths with spaces and accept editor-style line and column suffixes.
  const tokens = /(?:^|[\s(<,=])@?(?:[\x60"']([^\x60"'\r\n]+)[\x60"']|([^\s<>()"'\x60,]+))/gu;
  for (const match of text.matchAll(tokens)) {
    const path = (match[1] ?? match[2]).replace(/[.;!?:\]]+$/, "").replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, "");
    if (!path || path.includes("://") || /[*?]|[\\/]$/.test(path)) continue;
    if (/[\\/]/.test(path) || /\.[\w-]+$/.test(path) || /^(Makefile|Dockerfile|LICENSE|README)$/.test(path)) {
      paths.add(path);
    }
  }
  return [...paths];
}

export function withAttachments(body: string, content: string, context: AgentContext[]) {
  if (!content) return body;
  const labels = context.map(item => item.chat?.title || item.page?.name || item.path);
  return [start, JSON.stringify(labels), content, end, "", body].join("\n");
}

/** Only decode generated user prompts. Assistant replies can quote the same markers. */
export function transcriptPrompt(source: string) {
  let text = source;
  const labels: string[] = [];
  const incomplete = { text: "", labels: ["Message preview incomplete"] };
  const clipped = /(?:…|\.\.\.)\s*$/.test(source);
  // Imported conversations may still contain the provider's complete prompt.
  while (true) {
    if (text.startsWith("Follow these project rules from .ce-ade on every turn.") || text.startsWith("Follow these knowledge vault rules from .ce-ade-vault on every turn.")) {
      const boundary = /\n<!-- ce-ade-(?:tasks|mode) -->|\nSkills from the user\.|\n<!-- \/ce-ade-rules -->\r?\n+/.exec(text);
      if (!boundary) {
        if (clipped) return incomplete;
        break;
      }
      if (boundary[0].includes("/ce-ade-rules")) {
        text = text.slice(boundary.index + boundary[0].length);
        continue;
      }
      text = text.slice(boundary.index + 1);
      continue;
    }
    const block = /^<!-- ce-ade-(security|tasks|mode|plan) -->\r?\n/.exec(text);
    const skills = /^(?:Skills from the user\.|The user invoked these skills for this message\.)[^\n]*\r?\n\s*### /.test(text);
    if (!block && !skills) {
      // Memory and plugin context can precede the generated mode directive.
      const mode = /\n<!-- ce-ade-mode -->\r?\n/.exec(text);
      if (text !== source && mode && !text.startsWith(start)) {
        text = text.slice(mode.index + 1);
        continue;
      }
      break;
    }
    const name = block?.[1];
    const close = skills ? "<!-- end of skills -->" : name === "mode" || name === "plan"
      ? `<!-- /ce-ade-${name} -->` : `<!-- end of ce-ade-${name} -->`;
    const at = text.indexOf(close);
    if (at < 0) {
      if (clipped || /^<!-- ce-ade-security -->\r?\nSecurity mode:/.test(text)) return incomplete;
      break;
    }
    if (name === "tasks") labels.push("Tasks");
    if (skills && !labels.includes("Skills")) labels.push("Skills");
    text = text.slice(at + close.length).replace(/^[\r\n]+/, "");
    // The request itself can quote a prompt, including the same markers.
    if (name === "mode" && !text.startsWith("<!-- ce-ade-plan -->")) break;
  }
  while (text.startsWith(start)) {
    const normalized = text.replaceAll("\r\n", "\n");
    const at = normalized.indexOf("\n" + end);
    if (at < 0 && clipped) return incomplete;
    if (at > 0) {
      try {
        const paths: unknown = JSON.parse(normalized.split("\n", 2)[1]);
        if (Array.isArray(paths) && paths.every(path => typeof path === "string")) {
          labels.push(...paths);
          text = normalized.slice(at + end.length + 1).replace(/^\n\n/, "");
          continue;
        }
      } catch {
        // Leave malformed or hand-written blocks visible.
      }
    }
    break;
  }
  return { text, labels };
}
