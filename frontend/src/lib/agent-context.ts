/** A piece of editor context the user attached to the next agent prompt. */
export type AgentContext = {
  id: string;
  /** Project-relative path. */
  path: string;
  startLine: number | null;
  endLine: number | null;
  /** The selected text. Null attaches the whole file by path. */
  text: string | null;
  language: string;
};

export const AGENT_CONTEXT_EVENT = "ce-ade:agent-context";

export function attachToAgent(context: Omit<AgentContext, "id">) {
  window.dispatchEvent(new CustomEvent<Omit<AgentContext, "id">>(AGENT_CONTEXT_EVENT, { detail: context }));
}
