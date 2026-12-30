import { useEffect, useMemo } from "react";
import { composerModels, providerModels } from "../../lib/agent-models";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { useSettings } from "../../lib/stores/settings";
import { useOnline } from "../../lib/use-online";

export function useAgentComposerModels(agent: string, remote?:import("./useComposerExecution").Execution) {
  const online = useOnline();
  const catalog = useAgentCatalog(state => state.catalog);
  const advertised = useAgentCatalog(state => remote?.catalog.providers ?? state.advertised);
  const modelsLoading = useAgentCatalog(state => state.modelsLoading);
  const modelsError = useAgentCatalog(state => state.modelsError);
  const defaultId = useSettings(state => state.agents.models[agent] ?? "");
  const hidden = useSettings(state => state.agents.hiddenModels?.[agent]);

  useEffect(() => {
    if(remote)return;
    const store = useAgentCatalog.getState();
    void store.ensureModels(online);
    const probe = store.advertised?.find(row => row.agent === agent && row.session === "ce-ade-models" && !row.cwd);
    const missingInputs = (agent === "pi" || agent === "codex") && probe?.models.every(item => !item.inputModalities);
    const stale = advertised != null && (!probe || missingInputs || probe.models.every(item => item.efforts == null));
    if (stale && !store.probing.includes(agent) && !store.probes.has(agent)) store.probeProvider(agent, false);
  }, [online, agent, advertised, remote]);

  const choices = useMemo(() => {
    const provider = providerModels(agent, remote?"":defaultId, remote?[]:catalog[agent] ?? [], advertised, catalog);
    return { ...composerModels(remote?{...provider,rows:provider.quotes}:provider, hidden), accessible: provider.accessible };
  }, [agent, defaultId, catalog, advertised, hidden, remote]);

  return { ...choices, modelsLoading:remote?false:modelsLoading, modelsError:remote?null:modelsError };
}
