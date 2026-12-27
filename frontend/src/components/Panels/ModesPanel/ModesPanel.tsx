import { Copy, Eye, EyeOff, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { AgentPermissionMode, ModeDefinition, ModeNode, ModePermission, ThinkingMode } from "../../../../../types/git";
import { AGENT_PERMISSIONS } from "../../../lib/agent-security";
import {
  MODE_TOOLS,
  blankTurnMode,
  cloneAsCustom,
  cloneMode,
  engineOf,
  modeBadges,
  previewPrompt,
  sequenceMode,
  slugModeId,
  validateMode,
} from "../../../lib/agent-modes";
import { addNode, removeNode } from "../../../lib/mode-graph";
import { currentCatalog, deleteMode, resetMode, saveMode } from "../../../lib/mode-store";
import { BUILTIN_AGENTS, THINKING_LEVELS, selectableAgents } from "../../../lib/agent-models";
import { cn } from "../../../lib/cn";
import { useSettings } from "../../../lib/stores/settings";
import { ModesFlow } from "./ModesFlow";

const field = "w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100";
const button = "inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:opacity-40";

export const ModesPanel = memo(function ModesPanel({ instance, visible = true }: { instance?: string; visible?: boolean }) {
  const sid = (id: string) => (instance ? `${instance}-${id}` : id);
  const saved = useSettings((state) => state.agents.workModes);
  const agents = useSettings((state) => state.agents);
  const catalog = useMemo(() => currentCatalog(), [saved]);
  const [selectedId, setSelectedId] = useState(catalog[1]?.id ?? "agent");
  const selected = catalog.find((mode) => mode.id === selectedId) ?? catalog[0];
  const [draft, setDraft] = useState<ModeDefinition>(() => cloneMode(selected));
  const [nodeId, setNodeId] = useState<string | null>(draft.graph.nodes[0]?.id ?? null);
  const [advanced, setAdvanced] = useState(false);
  const [creating, setCreating] = useState<"turn" | "sequence" | "clone" | null>(null);
  const [createName, setCreateName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const providers = selectableAgents(BUILTIN_AGENTS, agents.enabledAgents, agents.agentOrder);
  const node = draft.graph.nodes.find((item) => item.id === nodeId) ?? draft.graph.nodes[0];

  useEffect(() => {
    const next = catalog.find((mode) => mode.id === selectedId) ?? catalog[0];
    if (!next) return;
    setDraft(cloneMode(next));
    setNodeId(next.graph.nodes[0]?.id ?? null);
    setError(null);
  }, [catalog, selectedId]);

  if (!visible) return <div id={sid("modes-panel")} className="hidden" />;
  const compact = instance === "left" || instance === "right" || instance === "bottom";

  const patch = (update: Partial<ModeDefinition>) => setDraft((current) => ({ ...current, ...update }));
  const patchNode = (update: Partial<ModeNode>) => {
    if (!node) return;
    setDraft((current) => ({
      ...current,
      graph: { ...current.graph, nodes: current.graph.nodes.map((item) => item.id === node.id ? { ...item, ...update } : item) },
    }));
  };

  const persist = async () => {
    const problem = validateMode(draft, catalog.filter((mode) => mode.id !== draft.id).map((mode) => mode.id));
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      await saveMode(draft);
      setSelectedId(draft.id);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const create = async () => {
    const id = slugModeId(createName);
    if (!id) { setError("Enter a name."); return; }
    const source = creating === "clone" ? draft : null;
    const mode = creating === "sequence" ? sequenceMode(id, createName.trim()) : creating === "clone" && source ? cloneAsCustom(source, id, createName.trim()) : blankTurnMode(id, createName.trim());
    try {
      await saveMode(mode);
      setSelectedId(mode.id);
      setCreating(null);
      setCreateName("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <div id={sid("modes-panel")} className={cn("flex min-h-0 min-w-0 flex-1 bg-zinc-950 text-xs text-zinc-300", compact ? "flex-col" : "flex-row")}>
      <aside id={sid("modes-gallery")} className={cn("flex shrink-0 flex-col border-zinc-800", compact ? "max-h-40 border-b" : "w-56 border-r")}>
        <div id={sid("modes-gallery-head")} className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
          <h2 id={sid("modes-gallery-title")} className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Modes</h2>
          <button id={sid("modes-create")} type="button" className={button} onClick={() => setCreating("turn")} title="Create a mode"><Plus id={sid("modes-create-icon")} size={14} /></button>
        </div>
        <div id={sid("modes-gallery-list")} className="min-h-0 flex-1 overflow-auto p-2">
          {catalog.map((mode) => (
            <button
              id={sid(`modes-card-${mode.id}`)}
              key={mode.id}
              type="button"
              onClick={() => setSelectedId(mode.id)}
              className={cn("mb-1 w-full rounded-md border px-2 py-2 text-left", mode.id === selectedId ? "border-sky-500/50 bg-sky-500/10" : "border-zinc-800 hover:bg-zinc-900")}
            >
              <div id={sid(`modes-card-${mode.id}-label`)} className="font-medium text-zinc-100">{mode.label}</div>
              <div id={sid(`modes-card-${mode.id}-hint`)} className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500">{mode.hint}</div>
              <div id={sid(`modes-card-${mode.id}-badges`)} className="mt-1 flex flex-wrap gap-1">
                {modeBadges(mode).map((badge) => (
                  <span id={sid(`modes-card-${mode.id}-badge-${badge}`)} key={badge} className="rounded bg-zinc-800 px-1 py-0.5 text-[10px] text-zinc-400">{badge}</span>
                ))}
              </div>
            </button>
          ))}
        </div>
      </aside>

      <section id={sid("modes-main")} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header id={sid("modes-toolbar")} className="flex flex-wrap items-center gap-1 border-b border-zinc-800 px-3 py-2">
          <div id={sid("modes-toolbar-title")} className="mr-auto min-w-0">
            <div id={sid("modes-toolbar-name")} className="truncate text-sm font-medium text-zinc-100">{draft.label}</div>
            <div id={sid("modes-toolbar-engine")} className="text-[11px] text-zinc-500">{engineOf(draft)} · {draft.graph.nodes.length} steps</div>
          </div>
          <button id={sid("modes-add-turn")} type="button" className={button} onClick={() => setDraft((current) => ({ ...current, graph: addNode(current.graph, "turn", "Step") }))}>Add step</button>
          <button id={sid("modes-add-review")} type="button" className={button} onClick={() => setDraft((current) => ({ ...current, graph: addNode(current.graph, "review", "Review") }))}>Add review</button>
          <button id={sid("modes-clone")} type="button" className={button} onClick={() => { setCreating("clone"); setCreateName(`${draft.label} copy`); }}><Copy id={sid("modes-clone-icon")} size={12} />Clone</button>
          <button id={sid("modes-hide")} type="button" className={button} onClick={() => patch({ hidden: !draft.hidden })}>{draft.hidden ? <Eye id={sid("modes-hide-icon")} size={12} /> : <EyeOff id={sid("modes-hide-icon")} size={12} />}{draft.hidden ? "Show" : "Hide"}</button>
          {draft.builtin ? <button id={sid("modes-reset")} type="button" className={button} onClick={() => void resetMode(draft.id).catch((caught) => setError(String(caught)))}><RotateCcw id={sid("modes-reset-icon")} size={12} />Reset</button> : <button id={sid("modes-delete")} type="button" className={button} onClick={() => void deleteMode(draft.id).then(() => setSelectedId("agent")).catch((caught) => setError(String(caught)))}><Trash2 id={sid("modes-delete-icon")} size={12} />Delete</button>}
          <button id={sid("modes-save")} type="button" className={cn(button, "bg-sky-500/20 text-sky-200")} disabled={saving} onClick={() => void persist()}><Save id={sid("modes-save-icon")} size={12} />Save</button>
        </header>
        {error ? <p id={sid("modes-error")} className="border-b border-red-900/50 bg-red-950/40 px-3 py-1 text-red-300">{error}</p> : null}
        {creating ? (
          <div id={sid("modes-create-bar")} className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
            <input id={sid("modes-create-name")} className={cn(field, "max-w-56")} value={createName} placeholder="Mode name" onChange={(event) => setCreateName(event.target.value)} />
            <button id={sid("modes-create-turn")} type="button" className={button} onClick={() => setCreating("turn")}>Single turn</button>
            <button id={sid("modes-create-sequence")} type="button" className={button} onClick={() => setCreating("sequence")}>Sequence</button>
            <button id={sid("modes-create-confirm")} type="button" className={cn(button, "text-sky-200")} onClick={() => void create()}>Create</button>
            <button id={sid("modes-create-cancel")} type="button" className={button} onClick={() => setCreating(null)}>Cancel</button>
          </div>
        ) : null}
        <div id={sid("modes-flow-wrap")} className="flex min-h-0 flex-1 flex-col">
          <ModesFlow id={sid("modes-flow")} graph={draft.graph} selected={node?.id ?? null} onSelect={setNodeId} />
        </div>
        <div id={sid("modes-preview")} className="border-t border-zinc-800 p-3">
          <div id={sid("modes-preview-label")} className="mb-1 text-[11px] uppercase tracking-wide text-zinc-500">Turn preview</div>
          <pre id={sid("modes-preview-text")} className="max-h-28 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-900 p-2 text-[11px] text-zinc-300">{previewPrompt(draft)}</pre>
        </div>
      </section>

      <aside id={sid("modes-inspector")} className={cn("flex shrink-0 flex-col overflow-auto border-zinc-800 p-3", compact ? "max-h-64 border-t" : "w-80 border-l")}>
        <div id={sid("modes-inspector-mode")} className="space-y-2">
          <label id={sid("modes-label-name")} className="block text-[11px] text-zinc-500">Name<input id={sid("modes-name")} className={cn(field, "mt-1")} value={draft.label} onChange={(event) => patch({ label: event.target.value })} /></label>
          <label id={sid("modes-label-hint")} className="block text-[11px] text-zinc-500">What it does<textarea id={sid("modes-hint")} className={cn(field, "mt-1 h-16")} value={draft.hint} onChange={(event) => patch({ hint: event.target.value })} /></label>
          <label id={sid("modes-label-permission")} className="block text-[11px] text-zinc-500">Permission
            <select id={sid("modes-permission")} className={cn(field, "mt-1")} value={draft.permission} onChange={(event) => patch({ permission: event.target.value as ModePermission })}>
              <option id={sid("modes-permission-inherit")} value="inherit">Use Agent settings</option>
              {AGENT_PERMISSIONS.map((item) => <option id={sid(`modes-permission-${item.mode}`)} key={item.mode} value={item.mode}>{item.label}</option>)}
            </select>
          </label>
          <fieldset id={sid("modes-tools")} className="space-y-1">
            <legend id={sid("modes-tools-legend")} className="text-[11px] text-zinc-500">Tools</legend>
            <label id={sid("modes-tools-all")} className="flex items-center gap-2"><input id={sid("modes-tools-all-input")} type="checkbox" checked={draft.tools == null} onChange={(event) => patch({ tools: event.target.checked ? null : MODE_TOOLS.map((item) => item.id) })} />All enabled tools</label>
            {draft.tools ? MODE_TOOLS.map((tool) => (
              <label id={sid(`modes-tool-${tool.id}`)} key={tool.id} className="flex items-center gap-2">
                <input
                  id={sid(`modes-tool-${tool.id}-input`)}
                  type="checkbox"
                  checked={draft.tools?.includes(tool.id) === true}
                  onChange={(event) => patch({ tools: event.target.checked ? [...(draft.tools ?? []), tool.id] : (draft.tools ?? []).filter((item) => item !== tool.id) })}
                />
                {tool.label}
              </label>
            )) : null}
          </fieldset>
          <button id={sid("modes-advanced")} type="button" className={button} onClick={() => setAdvanced((value) => !value)}>{advanced ? "Hide advanced" : "Show advanced"}</button>
          {advanced ? (
            <div id={sid("modes-advanced-fields")} className="space-y-2">
              <label id={sid("modes-label-slash")} className="block text-[11px] text-zinc-500">Slash command<input id={sid("modes-slash")} className={cn(field, "mt-1")} value={draft.slash ?? ""} placeholder="optional" onChange={(event) => patch({ slash: slugModeId(event.target.value) || undefined })} /></label>
              <label id={sid("modes-label-provider")} className="block text-[11px] text-zinc-500">Default provider
                <select id={sid("modes-provider")} className={cn(field, "mt-1")} value={draft.provider ?? ""} onChange={(event) => patch({ provider: event.target.value || null })}>
                  <option id={sid("modes-provider-chat")} value="">Use the chat provider</option>
                  {providers.map((provider) => <option id={sid(`modes-provider-${provider}`)} key={provider} value={provider}>{provider}</option>)}
                </select>
              </label>
              <label id={sid("modes-label-model")} className="block text-[11px] text-zinc-500">Default model<input id={sid("modes-model")} className={cn(field, "mt-1")} value={draft.model ?? ""} onChange={(event) => patch({ model: event.target.value || null })} /></label>
              <label id={sid("modes-rules")} className="flex items-center gap-2"><input id={sid("modes-rules-input")} type="checkbox" checked={draft.context.rules} onChange={(event) => patch({ context: { ...draft.context, rules: event.target.checked } })} />Project rules</label>
              <label id={sid("modes-skills")} className="flex items-center gap-2"><input id={sid("modes-skills-input")} type="checkbox" checked={draft.context.skills} onChange={(event) => patch({ context: { ...draft.context, skills: event.target.checked } })} />Skills</label>
              <label id={sid("modes-mcp")} className="flex items-center gap-2"><input id={sid("modes-mcp-input")} type="checkbox" checked={draft.context.mcp} onChange={(event) => patch({ context: { ...draft.context, mcp: event.target.checked, }, tools: event.target.checked ? draft.tools : [] })} />MCP servers</label>
            </div>
          ) : null}
        </div>

        {node ? (
          <div id={sid("modes-node")} className="mt-4 space-y-2 border-t border-zinc-800 pt-3">
            <div id={sid("modes-node-titlebar")} className="flex items-center justify-between">
              <h3 id={sid("modes-node-heading")} className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Selected step</h3>
              <button id={sid("modes-node-remove")} type="button" className={button} onClick={() => setDraft((current) => ({ ...current, graph: removeNode(current.graph, node.id) }))}>Remove</button>
            </div>
            <label id={sid("modes-node-label-title")} className="block text-[11px] text-zinc-500">Title<input id={sid("modes-node-title")} className={cn(field, "mt-1")} value={node.title} onChange={(event) => patchNode({ title: event.target.value })} /></label>
            <label id={sid("modes-node-label-instruction")} className="block text-[11px] text-zinc-500">Forced instruction<textarea id={sid("modes-node-instruction")} className={cn(field, "mt-1 h-28")} value={node.instruction} onChange={(event) => patchNode({ instruction: event.target.value })} /></label>
            {advanced ? (
              <div id={sid("modes-node-advanced")} className="space-y-2">
                <label id={sid("modes-node-label-provider")} className="block text-[11px] text-zinc-500">Provider
                  <select id={sid("modes-node-provider")} className={cn(field, "mt-1")} value={node.provider ?? ""} onChange={(event) => patchNode({ provider: event.target.value || null })}>
                    <option id={sid("modes-node-provider-inherit")} value="">Inherit</option>
                    {providers.map((provider) => <option id={sid(`modes-node-provider-${provider}`)} key={provider} value={provider}>{provider}</option>)}
                  </select>
                </label>
                <label id={sid("modes-node-label-model")} className="block text-[11px] text-zinc-500">Model<input id={sid("modes-node-model")} className={cn(field, "mt-1")} value={node.model ?? ""} onChange={(event) => patchNode({ model: event.target.value || null })} /></label>
                <label id={sid("modes-node-label-thinking")} className="block text-[11px] text-zinc-500">Thinking
                  <select id={sid("modes-node-thinking")} className={cn(field, "mt-1")} value={node.thinking ?? ""} onChange={(event) => patchNode({ thinking: (event.target.value || null) as ThinkingMode | null })}>
                    <option id={sid("modes-node-thinking-inherit")} value="">Inherit</option>
                    {THINKING_LEVELS.map((level) => <option id={sid(`modes-node-thinking-${level.id}`)} key={level.id} value={level.id}>{level.label}</option>)}
                  </select>
                </label>
                <label id={sid("modes-node-label-permission")} className="block text-[11px] text-zinc-500">Step permission
                  <select id={sid("modes-node-permission")} className={cn(field, "mt-1")} value={node.permission} onChange={(event) => patchNode({ permission: event.target.value as ModePermission })}>
                    <option id={sid("modes-node-permission-inherit")} value="inherit">Inherit</option>
                    {AGENT_PERMISSIONS.map((item) => <option id={sid(`modes-node-permission-${item.mode}`)} key={item.mode} value={item.mode as AgentPermissionMode}>{item.label}</option>)}
                  </select>
                </label>
                <label id={sid("modes-node-isolate")} className="flex items-center gap-2"><input id={sid("modes-node-isolate-input")} type="checkbox" checked={node.isolate} onChange={(event) => patchNode({ isolate: event.target.checked })} />Run in a private session</label>
              </div>
            ) : null}
          </div>
        ) : null}
      </aside>
    </div>
  );
});
