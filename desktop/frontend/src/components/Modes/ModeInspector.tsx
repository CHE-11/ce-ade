import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Copy,
  GitFork,
  Link2,
  PanelRightClose,
  Plus,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { SECURITY_PROVIDERS, SECURITY_TOOLS, securityProblem, securityRoles, securityToolIds } from "../../lib/agent-modes";
import { memo, useEffect, useMemo, useState } from "react";
import type {
  AgentModelQuote,
  ModeDefinition,
  ModeEdgeWhen,
  ModeNode,
  ModeNodeKind,
  ModePermission,
  ThinkingMode,
} from "../../../../types/git";
import { MODE_TOOLS, engineOf, isBuiltinModified, slugModeId } from "../../lib/agent-modes";
import { THINKING_LEVELS, offeredThinking } from "../../lib/agent-models";
import { AGENT_PERMISSIONS } from "../../lib/agent-security";
import { cn } from "../../lib/cn";
import { canAddEdge } from "../../lib/mode-graph";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { Combobox } from "../Combobox";
import { ModelCombobox } from "../Settings/ModelCombobox";
import { ThinkingLevelIcon } from "../ThinkingLevelIcon";
import {
  EDGE_CONDITIONS,
  EDITABLE_NODE_KINDS,
  NODE_KIND_META,
  NodeKindIcon,
  ProviderGlyph,
  edgeConditionMeta,
  engineLabel,
} from "./mode-ui";

export type InspectorTab = "step" | "mode";

type ModeInspectorProps = {
  sid: (id: string) => string;
  draft: ModeDefinition;
  node: ModeNode | null;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  providers: readonly string[];
  defaultAgent: string;
  providerLabel: (agent: string) => string;
  modelsForProvider: (agent: string) => { models: AgentModelQuote[]; ignored: (id: string) => boolean };
  editable: boolean;
  onPatchMode: (update: Partial<ModeDefinition>) => void;
  onPatchNode: (update: Partial<ModeNode>) => void;
  onSelectNode: (id: string) => void;
  onDuplicateNode: (id: string, placement: "sequential" | "parallel") => void;
  onRemoveNode: (id: string) => void;
  onMoveNode: (id: string, direction: -1 | 1) => void;
  onAddEdge: (from: string, to: string, when: ModeEdgeWhen) => void;
  onUpdateEdge: (from: string, to: string, when: ModeEdgeWhen) => void;
  onRemoveEdge: (from: string, to: string) => void;
  onCloneEditable: () => void;
  onCollapse?: () => void;
  width?: number;
  className?: string;
};

const field = "w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-sky-500";
const sectionTitle = "text-[10px] font-semibold uppercase tracking-wide text-zinc-500";
const iconAction = "flex size-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:opacity-40";

const OUTCOME_HINTS: { token: string; label: string }[] = [
  { token: "FIX", label: "Insert FIX prefix guidance" },
  { token: "ESCALATE", label: "Insert ESCALATE prefix guidance" },
  { token: "FAILED", label: "Insert FAILED prefix guidance" },
];

