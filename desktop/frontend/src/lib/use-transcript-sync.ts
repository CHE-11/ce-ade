import { useEffect } from "react";
import { BUILTIN_AGENTS, selectableAgents } from "./agent-models";
import { agentTranscripts, transcriptSettings } from "./git-client";
import { useAgents } from "./stores/agents";
import { useSettings } from "./stores/settings";

// Run independently of which panels are mounted. Per-turn saves live in the agent store.
export function useTranscriptSync(project: string | null, folder?: string) {
  const runtime = useAgents(state => state.runtime);
  const agents = useSettings(state => state.agents);
  const names = selectableAgents([
    ...(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS),
    ...agents.customAgents.map(agent => agent.name.trim()).filter(Boolean),
  ], agents.enabledAgents).join("\0");

  useEffect(() => {
    if (!project || !folder || !names || !runtime) return;
    let generation = 0;
    async function sync(path: string) {
      const request = ++generation;
      try {
        const info = await transcriptSettings();
        if (request !== generation || !info.autoTranscripts || info.path !== folder) return;
        await agentTranscripts(path, names.split("\0"), undefined, undefined, info.path);
      } catch (error) {
        if (request === generation && useAgents.getState().project === path) {
          useAgents.setState({ notice: "Could not save existing agent chats. " + String(error) });
        }
      }
    }
    const start = () => void sync(project);
    start();
    window.addEventListener("transcript-settings-changed", start);
    return () => {
      generation++;
      window.removeEventListener("transcript-settings-changed", start);
    };
  }, [project, folder, names, !!runtime]);
}
