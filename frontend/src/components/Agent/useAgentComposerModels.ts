import { useEffect, useMemo, useState } from "react";
import type { AgentModelGroup, AgentModelQuote, SessionModelCatalog } from "../../../../types/git";
import { advertisedModelsFor, quotesForAdvertised } from "../../lib/agent-models";
import { agentAdvertisedModels, listAgentModels } from "../../lib/git-client";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import type { SessionState } from "../../lib/stores/agents";
import { useOnline } from "../../lib/use-online";

const MODEL_CACHE_TTL_MS = 60_000;
let cachedModelGroups: { at: number; groups: AgentModelGroup[] } | null = null;
let cachedAdvertised: { at: number; sessions: SessionModelCatalog[] } | null = null;
let inflightModelGroups: Promise<AgentModelGroup[] | null> | null = null;
let inflightAdvertised: Promise<SessionModelCatalog[] | null> | null = null;

function readModelCatalogCached(agent: string): AgentModelQuote[] | null {
  const storeCatalog = useAgentCatalog.getState().catalog;
  if (storeCatalog[agent]) return storeCatalog[agent];
  if (cachedModelGroups && Date.now() - cachedModelGroups.at < MODEL_CACHE_TTL_MS) {
    return cachedModelGroups.groups.find((group) => group.agent === agent)?.models ?? [];
  }
  return null;
}

function readAdvertisedCached(): SessionModelCatalog[] | null {
  const storeAdvertised = useAgentCatalog.getState().advertised;
  if (storeAdvertised) return storeAdvertised;
  if (cachedAdvertised && Date.now() - cachedAdvertised.at < MODEL_CACHE_TTL_MS) {
    return cachedAdvertised.sessions;
  }
  return null;
}

function loadModelGroupsShared() {
  if (cachedModelGroups && Date.now() - cachedModelGroups.at < MODEL_CACHE_TTL_MS) {
    return Promise.resolve(cachedModelGroups.groups);
  }
  if (!inflightModelGroups) {
    inflightModelGroups = listAgentModels(false)
      .then((groups) => {
        cachedModelGroups = { at: Date.now(), groups };
        return groups;
      })
      .finally(() => {
        inflightModelGroups = null;
      });
  }
  return inflightModelGroups;
}

function loadAdvertisedShared() {
  if (cachedAdvertised && Date.now() - cachedAdvertised.at < MODEL_CACHE_TTL_MS) {
    return Promise.resolve(cachedAdvertised.sessions);
  }
  if (!inflightAdvertised) {
    inflightAdvertised = agentAdvertisedModels()
      .then((sessions) => {
        cachedAdvertised = { at: Date.now(), sessions };
        return sessions;
      })
      .catch(() => null)
      .finally(() => {
        inflightAdvertised = null;
      });
  }
  return inflightAdvertised;
}

export function useAgentComposerModels({ agent, project, session, model, hiddenModels, running, visible }: {
  agent: string;
  project: string | null;
  session: Pick<SessionState, "name" | "recordId"> | null;
  model: string;
  hiddenModels: string[] | undefined;
  running: boolean;
  visible: boolean;
}) {
  const [quotes, setQuotes] = useState<AgentModelQuote[]>(() => readModelCatalogCached(agent) ?? []);
  const [advertised, setAdvertised] = useState<SessionModelCatalog[] | null>(() => readAdvertisedCached());
  const [modelsLoading, setModelsLoading] = useState(() => readModelCatalogCached(agent) === null && readAdvertisedCached() === null);
  const online = useOnline();
  const [modelsError, setModelsError] = useState<string | null>(null);

  const accessible = useMemo(
    () => (advertised == null ? null : advertisedModelsFor(advertised, agent, session ? { name: session.name, cwd: project } : undefined)),
    [advertised, agent, session?.name, project],
  );
  const catalog = useMemo(() => {
    if (modelsLoading) return [];
    const offered = quotesForAdvertised(quotes, accessible);
    if (!hiddenModels?.length) return offered;
    const hidden = new Set(hiddenModels);
    return offered.filter((item) => item.id === model || !hidden.has(item.id));
  }, [modelsLoading, quotes, accessible, hiddenModels, model]);
  const modelUnavailable = Boolean(model && accessible && !accessible.some((item) => item.id === model));

  useEffect(() => {
    let cancelled = false;
    const cachedQuotes = readModelCatalogCached(agent);
    const cachedAdv = readAdvertisedCached();
    if (cachedQuotes && cachedAdv) {
      setQuotes(cachedQuotes);
      setAdvertised(cachedAdv);
      setModelsLoading(false);
      setModelsError(null);
      return;
    }
    setModelsLoading(true);
    setModelsError(null);
    const catalogPromise: Promise<AgentModelGroup[] | null> = cachedQuotes ? Promise.resolve(null) : online ? loadModelGroupsShared() : Promise.resolve(null);
    void Promise.all([
      catalogPromise.then(
        (groups) => groups,
        (caught: unknown) => {
          if (!cancelled) {
            setQuotes([]);
            setModelsError(caught instanceof Error ? caught.message : String(caught));
          }
          return null;
        },
      ),
      cachedAdv ? Promise.resolve(cachedAdv) : loadAdvertisedShared(),
    ]).then(([groups, sessions]) => {
      if (cancelled) return;
      if (cachedQuotes) setQuotes(cachedQuotes);
      else if (groups) setQuotes(groups.find((group) => group.agent === agent)?.models ?? []);
      setAdvertised(sessions);
      setModelsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [agent, session?.name, session?.recordId, online]);

  useEffect(() => {
    if (running || !visible) return;
    if (cachedAdvertised && Date.now() - cachedAdvertised.at < MODEL_CACHE_TTL_MS) return;
    let cancelled = false;
    void loadAdvertisedShared().then((sessions) => {
      if (!cancelled && sessions) setAdvertised(sessions);
    });
    return () => {
      cancelled = true;
    };
  }, [running, visible, agent, session?.name]);

  return { accessible, catalog, modelsLoading, modelsError, modelUnavailable };
}
