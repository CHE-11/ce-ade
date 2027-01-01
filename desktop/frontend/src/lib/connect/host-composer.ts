import { useEffect, useMemo } from "react";
import type { Catalog, HostMode, Session } from "../../../../../companion/src/lib/daemon";
import type { Project, ThinkingMode } from "../../../../types/git";
import { isThinkingLevel, modelIgnore } from "../agent-models";
import { useSettings } from "../stores/settings";
import { fileName } from "../paths";
import { useComputers } from "./computers";

export type HostSettings = { mode: HostMode; model: string; thinking: ThinkingMode | null; fast?: boolean };
export type RemoteDraft = HostSettings & { host: string; workspace?: string; provider?: string };
export type FirstTurn = { text: string; settings: HostSettings; onCreated: () => void };

/** Worktrees are not separate projects. Match the portable ID before considering a unique folder name. */
export function sharedProjects(catalog: Catalog) {
  return (catalog.workspaces ?? []).flatMap((space, index) => {
    if (space.main !== index || space.managed) return [];
    const path = catalog.projects[index] || space.name;
    return [{ ...space, path, label: fileName(path) }];
  });
}

export function matchingWorkspace(rows: ReturnType<typeof sharedProjects>, project: Pick<Project, "id" | "name" | "path">) {
  const byId = project.id && rows.find(row => row.project?.toLowerCase() === project.id.toLowerCase());
  if (byId) return byId.id;
  const name = (project.name || fileName(project.path)).trim().toLowerCase();
  const matches = rows.filter(row => row.label.trim().toLowerCase() === name);
  return matches.length === 1 ? matches[0].id : "";
}

/** Both the first turn and follow-ups use the selected Agent's catalog, never the Controller's defaults. */
export function useHostOptions(host: string, session: Session | undefined, catalog: Catalog | undefined, agent: string,
  { mode, model, thinking }: HostSettings, ready: boolean, build = false) {
  const rules = useSettings(state => state.agents.modelIgnore);
  const installed = !!catalog?.providers.includes(agent) && !modelIgnore(rules, agent)("");
  const probeModels = useComputers(state => state[host]?.probeModels);
  const probe = useComputers(state => state[host]?.modelProbes[agent]);
  const canProbe = !!catalog?.refreshModels && ready && installed && !!session?.online;
  useEffect(() => {
    if (canProbe) probeModels?.(agent);
  }, [agent, canProbe, probeModels, session]);
  const models = installed ? catalog?.models?.[agent] : undefined;
  const names = catalog?.modelNames?.[agent];
  const efforts = catalog?.efforts?.[agent];
  const available = useMemo(() => (models ?? []).map(id => ({
    id, name: names?.[id] || id, inputPerMillion: NaN, outputPerMillion: NaN,
    reasoningEfforts: efforts?.[id]?.filter(isThinkingLevel),
  })), [models, names, efforts]);
  const ignored = useMemo(() => modelIgnore(rules, agent, available), [rules, agent, available]);
  const quotes = useMemo(() => available.filter(row => !ignored(row.id)), [available, ignored]);
  const originalDefault = catalog?.defaultModels?.[agent] ?? (models?.length === 1 ? models[0] : undefined);
  const defaultModel = originalDefault && !ignored(originalDefault) ? originalDefault : undefined;
  const offered = efforts?.[model || defaultModel || ""] ?? [];
  const options = [
    { id: "agent", label: "Agent", hint: "Work in the shared workspace" },
    ...(catalog?.modes ? [
      { id: "ask", label: "Ask", hint: "Answer questions, read only" },
      { id: "plan", label: "Plan", hint: "Prepare a plan, read only" },
      ...(build ? [{ id: "build", label: "Build", hint: "Implement the reviewed plan" }] : []),
    ] : []),
  ];
  const invalid = !installed || ignored(model || originalDefault || "") || !options.some(option => option.id === mode) || (!!model && !models?.includes(model)) ||
    (!!thinking && !offered.includes(thinking));
  const canFast = !!catalog?.fastModels?.[agent]?.includes(model);
  return { installed, probeModels, probe, canProbe, quotes, defaultModel, offered, options, invalid, canFast };
}

export function hostTurn(chat: string, text: string, { mode, model, thinking, fast }: HostSettings, modes: boolean) {
  return { chat, text, turn: crypto.randomUUID(), ...(modes && { mode }),
    ...(thinking && { thinking }), ...(model && { model }), ...(fast && { fast }) };
}
