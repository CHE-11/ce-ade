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
  /** The path is a directory. The prompt mentions it with a trailing slash. */
  folder?: boolean;
  /** Set when this chip is an element from the editor browser. */
  page?: { url: string; title: string; selector: string; name: string };
  /** Set when this chip is an open agent chat. `text` holds the transcript sent with the prompt. */
  chat?: { agent: string; session: string; title: string };
};

export const AGENT_CONTEXT_EVENT = "ce-ade:agent-context";
export const AGENT_FOCUS_EVENT = "ce-ade:agent-focus";

export function requestAgentFocus() {
  window.dispatchEvent(new Event(AGENT_FOCUS_EVENT));
}

export function attachToAgent(context: Omit<AgentContext, "id">) {
  window.dispatchEvent(new CustomEvent<Omit<AgentContext, "id">>(AGENT_CONTEXT_EVENT, { detail: context }));
}
