import { useMemo } from "react";
import { AGENT_FLUSH_DRAFT_EVENT, requestAgentFocus } from "./agent-context";
import { selectableAgents } from "./agent-models";
import { createOrchestrator } from "./git-client";
import { sameProject } from "./paths";
import { useAgents } from "./stores/agents";
import { useEditor } from "./stores/editor";
import { useSettings } from "./stores/settings";
export { activeRun } from "./orchestrator-lifecycle";

export const compatibleHarness = (name: string) => ["pi", "claude", "codex"].includes(name);

export function useOrchestratorAvailability() {
  const runtime = useAgents(s => s.runtime);
  const settings = useSettings(s => s.agents);
  return useMemo(() => {
    if (!runtime?.ready) return "The agent runtime is not ready";
    if (settings.permissionMode === "policy") return "Orchestrator cannot override a custom permission policy";
    if (!runtime.orchestratorHarnesses?.length) return "Install Pi, Claude or Codex to create an Orchestrator";
    if (!selectableAgents(runtime.orchestratorHarnesses, settings.enabledAgents, settings.agentOrder, settings.modelIgnore).some(compatibleHarness)) return "Enable an installed Pi, Claude or Codex harness to create an Orchestrator";
    return undefined;
  }, [runtime, settings]);
}

export async function openNewOrchestrator(group = useEditor.getState().activeGroup, preferred?: string) {
  const agents = useAgents.getState();
  const project = useEditor.getState().project;
  if (!project || !agents.project || !sameProject(agents.project, project) || !agents.runtime?.ready) return;
  const settings = useSettings.getState().agents;
  if (settings.permissionMode === "policy") return agents.showNotice("Orchestrator cannot override a custom permission policy");
  const available = selectableAgents(agents.runtime.orchestratorHarnesses ?? [], settings.enabledAgents, settings.agentOrder, settings.modelIgnore).filter(compatibleHarness);
  const agent = [preferred, agents.active.agent, settings.defaultAgent, ...available].find((a): a is string => !!a && available.includes(a));
  if (!agent) return agents.showNotice("No compatible harnesses enabled");
  window.dispatchEvent(new Event(AGENT_FLUSH_DRAFT_EVENT));
  try {
    const record = await createOrchestrator(project, agent);
    const editor = useEditor.getState();
    if (editor.project !== project || useAgents.getState().project !== project || !editor.groups.some(g => g.id === group)) return;
    agents.select(agent, record.name, record.recordId);
    editor.openAgent(agent, record.name, { group });
    void agents.refreshSessions();
    requestAgentFocus();
  } catch (error) {
    if (useEditor.getState().project === project) agents.showNotice(String(error));
  }
}
