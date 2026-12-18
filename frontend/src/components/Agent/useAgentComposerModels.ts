import { useEffect, useMemo } from "react";
import { composerModels, providerModels } from "../../lib/agent-models";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { useSettings } from "../../lib/stores/settings";
import { useOnline } from "../../lib/use-online";

export function useAgentComposerModels(agent: string) {
  const online = useOnline();
  const quotes = useAgentCatalog(state => state.catalog[agent]);
  const advertised = useAgentCatalog(state => state.advertised);
  const modelsLoading = useAgentCatalog(state => state.modelsLoading);
  const modelsError = useAgentCatalog(state => state.modelsError);
  const defaultId = useSettings(state => state.agents.models[agent] ?? "");
  const hidden = useSettings(state => state.agents.hiddenModels?.[agent]);

  useEffect(() => {
    useAgentCatalog.getState().ensureModels(online);
  }, [online, agent]);

  const choices = useMemo(() => {
    const provider = providerModels(agent, defaultId, quotes ?? [], advertised);
    return { ...composerModels(provider, hidden), accessible: provider.accessible };
  }, [agent, defaultId, quotes, advertised, hidden]);

  return { ...choices, modelsLoading, modelsError };
}