export const ModeInspector = memo(function ModeInspector({
  sid,
  draft,
  node,
  tab,
  onTabChange,
  providers,
  defaultAgent,
  providerLabel,
  modelsForProvider,
  editable,
  onPatchMode,
  onPatchNode,
  onSelectNode,
  onDuplicateNode,
  onRemoveNode,
  onMoveNode,
  onAddEdge,
  onUpdateEdge,
  onRemoveEdge,
  onCloneEditable,
  onCollapse,
  width,
  className,
}: ModeInspectorProps) {
  const advertised = useAgentCatalog((state) => state.advertised);
  const modelsLoading = useAgentCatalog((state) => state.modelsLoading);
  const probing = useAgentCatalog((state) => state.probing);
  const probeProvider = useAgentCatalog((state) => state.probeProvider);

  const [newEdgeTarget, setNewEdgeTarget] = useState("");
  const [newEdgeWhen, setNewEdgeWhen] = useState<ModeEdgeWhen>("always");

  const validTargets = useMemo(() => {
    if (!node) return [];
    return draft.graph.nodes.filter((candidate) => canAddEdge(draft.graph, node.id, candidate.id));
  }, [draft.graph, node]);

  useEffect(() => {
    if (!validTargets.some((item) => item.id === newEdgeTarget)) {
      setNewEdgeTarget(validTargets[0]?.id ?? "");
    }
  }, [validTargets, newEdgeTarget]);

  const modeProviderForModels = draft.provider?.trim() || defaultAgent;
  const modeModels = useMemo(() => modelsForProvider(modeProviderForModels), [modelsForProvider, modeProviderForModels]);
  const modeOfferedThinking = useMemo(
    () => offeredThinking(advertised, modeProviderForModels, draft.model ?? ""),
    [advertised, modeProviderForModels, draft.model],
  );

  const nodeProviderForModels = node?.kind === "finish"
    ? defaultAgent
    : (node?.provider?.trim() || draft.provider?.trim() || defaultAgent);
  const nodeModels = useMemo(() => modelsForProvider(nodeProviderForModels), [modelsForProvider, nodeProviderForModels]);
  const nodeOfferedThinking = useMemo(
    () => offeredThinking(advertised, nodeProviderForModels, node?.model ?? ""),
    [advertised, nodeProviderForModels, node?.model],
  );

  const nodeMeta = node ? NODE_KIND_META[node.kind] : null;
  const isEngine = node?.kind === "engine";
  const isFinish = node?.kind === "finish";
  const canEditStructure = editable && !isEngine && !isFinish;
  const canRemoveStep = canEditStructure && draft.graph.nodes.length > 2;
  const forcedReadOnly = node?.kind === "review" || node?.kind === "verify";

  const incomingEdges = useMemo(
    () => (node ? draft.graph.edges.filter((edge) => edge.to === node.id) : []),
    [draft.graph.edges, node],
  );
  const outgoingEdges = useMemo(
    () => (node ? draft.graph.edges.filter((edge) => edge.from === node.id) : []),
    [draft.graph.edges, node],
  );

  const providerIconFor = (value: string) =>
    value ? <ProviderGlyph id={sid(`provider-opt-${value}`)} agent={value} label={providerLabel(value)} size="xs" /> : null;

  const thinkingIconFor = (value: string) =>
    <ThinkingLevelIcon id={sid(`thinking-opt-${value || "inherit"}`)} level={(value || null) as ThinkingMode | null} size={13} />;

  const appendOutcomeHint = (token: string) => {
    if (!node) return;
    const suffix = `Start your reply with ${token} if this branch should trigger.`;
    const current = node.instruction.trim();
    const next = current ? `${current}\n${suffix}` : suffix;
    onPatchNode({ instruction: next });
  };

  const security = draft.id === "security-test";
  const renderReviewSettings = () => {
    const roles = securityRoles(draft);
    const error = securityProblem(draft, providers);
    const tools = draft.tools ?? [];
    return <div id={sid("security-settings")} className="space-y-3 p-3">
      <fieldset id={sid("security-tools")} className="min-w-0 space-y-2" aria-describedby={sid("security-tools-hint")}>
        <legend id={sid("security-tools-title")} className="float-left text-xs font-medium">Read-only tools</legend>
        <button id={sid("security-tools-all")} type="button"
          className="ml-auto block rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500"
          onClick={() => onPatchMode({ tools: tools.length ? [] : [...securityToolIds] })}>
          {tools.length ? "Clear all" : "Enable all"}
        </button>
        <div id={sid("security-tool-options")} className="grid clear-both grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-x-2">
          {SECURITY_TOOLS.map(tool => (
            <label id={sid(`security-${tool.id}-label`)} key={tool.id}
              className="flex min-h-6 cursor-pointer items-center gap-1.5 rounded px-1 text-[11px] text-zinc-300 hover:bg-zinc-800">
              <input id={sid(`security-${tool.id}`)} type="checkbox"
                className="shrink-0 focus-visible:outline-2 focus-visible:outline-sky-500"
                checked={tools.includes(tool.id)}
                onChange={event => onPatchMode({ tools: securityToolIds.filter(id =>
                  id === tool.id ? event.target.checked : tools.includes(id)) })} />
              {tool.label}
            </label>
          ))}
        </div>
        <p id={sid("security-tools-hint")} className="text-[11px] leading-4 text-zinc-400">
          {tools.length
            ? "Both reviewers and the finalizer can request filtered context from this repository. No edits or shell commands."
            : "Snapshot only. All three roles receive the filtered changes without additional tools."}
        </p>
      </fieldset>
      {error && <p id={sid("security-error")} role="status" className="text-xs text-amber-300">{error}</p>}
      {roles.map(role => {
        const update = (change: Partial<ModeNode>) => onPatchMode({ graph: { ...draft.graph,
          nodes: draft.graph.nodes.map(item => item.id === role.id ? { ...item, ...change } : item) } });
        const provider = role.provider || "";
        const levels = offeredThinking(advertised, provider, role.model || "");
        const loading = probing.includes(provider);
        return <fieldset id={sid(role.id + "-settings")} key={role.id} className="min-w-0 space-y-2 border-t border-zinc-800 pt-2">
          <legend id={sid(role.id + "-title")} className="pr-2 font-medium">{role.title}</legend>
          <div id={sid(role.id + "-row")} className="flex items-center gap-1">
            <Combobox id={sid(role.id + "-provider")} aria-label={role.title + " provider"} value={provider}
              iconFor={providerIconFor} className="min-w-0 flex-1"
              onValueChange={value => update({ provider: value || null, model: null, thinking: null })}>
              <option id={sid(role.id + "-empty")} value="">Choose provider</option>
              {SECURITY_PROVIDERS.map(id => {
                const taken = roles.find(other => other !== role && other.provider === id);
                const reason = !providers.includes(id) ? "disabled" : taken?.title;
                return <option id={sid(role.id + "-" + id)} key={id} value={id} disabled={!!reason}>{providerLabel(id)}{reason ? " · " + reason : ""}</option>;
              })}
            </Combobox>
            <button id={sid(role.id + "-refresh")} type="button" className={iconAction} title="Refresh models" aria-label={"Refresh " + role.title + " models"}
              disabled={!provider || loading} onClick={() => probeProvider(provider, false)}>
              <RefreshCw size={12} className={cn(loading && "motion-safe:animate-spin")} />
            </button>
          </div>
          <ModelCombobox id={sid(role.id + "-model")} {...modelsForProvider(provider)}
            value={role.model ?? ""} loading={modelsLoading || loading} disabled={!provider} dense allowCustom
            emptyLabel="Provider default model" onChange={model => update({ model: model || null, thinking: null })} />
          <Combobox id={sid(role.id + "-thinking")} aria-label={role.title + " reasoning"} value={role.thinking ?? ""}
            className="w-full" disabled={!provider} iconFor={thinkingIconFor}
            onValueChange={value => update({ thinking: (value || null) as ThinkingMode | null })}>
            <option id={sid(role.id + "-default")} value="">Default reasoning</option>
            {THINKING_LEVELS.map(level => <option id={sid(role.id + "-" + level.id)} key={level.id} value={level.id}
              disabled={levels != null && !levels.includes(level.id)}>{level.label}</option>)}
          </Combobox>
        </fieldset>;
      })}
    </div>;
  };

  const renderStepTab = () => {
    if (!node || !nodeMeta) {
      return (
        <div id={sid("modes-inspector-no-step")} className="p-4 text-center text-xs text-zinc-500">
          Select a step on the flowchart to inspect and edit its provider, model, instruction, and branches.
        </div>
      );
    }

    const activeProviderProbing = probing.includes(nodeProviderForModels);
    const inheritedLabel = draft.provider?.trim()
      ? `Inherit mode default (${providerLabel(draft.provider.trim())})`
      : "Inherit chat provider";

    return (
      <div id={sid("modes-node")} className="space-y-4 p-3">
        <div id={sid("modes-node-titlebar")} className="flex items-start gap-2">
          <div id={sid("modes-node-identity")} className="min-w-0 flex-1">
            <div id={sid("modes-node-heading-row")} className="flex items-center gap-1.5">
              <NodeKindIcon id={sid("modes-node-heading-icon")} kind={node.kind} size={14} />
              <h3 id={sid("modes-node-heading")} className="truncate text-xs font-semibold text-zinc-100">
                {node.title || node.id}
              </h3>
            </div>
            <div id={sid("modes-node-sub")} className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-500">
              <span id={sid("modes-node-id")} className="font-mono">{node.id}</span>
              <span id={sid("modes-node-sep")}>·</span>
              <span id={sid("modes-node-kind-desc")}>{nodeMeta.label}</span>
            </div>
          </div>
          {canEditStructure ? (
            <div id={sid("modes-node-actions")} className="flex shrink-0 items-center gap-0.5">
              <button id={sid("modes-node-move-up")} type="button" className={iconAction} title="Move earlier" aria-label="Move step earlier" onClick={() => onMoveNode(node.id, -1)}>
                <ArrowUp id={sid("modes-node-move-up-icon")} size={13} />
              </button>
              <button id={sid("modes-node-move-down")} type="button" className={iconAction} title="Move later" aria-label="Move step later" onClick={() => onMoveNode(node.id, 1)}>
                <ArrowDown id={sid("modes-node-move-down-icon")} size={13} />
              </button>
              <button id={sid("modes-node-dup")} type="button" className={iconAction} title="Duplicate as parallel branch" aria-label="Duplicate as parallel branch" onClick={() => onDuplicateNode(node.id, "parallel")}>
                <GitFork id={sid("modes-node-dup-icon")} size={13} />
              </button>
              <button id={sid("modes-node-copy")} type="button" className={iconAction} title="Duplicate after this step" aria-label="Duplicate after this step" onClick={() => onDuplicateNode(node.id, "sequential")}>
                <Copy id={sid("modes-node-copy-icon")} size={13} />
              </button>
              <button
                id={sid("modes-node-remove")}
                type="button"
                disabled={!canRemoveStep}
                className={cn(iconAction, "hover:text-red-300")}
                title={canRemoveStep ? "Remove step" : "A mode needs at least one step besides Finish"}
                aria-label="Remove step"
                onClick={() => onRemoveNode(node.id)}
              >
                <Trash2 id={sid("modes-node-remove-icon")} size={13} />
              </button>
            </div>
          ) : null}
        </div>

        {isEngine ? (
          <div id={sid("modes-node-engine-note")} className="space-y-2 rounded-md border border-amber-900/70 bg-amber-950/35 p-2.5 text-[11px] text-amber-200">
            <p id={sid("modes-node-engine-text")}>
              This step represents ce-ade&apos;s built-in {node.engine} orchestrator. Clone the mode to convert it into a fully editable multi-provider pipeline.
            </p>
            <button
              id={sid("modes-node-engine-clone")}
              type="button"
              onClick={onCloneEditable}
              className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-950 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-900/70"
            >
              <Copy id={sid("modes-node-engine-clone-icon")} size={11} />
              <span id={sid("modes-node-engine-clone-label")}>Clone as editable pipeline</span>
            </button>
          </div>
        ) : null}

        <div id={sid("modes-node-basics")} className="space-y-2.5">
          <label id={sid("modes-node-label-title")} className="block text-[11px] text-zinc-400">
            Title
            <input
              id={sid("modes-node-title")}
              className={cn(field, "mt-1")}
              value={node.title}
              disabled={isEngine}
              onChange={(event) => onPatchNode({ title: event.target.value })}
            />
          </label>

          {!isFinish && !isEngine ? (
            <div id={sid("modes-node-kind-wrap")} className="space-y-1">
              <span id={sid("modes-node-kind-label")} className="block text-[11px] text-zinc-400">Step role</span>
              <Combobox
                id={sid("modes-node-kind")}
                aria-label="Step role"
                value={node.kind}
                disabled={!editable}
                className="w-full"
                onValueChange={(value) => {
                  const nextKind = value as ModeNodeKind;
                  onPatchNode({
                    kind: nextKind,
                    permission: nextKind === "review" || nextKind === "verify" ? "read-project-strict" : node.permission,
                    ...(nextKind === "jev" ? { provider: null, model: null, thinking: null, instruction: "" } : {}),
                    isolate: nextKind === "parallel" || nextKind === "join" || nextKind === "jev" ? false : node.isolate,
                  });
                }}
              >
                {EDITABLE_NODE_KINDS.filter(kind => kind !== "jev" || node.kind === "jev" ||
                  (!draft.graph.nodes.some(step => step.kind === "jev") && !draft.graph.edges.some(edge => edge.to === node.id))
                ).map((kind) => (
                  <option id={sid(`modes-node-kind-${kind}`)} key={kind} value={kind}>
                    {NODE_KIND_META[kind].label}
                  </option>
                ))}
              </Combobox>
              <p id={sid("modes-node-kind-hint")} className="text-[10px] leading-4 text-zinc-500">
                {nodeMeta.hint}
              </p>
            </div>
          ) : null}
        </div>

        {nodeMeta.runsAgent ? (
          <section id={sid("modes-node-agent-section")} className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
            <div id={sid("modes-node-agent-head")} className="flex items-center justify-between gap-2">
              <span id={sid("modes-node-agent-title")} className={sectionTitle}>Agent &amp; model</span>
              {!isFinish ? (
                <button
                  id={sid("modes-node-probe")}
                  type="button"
                  disabled={activeProviderProbing}
                  onClick={() => probeProvider(nodeProviderForModels, false)}
                  title={`Refresh available models for ${providerLabel(nodeProviderForModels)}`}
                  aria-label={`Refresh models for ${providerLabel(nodeProviderForModels)}`}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
                >
                  <RefreshCw id={sid("modes-node-probe-icon")} size={10} className={cn(activeProviderProbing && "motion-safe:animate-spin")} />
                  <span id={sid("modes-node-probe-label")}>Refresh</span>
                </button>
              ) : null}
            </div>

            {isFinish ? (
              <p id={sid("modes-node-finish-provider-note")} className="text-[11px] leading-4 text-zinc-400">
                Final reply always runs in the active chat&apos;s provider and session. You can still override its model, thinking level, or prompt below.
              </p>
            ) : (
              <div id={sid("modes-node-provider-wrap")} className="space-y-1">
                <span id={sid("modes-node-label-provider")} className="block text-[11px] text-zinc-400">Provider / agent</span>
                <Combobox
                  id={sid("modes-node-provider")}
                  aria-label="Step provider or agent"
                  value={node.provider ?? ""}
                  iconFor={providerIconFor}
                  className="w-full"
                  onValueChange={(value) => {
                    const nextProvider = value || null;
                    const switched = (node.provider ?? null) !== nextProvider;
                    onPatchNode({
                      provider: nextProvider,
                      model: switched ? null : node.model,
                      isolate: nextProvider ? true : node.isolate,
                    });
                  }}
                >
                  <option id={sid("modes-node-provider-inherit")} value="">{inheritedLabel}</option>
                  {providers.map((provider) => (
                    <option id={sid(`modes-node-provider-${provider}`)} key={provider} value={provider}>
                      {providerLabel(provider)}
                    </option>
                  ))}
                </Combobox>
              </div>
            )}

            <div id={sid("modes-node-model-wrap")} className="space-y-1">
              <span id={sid("modes-node-label-model")} className="block text-[11px] text-zinc-400">
                {node.kind === "finish"
                  ? "Model (active chat provider)"
                  : node.provider?.trim()
                    ? `Model (${providerLabel(node.provider.trim())})`
                    : draft.provider?.trim()
                      ? `Model (${providerLabel(draft.provider.trim())})`
                      : "Model (chat provider)"}
              </span>
              <ModelCombobox
                id={sid("modes-node-model")}
                value={node.model ?? ""}
                {...nodeModels}
                loading={modelsLoading || activeProviderProbing}
                disabled={false}
                dense
                allowCustom
                emptyLabel="Inherit provider default"
                onChange={(nextModel) => onPatchNode({ model: nextModel || null })}
              />
            </div>

            <div id={sid("modes-node-thinking-wrap")} className="space-y-1">
              <span id={sid("modes-node-label-thinking")} className="block text-[11px] text-zinc-400">Thinking</span>
              <Combobox
                id={sid("modes-node-thinking")}
                aria-label="Step thinking level"
                value={node.thinking ?? ""}
                iconFor={thinkingIconFor}
                className="w-full"
                onValueChange={(value) => onPatchNode({ thinking: (value || null) as ThinkingMode | null })}
              >
                <option id={sid("modes-node-thinking-inherit")} value="">Inherit default</option>
                {THINKING_LEVELS.map((level) => {
                  const unavailable = nodeOfferedThinking != null && !nodeOfferedThinking.includes(level.id);
                  return (
                    <option
                      id={sid(`modes-node-thinking-${level.id}`)}
                      key={level.id}
                      value={level.id}
                      disabled={unavailable}
                    >
                      {level.label}
                    </option>
                  );
                })}
              </Combobox>
            </div>
          </section>
        ) : null}

        {!isEngine ? (
          <div id={sid("modes-node-instruction-wrap")} className="space-y-1.5">
            <label id={sid("modes-node-label-instruction")} className="block text-[11px] text-zinc-400">
              Forced instruction
              <textarea
                id={sid("modes-node-instruction")}
                className={cn(field, "mt-1 min-h-28 resize-y font-sans leading-5")}
                value={node.instruction}
                placeholder="Tell this step exactly what to inspect, change, or output…"
                onChange={(event) => onPatchNode({ instruction: event.target.value })}
              />
            </label>
            {node.kind === "review" || node.kind === "verify" || node.kind === "route" || outgoingEdges.some((edge) => edge.when !== "always") ? (
              <div id={sid("modes-node-outcome-hints")} className="flex flex-wrap items-center gap-1">
                <span id={sid("modes-node-outcome-label")} className="text-[10px] text-zinc-500">Branch triggers:</span>
                {OUTCOME_HINTS.map((item) => (
                  <button
                    id={sid(`modes-node-outcome-${item.token.toLowerCase()}`)}
                    key={item.token}
                    type="button"
                    title={item.label}
                    onClick={() => appendOutcomeHint(item.token)}
                    className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                  >
                    + {item.token}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {nodeMeta.runsAgent ? (
          <section id={sid("modes-node-security")} className="space-y-2.5 border-t border-zinc-800 pt-3">
            <div id={sid("modes-node-security-title")} className={sectionTitle}>Permissions &amp; isolation</div>
            {forcedReadOnly ? (
              <div id={sid("modes-node-ro-note")} className="flex items-center gap-2 rounded-md border border-emerald-600/40 bg-emerald-950/35 px-2.5 py-1.5 text-[11px] text-emerald-300">
                <Shield id={sid("modes-node-ro-icon")} size={13} className="shrink-0" />
                <span id={sid("modes-node-ro-text")}>{nodeMeta.label} steps always run in Read Only mode.</span>
              </div>
            ) : (
              <div id={sid("modes-node-perm-wrap")} className="space-y-1">
                <span id={sid("modes-node-label-permission")} className="block text-[11px] text-zinc-400">Step permission</span>
                <Combobox
                  id={sid("modes-node-permission")}
                  aria-label="Step permission"
                  value={node.permission}
                  className="w-full"
                  onValueChange={(value) => onPatchNode({ permission: value as ModePermission })}
                >
                  <option id={sid("modes-node-permission-inherit")} value="inherit">Inherit mode / chat permission</option>
                  {AGENT_PERMISSIONS.map((item) => (
                    <option id={sid(`modes-node-permission-${item.mode}`)} key={item.mode} value={item.mode}>
                      {item.label}
                    </option>
                  ))}
                </Combobox>
              </div>
            )}

            {!isFinish ? (
              <label id={sid("modes-node-isolate")} className="flex cursor-pointer items-start gap-2 rounded-md border border-zinc-800/80 bg-zinc-900/30 px-2.5 py-2">
                <input
                  id={sid("modes-node-isolate-input")}
                  type="checkbox"
                  checked={node.isolate}
                  onChange={(event) => onPatchNode({ isolate: event.target.checked })}
                  className="mt-0.5 size-3.5 accent-sky-500"
                />
                <span id={sid("modes-node-isolate-copy")} className="min-w-0 flex-1">
                  <span id={sid("modes-node-isolate-title")} className="block text-xs font-medium text-zinc-200">Run in a private session</span>
                  <span id={sid("modes-node-isolate-hint")} className="block text-[10px] leading-4 text-zinc-500">
                    Keeps this step&apos;s transcript separate and lets it run on its own provider.
                  </span>
                </span>
              </label>
            ) : null}

            <fieldset id={sid("modes-node-tools")} className="space-y-1.5">
              <legend id={sid("modes-node-tools-legend")} className="text-[11px] text-zinc-400">Step tools</legend>
              <label id={sid("modes-node-tools-inherit")} className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  id={sid("modes-node-tools-inherit-input")}
                  type="checkbox"
                  checked={node.tools == null}
                  onChange={(event) => onPatchNode({ tools: event.target.checked ? null : (draft.tools ? [...draft.tools] : MODE_TOOLS.map((item) => item.id)) })}
                  className="size-3.5 accent-sky-500"
                />
                Inherit mode tools
              </label>
              {node.tools ? (
                <div id={sid("modes-node-tools-grid")} className="grid grid-cols-2 gap-1 pl-1">
                  {MODE_TOOLS.map((tool) => (
                    <label id={sid(`modes-node-tool-${tool.id}`)} key={tool.id} className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-300">
                      <input
                        id={sid(`modes-node-tool-${tool.id}-input`)}
                        type="checkbox"
                        checked={node.tools?.includes(tool.id) === true}
                        onChange={(event) => onPatchNode({
                          tools: event.target.checked
                            ? [...(node.tools ?? []), tool.id]
                            : (node.tools ?? []).filter((item) => item !== tool.id),
                        })}
                        className="size-3.5 accent-sky-500"
                      />
                      {tool.label}
                    </label>
                  ))}
                </div>
              ) : null}
            </fieldset>
          </section>
        ) : null}

        <section id={sid("modes-node-connections")} className="space-y-2.5 border-t border-zinc-800 pt-3">
          <div id={sid("modes-node-connections-head")} className="flex items-center gap-1.5">
            <Link2 id={sid("modes-node-connections-icon")} size={12} className="text-zinc-500" />
            <span id={sid("modes-node-connections-title")} className={sectionTitle}>Connections &amp; branching</span>
          </div>

          {incomingEdges.length > 0 ? (
            <div id={sid("modes-node-incoming")} className="space-y-1">
              <span id={sid("modes-node-incoming-label")} className="block text-[10px] text-zinc-500">Runs after</span>
              <div id={sid("modes-node-incoming-list")} className="flex flex-wrap gap-1">
                {incomingEdges.map((edge) => {
                  const source = draft.graph.nodes.find((item) => item.id === edge.from);
                  const cond = edgeConditionMeta(edge.when);
                  return (
                    <button
                      id={sid(`modes-node-in-${edge.from}`)}
                      key={`${edge.from}-${edge.to}`}
                      type="button"
                      onClick={() => onSelectNode(edge.from)}
                      className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] hover:border-sky-500", cond.badgeClass)}
                    >
                      <span id={sid(`modes-node-in-${edge.from}-name`)}>{source?.title ?? edge.from}</span>
                      {cond.short ? <span id={sid(`modes-node-in-${edge.from}-when`)} className="opacity-80">({cond.short})</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div id={sid("modes-node-outgoing")} className="space-y-1.5">
            <span id={sid("modes-node-outgoing-label")} className="block text-[10px] text-zinc-500">Leads to</span>
            {outgoingEdges.length === 0 ? (
              <p id={sid("modes-node-outgoing-empty")} className="text-[11px] text-zinc-500">
                {isFinish ? "Final step in the flowchart." : "No outgoing connections yet."}
              </p>
            ) : (
              <ul id={sid("modes-node-outgoing-list")} className="space-y-1.5">
                {outgoingEdges.map((edge) => {
                  const target = draft.graph.nodes.find((item) => item.id === edge.to);
                  return (
                    <li
                      id={sid(`modes-node-out-${edge.to}`)}
                      key={`${edge.from}-${edge.to}`}
                      className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-1"
                    >
                      <ArrowRight id={sid(`modes-node-out-${edge.to}-arrow`)} size={11} className="shrink-0 text-zinc-500" />
                      <button
                        id={sid(`modes-node-out-${edge.to}-jump`)}
                        type="button"
                        onClick={() => onSelectNode(edge.to)}
                        className="min-w-0 flex-1 truncate text-left text-[11px] font-medium text-zinc-200 hover:text-sky-300"
                      >
                        {target?.title ?? edge.to}
                      </button>
                      {editable && !isEngine ? (
                        <>
                          <Combobox
                            id={sid(`modes-node-out-${edge.to}-when`)}
                            aria-label={`Condition for connection to ${target?.title ?? edge.to}`}
                            value={edge.when}
                            className="w-28 shrink-0"
                            onValueChange={(value) => onUpdateEdge(edge.from, edge.to, value as ModeEdgeWhen)}
                          >
                            {EDGE_CONDITIONS.map((item) => (
                              <option id={sid(`modes-node-out-${edge.to}-opt-${item.value}`)} key={item.value} value={item.value}>
                                {item.label}
                              </option>
                            ))}
                          </Combobox>
                          <button
                            id={sid(`modes-node-out-${edge.to}-remove`)}
                            type="button"
                            title="Remove connection"
                            aria-label={`Remove connection to ${target?.title ?? edge.to}`}
                            onClick={() => onRemoveEdge(edge.from, edge.to)}
                            className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-red-300"
                          >
                            <X id={sid(`modes-node-out-${edge.to}-remove-icon`)} size={11} />
                          </button>
                        </>
                      ) : (
                        <span id={sid(`modes-node-out-${edge.to}-when-ro`)} className="text-[10px] text-zinc-500">
                          {edgeConditionMeta(edge.when).label}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {editable && !isFinish && !isEngine && validTargets.length > 0 ? (
              <div id={sid("modes-node-add-edge")} className="flex items-center gap-1 pt-1">
                <Combobox
                  id={sid("modes-node-add-edge-target")}
                  aria-label="Connect to step"
                  value={newEdgeTarget}
                  className="min-w-0 flex-1"
                  onValueChange={setNewEdgeTarget}
                >
                  {validTargets.map((candidate) => (
                    <option id={sid(`modes-node-add-edge-target-${candidate.id}`)} key={candidate.id} value={candidate.id}>
                      {candidate.title}
                    </option>
                  ))}
                </Combobox>
                <Combobox
                  id={sid("modes-node-add-edge-when")}
                  aria-label="New connection condition"
                  value={newEdgeWhen}
                  className="w-28 shrink-0"
                  onValueChange={(value) => setNewEdgeWhen(value as ModeEdgeWhen)}
                >
                  {EDGE_CONDITIONS.map((item) => (
                    <option id={sid(`modes-node-add-edge-when-${item.value}`)} key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </Combobox>
                <button
                  id={sid("modes-node-add-edge-confirm")}
                  type="button"
                  disabled={!newEdgeTarget}
                  onClick={() => {
                    if (!newEdgeTarget) return;
                    onAddEdge(node.id, newEdgeTarget, newEdgeWhen);
                  }}
                  title="Add connection"
                  aria-label="Add connection"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 text-[11px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
                >
                  <Plus id={sid("modes-node-add-edge-confirm-icon")} size={12} />
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    );
  };

  const renderModeTab = () => {
    const engine = engineOf(draft);
    const modified = isBuiltinModified(draft);
    const modeProbing = probing.includes(modeProviderForModels);

    return (
      <div id={sid("modes-inspector-mode")} className="space-y-4 p-3">
        <section id={sid("modes-mode-basics")} className="space-y-2.5">
          <div id={sid("modes-mode-meta-row")} className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span id={sid("modes-mode-id-badge")} className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-zinc-400">
              {draft.id}
            </span>
            <span id={sid("modes-mode-engine-badge")} className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-zinc-400">
              {engineLabel(engine)}
            </span>
            {draft.builtin ? (
              <span id={sid("modes-mode-origin-badge")} className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-zinc-400">
                {modified ? "Built-in · modified" : "Built-in"}
              </span>
            ) : (
              <span id={sid("modes-mode-origin-badge")} className="rounded border border-sky-800/70 bg-sky-950/60 px-1.5 py-0.5 text-sky-300">
                Custom
              </span>
            )}
          </div>

          <label id={sid("modes-label-name")} className="block text-[11px] text-zinc-400">
            Name
            <input
              id={sid("modes-name")}
              className={cn(field, "mt-1")}
              value={draft.label}
              onChange={(event) => onPatchMode({ label: event.target.value })}
            />
          </label>

          <label id={sid("modes-label-hint")} className="block text-[11px] text-zinc-400">
            Description
            <textarea
              id={sid("modes-hint")}
              className={cn(field, "mt-1 h-16 resize-y leading-4")}
              value={draft.hint}
              placeholder="Explain when to use this mode…"
              onChange={(event) => onPatchMode({ hint: event.target.value })}
            />
          </label>

          <label id={sid("modes-label-slash")} className="block text-[11px] text-zinc-400">
            Slash command
            <div id={sid("modes-slash-wrap")} className="mt-1 flex items-center rounded-md border border-zinc-700 bg-zinc-900 px-2 focus-within:border-sky-500">
              <span id={sid("modes-slash-prefix")} className="text-zinc-500">/</span>
              <input
                id={sid("modes-slash")}
                className="w-full bg-transparent py-1.5 pl-1 font-mono text-xs text-zinc-100 outline-none placeholder:text-zinc-500"
                value={draft.slash ?? ""}
                placeholder="optional"
                onChange={(event) => onPatchMode({ slash: slugModeId(event.target.value) || undefined })}
              />
            </div>
          </label>
        </section>

        <section id={sid("modes-mode-defaults")} className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
          <div id={sid("modes-mode-defaults-head")} className="flex items-center justify-between gap-2">
            <span id={sid("modes-mode-defaults-title")} className={sectionTitle}>Default agent &amp; model</span>
            <button
              id={sid("modes-mode-probe")}
              type="button"
              disabled={modeProbing}
              onClick={() => probeProvider(modeProviderForModels, false)}
              title={`Refresh models for ${providerLabel(modeProviderForModels)}`}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
            >
              <RefreshCw id={sid("modes-mode-probe-icon")} size={10} className={cn(modeProbing && "motion-safe:animate-spin")} />
              <span id={sid("modes-mode-probe-label")}>Refresh</span>
            </button>
          </div>

          <div id={sid("modes-provider-wrap")} className="space-y-1">
            <span id={sid("modes-label-provider")} className="block text-[11px] text-zinc-400">Default provider / agent</span>
            <Combobox
              id={sid("modes-provider")}
              aria-label="Mode default provider"
              value={draft.provider ?? ""}
              iconFor={providerIconFor}
              className="w-full"
              onValueChange={(value) => {
                const nextProvider = value || null;
                const switched = (draft.provider ?? null) !== nextProvider;
                onPatchMode({
                  provider: nextProvider,
                  model: switched ? null : draft.model,
                });
              }}
            >
              <option id={sid("modes-provider-chat")} value="">Use active chat provider</option>
              {providers.map((provider) => (
                <option id={sid(`modes-provider-${provider}`)} key={provider} value={provider}>
                  {providerLabel(provider)}
                </option>
              ))}
            </Combobox>
          </div>

          <div id={sid("modes-model-wrap")} className="space-y-1">
            <span id={sid("modes-label-model")} className="block text-[11px] text-zinc-400">
              {draft.provider?.trim() ? `Default model (${providerLabel(draft.provider.trim())})` : "Default model (chat provider)"}
            </span>
            <ModelCombobox
              id={sid("modes-model")}
              value={draft.model ?? ""}
              {...modeModels}
              loading={modelsLoading || modeProbing}
              disabled={false}
              dense
              allowCustom
              emptyLabel="Use chat model"
              onChange={(nextModel) => onPatchMode({ model: nextModel || null })}
            />
          </div>

          <div id={sid("modes-thinking-wrap")} className="space-y-1">
            <span id={sid("modes-label-thinking")} className="block text-[11px] text-zinc-400">Default thinking</span>
            <Combobox
              id={sid("modes-thinking")}
              aria-label="Mode default thinking"
              value={draft.thinking ?? ""}
              iconFor={thinkingIconFor}
              className="w-full"
              onValueChange={(value) => onPatchMode({ thinking: (value || null) as ThinkingMode | null })}
            >
              <option id={sid("modes-thinking-inherit")} value="">Use chat thinking</option>
              {THINKING_LEVELS.map((level) => {
                const unavailable = modeOfferedThinking != null && !modeOfferedThinking.includes(level.id);
                return (
                  <option
                    id={sid(`modes-thinking-${level.id}`)}
                    key={level.id}
                    value={level.id}
                    disabled={unavailable}
                  >
                    {level.label}
                  </option>
                );
              })}
            </Combobox>
          </div>
        </section>

        <section id={sid("modes-mode-policy")} className="space-y-2.5 border-t border-zinc-800 pt-3">
          <div id={sid("modes-mode-policy-title")} className={sectionTitle}>Permissions &amp; context</div>
          <div id={sid("modes-permission-wrap")} className="space-y-1">
            <span id={sid("modes-label-permission")} className="block text-[11px] text-zinc-400">Permission ceiling</span>
            <Combobox
              id={sid("modes-permission")}
              aria-label="Mode permission"
              value={draft.permission}
              className="w-full"
              onValueChange={(value) => onPatchMode({ permission: value as ModePermission })}
            >
              <option id={sid("modes-permission-inherit")} value="inherit">Use Agent settings</option>
              {AGENT_PERMISSIONS.map((item) => (
                <option id={sid(`modes-permission-${item.mode}`)} key={item.mode} value={item.mode}>
                  {item.label}
                </option>
              ))}
            </Combobox>
          </div>

          <fieldset id={sid("modes-context-flags")} className="space-y-1.5">
            <legend id={sid("modes-context-legend")} className="text-[11px] text-zinc-400">Context sent with turns</legend>
            <div id={sid("modes-context-grid")} className="grid grid-cols-2 gap-1.5">
              <label id={sid("modes-rules")} className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
                <input
                  id={sid("modes-rules-input")}
                  type="checkbox"
                  checked={draft.context.rules}
                  onChange={(event) => onPatchMode({ context: { ...draft.context, rules: event.target.checked } })}
                  className="size-3.5 accent-sky-500"
                />
                Project rules
              </label>
              <label id={sid("modes-skills")} className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
                <input
                  id={sid("modes-skills-input")}
                  type="checkbox"
                  checked={draft.context.skills}
                  onChange={(event) => onPatchMode({ context: { ...draft.context, skills: event.target.checked } })}
                  className="size-3.5 accent-sky-500"
                />
                Skills
              </label>
              <label id={sid("modes-mcp")} className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
                <input
                  id={sid("modes-mcp-input")}
                  type="checkbox"
                  checked={draft.context.mcp}
                  onChange={(event) => onPatchMode({
                    context: { ...draft.context, mcp: event.target.checked },
                    tools: event.target.checked ? draft.tools : [],
                  })}
                  className="size-3.5 accent-sky-500"
                />
                MCP servers
              </label>
              <label id={sid("modes-task-guidance")} className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
                <input
                  id={sid("modes-task-guidance-input")}
                  type="checkbox"
                  checked={draft.context.taskGuidance}
                  onChange={(event) => onPatchMode({ context: { ...draft.context, taskGuidance: event.target.checked } })}
                  className="size-3.5 accent-sky-500"
                />
                Task guidance
              </label>
              {draft.graph.nodes.some(step => step.kind === "jev") && (
                <div id={sid("modes-all-models")} className="col-span-2 space-y-1">
                  <label id={sid("modes-all-models-label")} className="flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
                    <input
                      id={sid("modes-all-models-input")}
                      type="checkbox"
                      checked={draft.context.allModels}
                      aria-describedby={sid("modes-all-models-hint")}
                      onChange={(event) => onPatchMode({ context: { ...draft.context, allModels: event.target.checked } })}
                      className="size-3.5 accent-sky-500"
                    />
                    All models
                  </label>
                  <p id={sid("modes-all-models-hint")} className="pl-5 text-[11px] text-zinc-400">
                    Send the current provider’s available models and thinking levels to TypeSafe Jev as JSON.
                  </p>
                </div>
              )}
            </div>
          </fieldset>

          <fieldset id={sid("modes-tools")} className="space-y-1.5">
            <legend id={sid("modes-tools-legend")} className="text-[11px] text-zinc-400">Tools</legend>
            <label id={sid("modes-tools-all")} className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                id={sid("modes-tools-all-input")}
                type="checkbox"
                checked={draft.tools == null}
                onChange={(event) => onPatchMode({ tools: event.target.checked ? null : MODE_TOOLS.map((item) => item.id) })}
                className="size-3.5 accent-sky-500"
              />
              All enabled tools
            </label>
            {draft.tools ? (
              <div id={sid("modes-tools-grid")} className="grid grid-cols-2 gap-1 pl-1">
                {MODE_TOOLS.map((tool) => (
                  <label id={sid(`modes-tool-${tool.id}`)} key={tool.id} className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-300">
                    <input
                      id={sid(`modes-tool-${tool.id}-input`)}
                      type="checkbox"
                      checked={draft.tools?.includes(tool.id) === true}
                      onChange={(event) => onPatchMode({
                        tools: event.target.checked
                          ? [...(draft.tools ?? []), tool.id]
                          : (draft.tools ?? []).filter((item) => item !== tool.id),
                      })}
                      className="size-3.5 accent-sky-500"
                    />
                    {tool.label}
                  </label>
                ))}
              </div>
            ) : null}
          </fieldset>
        </section>
      </div>
    );
  };

  return (
    <aside
      id={sid("modes-inspector")}
      style={width ? { width: `${width}px` } : undefined}
      className={cn("flex min-h-0 shrink-0 flex-col bg-chrome", className)}
    >
      <div id={sid("modes-inspector-head")} className="flex h-10 shrink-0 items-center gap-1 border-b border-zinc-800 px-2.5">
        {security ? <strong id={sid("security-title")} className="flex-1 font-medium">Security Test · Read only</strong> : <div id={sid("modes-inspector-tabs")} role="tablist" aria-label="Inspector section" className="flex min-w-0 flex-1 items-center gap-1">
          <button
            id={sid("modes-inspector-tab-step")}
            type="button"
            role="tab"
            aria-selected={tab === "step"}
            onClick={() => onTabChange("step")}
            className={cn(
              "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium motion-safe:transition-colors",
              tab === "step" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            {node ? <NodeKindIcon id={sid("modes-inspector-tab-step-icon")} kind={node.kind} size={12} /> : null}
            <span id={sid("modes-inspector-tab-step-label")} className="truncate">Step</span>
          </button>
          <button
            id={sid("modes-inspector-tab-mode")}
            type="button"
            role="tab"
            aria-selected={tab === "mode"}
            onClick={() => onTabChange("mode")}
            className={cn(
              "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium motion-safe:transition-colors",
              tab === "mode" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
            )}
          >
            <SlidersHorizontal id={sid("modes-inspector-tab-mode-icon")} size={12} className="shrink-0 text-zinc-400" />
            <span id={sid("modes-inspector-tab-mode-label")} className="truncate">Mode settings</span>
          </button>
        </div>}
        {onCollapse ? (
          <button
            id={sid("modes-inspector-collapse")}
            type="button"
            onClick={onCollapse}
            title="Hide inspector sidebar"
            aria-label="Hide inspector sidebar"
            className={iconAction}
          >
            <PanelRightClose id={sid("modes-inspector-collapse-icon")} size={13} />
          </button>
        ) : null}
      </div>

      <div id={sid("modes-inspector-body")} className="min-h-0 flex-1 overflow-y-auto">
        {security ? renderReviewSettings() : tab === "step" ? renderStepTab() : renderModeTab()}
      </div>
    </aside>
  );
});
