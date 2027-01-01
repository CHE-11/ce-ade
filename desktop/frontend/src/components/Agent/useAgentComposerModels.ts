import { useEffect, useMemo } from "react";
import { composerModels, providerModels } from "../../lib/agent-models";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { useSettings } from "../../lib/stores/settings";
import { useOnline } from "../../lib/use-online";

export function useAgentComposerModels(agent: string) {
  const online = useOnline();
  const catalog = useAgentCatalog(state => state.catalog);
  const advertised = useAgentCatalog(state => state.advertised);
  const modelsLoading = useAgentCatalog(state => state.modelsLoading);
  const modelsError = useAgentCatalog(state => state.modelsError);
  const defaultId = useSettings(state => state.agents.models[agent] ?? "");
  const hidden = useSettings(state => state.agents.hiddenModels?.[agent]);
  const ignore = useSettings(state => state.agents.modelIgnore);

  useEffect(() => {
    const store = useAgentCatalog.getState();
    void store.ensureModels(online);
    const probe = store.advertised?.find(row => row.agent === agent && row.session === "ce-ade-models" && !row.cwd);
    const missingInputs = (agent === "pi" || agent === "codex") && probe?.models.every(item => !item.inputModalities);
    const stale = advertised != null && (!probe || missingInputs || probe.models.every(item => item.efforts == null));
    if (stale && !store.probing.includes(agent) && !store.probes.has(agent)) store.probeProvider(agent, false);
  }, [online, agent, advertised]);

  const choices = useMemo(() => {
    const provider = providerModels(agent, defaultId, catalog[agent] ?? [], advertised, catalog, ignore);
    return { ...composerModels(provider, hidden), accessible: provider.accessible, ignored: provider.ignored };
  }, [agent, defaultId, catalog, advertised, hidden, ignore]);

  return { ...choices, modelsLoading, modelsError };
}
