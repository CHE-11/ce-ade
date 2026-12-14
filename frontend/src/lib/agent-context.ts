/** A piece of editor context the user attached to the next agent prompt. */
export type AgentContext = {
  id: string;
  /** Project-relative path. A page element uses the page URL. */
  path: string;
  startLine: number | null;
  endLine: number | null;
  /** The selected text. Null attaches the whole file or folder by path. */
  text: string | null;
  language: string;
  /** Diagnostics reported on the attached lines when the context was captured. */
  diagnostics?: string[];
  /** The path is a directory. The prompt mentions it with a trailing slash. */
  folder?: boolean;
  /** Set when this chip is an element from the editor browser. */
  page?: { url: string; title: string; selector: string; name: string };
  /** Set when this chip is an open agent chat. `text` holds the transcript sent with the prompt. */
  chat?: { agent: string; session: string; title: string; project?: string; recordId?: string };
};

export type ProjectDrop =
  | { kind: "folders"; paths: string[] }
  | { kind: "file"; path: string }
  | { kind: "browser"; url: string; title: string }
  | { kind: "chat"; chat: NonNullable<AgentContext["chat"]> & { project: string }; closed?: boolean };

export const PROJECT_DROP_EVENT = "ce-ade-attach-project-item";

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

export function requestAgentFocus() {
  window.dispatchEvent(new Event(AGENT_FOCUS_EVENT));
}

type AgentContextInput = Omit<AgentContext, "id">;
export type AgentContextRequest = {
  contexts: AgentContextInput[];
  newChatForProject?: string;
};

export function attachToAgent(context: AgentContextInput | AgentContextInput[], newChatForProject?: string) {
  window.dispatchEvent(new CustomEvent<AgentContextRequest>(AGENT_CONTEXT_EVENT, {
    detail: { contexts: Array.isArray(context) ? context : [context], newChatForProject },
  }));
}
