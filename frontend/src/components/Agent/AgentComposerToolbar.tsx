import { FastToggle } from "../FastToggle";
import { Crop, Monitor, MousePointerSquareDashed, Zap } from "lucide-react";
import { useEditor, type BrowserEditorTab } from "../../lib/stores/editor";
import { browserLabel } from "../../lib/browser-address";
import type { PickSource } from "../../lib/selection-capture";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { agentFast, supportsFast } from "../../lib/fast-mode";
import { SwarmControls } from "./SwarmControls";
import { Bot, Bug, Check, CheckSquare, Coins, FileText, List, ListOrdered, ListTree, MessageCircle, Paperclip, Shield, Star, Users } from "lucide-react";
import { memo, useCallback, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import type { AgentPermissionMode, ThinkingMode } from "../../../../types/git";
import { agentSettingsWithDefaultModel, agentSettingsWithModelThinking, agentSettingsWithProviderThinking, defaultChoiceMenuLabel, defaultThinkingMenuLabel } from "../../lib/agent-defaults";
import { antigravityBaseModel, antigravityEffort, clampThinking, defaultThinking, offeredThinking, THINKING_LEVELS } from "../../lib/agent-models";
import { AGENT_PERMISSIONS } from "../../lib/agent-security";
import { catalogWorkModes, workModeOf, type WorkModeId } from "../../lib/agent-work-modes";
import { cn } from "../../lib/cn";
import { useAgents, type SessionState } from "../../lib/stores/agents";
import { saveAgentDefaults, saveAgentPermission, useSettings } from "../../lib/stores/settings";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { ThinkingLevelIcon, thinkingLevelColor } from "../ThinkingLevelIcon";
import { ModelCombobox } from "../Settings/ModelCombobox";
import type { ComposerInputHandle } from "./ComposerInput";
import { useAgentComposerModels } from "./useAgentComposerModels";

const WORK_MODE_COLORS: Record<string, string> = {
  plan: "text-yellow-400",
  ask: "text-green-400",
  agent: "text-purple-400",
  cheap: "text-emerald-400",
  simple: "text-sky-400",
  debug: "text-orange-400",
  swarm: "text-red-400",
};

function workModeColor(id: string) {
  return WORK_MODE_COLORS[id] ?? "text-violet-300";
}

const MemoModelCombobox = memo(ModelCombobox);

export function AgentComposerToolbar({
  sid, project, multiProject, session, target, inputRef, agent, workMode, providerPicker, onSummarize, pickMedia, pickComponent, picking, toggleList,
}: {
  sid: (id: string) => string;
  project: string | null;
  multiProject: boolean;
  session: Pick<SessionState, "name" | "recordId" | "model" | "thinking" | "fast" | "computerUse"> | null;
  target?: { agent: string; session: string };
  inputRef: RefObject<ComposerInputHandle | null>;
  agent: string;
  workMode: WorkModeId;
  visible: boolean;
  providerPicker?: React.ReactNode;
  onSummarize?: () => void;
  pickMedia: () => void;
  pickComponent?: (source: PickSource, full?: boolean) => void;
  picking: boolean;
  toggleList: (kind: "bullet" | "number" | "checklist") => void;
}) {
  const [menu, setMenu] = useState<{ kind: "permission" | "work" | "thinking" | "list" | "pick"; x: number; y: number; right: number } | null>(null);
  const [defaultMenu, setDefaultMenu] = useState<
    | { kind: "model"; model: string; x: number; y: number }
    | { kind: "thinking"; level: ThinkingMode | null; x: number; y: number }
    | null
  >(null);
  const windows = navigator.platform.startsWith("Win");
  const dev = import.meta.env.DEV || /(?:^|[\\/])ce-ade[\\/]?$/i.test(project ?? "");
  const choosePick = (source: PickSource, full = false) => {
    setMenu(null);
    pickComponent?.(source, full);
  };
  const editor = menu?.kind === "pick" ? useEditor.getState() : null;
  const browsers = editor?.groups.map(group => group.active ? editor.tabs[group.active] : null)
    .filter((tab): tab is BrowserEditorTab => tab?.kind === "browser" && !!tab.url) ?? [];
  const setModel = useCallback((next: string) => {
    void useAgents.getState().setModel(next, target);
    inputRef.current?.focusAtLastCaret();
  }, [target, inputRef]);
  const agentSettings = useSettings((state) => state.agents);
  useSettings((state) => state.agents.workModes);
  const permission = AGENT_PERMISSIONS.find((item) => item.mode === agentSettings.permissionMode) ?? AGENT_PERMISSIONS.find(item => item.mode === "read-project-strict")!;
  const { accessible, catalog, modelsLoading, modelsError, resolve } = useAgentComposerModels(agent);
  const requested = session?.model ?? agentSettings.models[agent] ?? "";
  const model = resolve(requested);
  const modelUnavailable = Boolean(model && accessible && !accessible.some(item => item.id === model));
  const advertised = useAgentCatalog(state => state.advertised);
  const canFast = supportsFast(advertised, agent, model);
  const offered = offeredThinking(advertised, agent, model);
  const remapped = Boolean(model && requested && model !== requested && antigravityBaseModel(requested) === model);
  const savedThinking = defaultThinking(agentSettings, agent, model);
  const thinkingOverride = model === requested || remapped ? session?.thinking ?? null : null;
  const thinkingValue = clampThinking(thinkingOverride ?? (remapped ? antigravityEffort(requested) : null) ?? savedThinking, offered);
  const thinking = thinkingValue ? THINKING_LEVELS.find((level) => level.id === thinkingValue) : undefined;
  const savedThinkingShown = clampThinking(savedThinking, offered);
  const savedThinkingLevel = savedThinkingShown ? THINKING_LEVELS.find((level) => level.id === savedThinkingShown) : undefined;
  const workModes = catalogWorkModes();
  const work = workModes.find((item) => item.id === workMode) ?? workModeOf(workMode);

  const closeMenu = () => {
    setMenu(null);
    setDefaultMenu(null);
    inputRef.current?.focusAtLastCaret();
  };
  const openDefaultMenu = (event: MouseEvent<HTMLElement>, next: NonNullable<typeof defaultMenu>) => {
    event.preventDefault();
    event.stopPropagation();
    if (next.kind !== "thinking" || menu?.kind !== "thinking") setMenu(null);
    setDefaultMenu(next);
  };
  const persistDefaults = (update: Parameters<typeof saveAgentDefaults>[0], fail: string) => {
    closeMenu();
    void saveAgentDefaults(update).catch((error) => {
      useAgents.getState().showNotice(`${fail} ${String(error)}`);
    });
  };
  const menuDismiss = {
    onClose: () => setMenu(null),
    onEscape: () => {
      closeMenu();
      return true;
    },
  };

  const setPermission = (mode: AgentPermissionMode) => {
    void saveAgentPermission(mode).catch((error) => {
      useAgents.getState().showNotice(`Could not change permissions. ${String(error)}`);
    });
    closeMenu();
  };

  const setThinking = (level: ThinkingMode | null) => {
    if (level && offered && !offered.includes(level)) return;
    useAgents.getState().setThinking(level, target);
    closeMenu();
  };

  const chooseList = (kind: "bullet" | "number" | "checklist") => {
    toggleList(kind);
    closeMenu();
  };

  return (
    <>
      <SwarmControls id={sid("agent-swarm-options")} project={project} scope={JSON.stringify([project,agent,session?.name])} agent={agent} active={workMode==="swarm"} multiProject={multiProject} models={catalog} />
      <div id={sid("agent-toolbar")} className="flex flex-wrap items-center gap-0.5 px-1.5 pb-1.5">
        {providerPicker}
        {workMode === "cheap" && (
          <span id={sid("agent-cheap-limit")} className="text-[10px] text-zinc-400"
            title={`Maximum for this run · ${model || "Provider default"} · ${thinking?.label ?? "Default thinking"}`}>Max</span>
        )}
        <MemoModelCombobox
            id={sid("agent-model")}
            value={model}
            models={catalog}
            loading={modelsLoading}
            disabled={false}
            compact
            allowCustom={false}
            title={modelsError ?? (modelUnavailable ? `${model} is not available for ${agent}` : accessible ? "Models this agent can use" : "Model for this agent")}
            onChange={setModel}
            onDefaultMenu={(event, next) => openDefaultMenu(event, { kind: "model", model: next, x: event.clientX, y: event.clientY })}
          />
        <div id={sid("agent-toolbar-mode-thinking")} className="inline-flex shrink-0 items-center gap-0.5">
          <button
            id={sid("agent-work-mode")}
            type="button"
            aria-label={`Work mode, ${work.label}`}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "work"}
            title={`${work.label} mode. ${work.hint} Shift+Tab cycles modes.`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "work", x: rect.left, y: rect.top, right: rect.right });
            }}
            className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400", WORK_MODE_COLORS[work.id])}
          >
            <WorkModeIcon id={sid("agent-work-mode-icon")} mode={work.id} className="size-3.5" />
            <span id={sid("agent-work-mode-label")}>{work.label}</span>
          </button>
          <button
              id={sid("agent-thinking")}
              type="button"
              aria-label={`Thinking level: ${thinking?.label ?? "Default"}`}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === "thinking"}
              title={
                thinkingOverride
                  ? `${thinking?.label} thinking for this chat. Changing the model resets it.`
                  : thinking
                    ? `${thinking.label} thinking, the saved default for this model`
                    : `Default thinking is left to ${agent}`
              }
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setDefaultMenu(null);
                setMenu({ kind: "thinking", x: rect.left, y: rect.top, right: rect.right });
              }}
              onContextMenu={(event) => openDefaultMenu(event, { kind: "thinking", level: thinkingValue, x: event.clientX, y: event.clientY })}
              className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400", thinkingLevelColor(thinking?.id))}
            >
              <ThinkingLevelIcon id={sid("agent-thinking-icon")} level={thinking?.id} size={14} />
              <span id={sid("agent-thinking-label")}>{thinking?.label ?? "Default"}</span>
            </button>
        </div>
        {workMode !== "simple" && canFast && !modelUnavailable && (
          <FastToggle id={sid("agent-fast")} active={agentFast(agentSettings, agent, model, model === requested ? session?.fast : null)}
            onChange={fast => {
              useAgents.getState().setFast(fast, target);
              inputRef.current?.focusAtLastCaret();
            }} />
        )}
        <div id={sid("agent-toolbar-spacer")} className="flex-1" />
        <button
          id={sid("agent-summarize")}
          type="button"
          title="Summarize this chat into a new tab"
          aria-label="Summarize this chat into a new tab"
          disabled={!onSummarize}
          onClick={() => {
            inputRef.current?.focusAtLastCaret();
            onSummarize?.();
          }}
          className="flex size-6 items-center justify-center rounded text-zinc-400 enabled:hover:bg-zinc-800 enabled:hover:text-zinc-200 disabled:text-zinc-700"
        >
          <FileText id={sid("agent-summarize-icon")} size={13} />
        </button>
        <button
          id={sid("agent-computer-use")}
          type="button"
          aria-label="Computer use"
          aria-pressed={session?.computerUse === true}
          disabled={!session || agentSettings.computerUse === false}
          title={agentSettings.computerUse === false
            ? "Computer use is turned off in Agent settings."
            : session?.computerUse
              ? "Computer use is on for this chat. Applies on the next turn."
              : "Computer use is off for this chat. Applies on the next turn."}
          onClick={() => {
            if (!session) return;
            useAgents.getState().setComputerUse(session.computerUse !== true, target);
            inputRef.current?.focusAtLastCaret();
          }}
          className={cn(
            "flex size-6 items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-sky-400 disabled:text-zinc-700",
            session?.computerUse
              ? "bg-sky-400/15 text-sky-300 hover:bg-sky-400/25"
              : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200",
          )}
        >
          <Monitor id={sid("agent-computer-use-icon")} size={13} />
        </button>
        {pickComponent && (dev || windows) && (
          <button id={sid("agent-pick-component")} type="button" disabled={picking}
            title={picking ? "Click a control, drag to crop, or press Esc to cancel" : "Select a UI element"}
            aria-label="Select a UI element" aria-expanded={menu?.kind === "pick"}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            onClick={event => {
              if (!windows) return choosePick("dev");
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "pick", x: rect.left, y: rect.top, right: rect.right });
            }}>
            <MousePointerSquareDashed size={14} className={picking ? "animate-pulse text-sky-400" : undefined} />
          </button>
        )}
        {menu?.kind === "pick" && (
          <ContextMenu id={sid("agent-pick-menu")} label="Select a UI element" x={menu.x} y={menu.y} anchorRight={menu.right} above {...menuDismiss}>
            {dev && <ContextMenuItem id={sid("pick-dev")} label="ce-ade Dev Mode" icon={<MousePointerSquareDashed />} onClick={() => choosePick("dev")} />}
            <ContextMenuItem id={sid("pick-desktop")} label="Windows app or website - Click or drag to crop" icon={<Crop />} onClick={() => choosePick("desktop")} />
            <ContextMenuItem id={sid("pick-window")} label="Windows app or website - Full window" icon={<Monitor />} onClick={() => choosePick("desktop", true)} />
            {browsers.flatMap(tab => [false, true].map(full => (
              <ContextMenuItem id={sid(`pick-${tab.key}-${full}`)} key={tab.key + full}
                label={`${(tab.title || tab.url).slice(0, 30)} · ${full ? "Full viewport" : "DOM + click or drag to crop"}`}
                icon={full ? <Monitor /> : <Crop />} onClick={() => choosePick({ label: browserLabel(tab.key) }, full)} />
            )))}
          </ContextMenu>
        )}
        <ToolbarButton id={sid("agent-attach-media")} label="Upload a file, image, or video" onClick={() => {
          inputRef.current?.focusAtLastCaret();
          pickMedia();
        }}>
          <Paperclip size={13} />
        </ToolbarButton>
        {workMode !== "simple" && (
          <button
            id={sid("agent-permission")}
            type="button"
            title={`${workMode === "ask" || workMode === "plan" ? "This work mode uses Read Only. Saved protection: " : ""}${permission.label}. ${permission.hint} Changes apply on the next turn.`}
            aria-label={permission.label}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "permission", x: rect.left, y: rect.top, right: rect.right });
            }}
            className={cn("flex size-6 items-center justify-center rounded hover:bg-zinc-800", permission.color)}
          >
            <Shield id={sid("agent-permission-icon")} size={13} />
          </button>
        )}
      </div>
        {menu?.kind === "permission" ? (
          <ContextMenu id={sid("agent-permission-menu")} label="Permission mode" x={menu.x} y={menu.y} anchorRight={menu.right} above className="max-w-md" {...menuDismiss}>
            {AGENT_PERMISSIONS.map((item) => {
              const selected = item.mode === permission.mode;
              const locked = item.mode === "policy" && !agentSettings.policyJson.trim();
              return (
                <ContextMenuItem
                  id={sid(`agent-permission-${item.mode}`)}
                  key={item.mode}
                  icon={<Shield id={sid(`agent-permission-${item.mode}-icon`)} size={14} className={item.color} />}
                  label={item.label}
                  title={`${item.label}. ${item.hint}`}
                  disabled={locked}
                  labelClassName={item.color}
                  trailing={selected ? <Check id={sid(`agent-permission-${item.mode}-check`)} className="size-3.5 text-zinc-300" /> : null}
                  onClick={() => setPermission(item.mode)}
                />
              );
            })}
          </ContextMenu>
        ) : null}
        {menu?.kind === "thinking" ? (
          <ContextMenu id={sid("agent-thinking-menu")} label="Thinking" x={menu.x} y={menu.y} anchorRight={menu.right} above retainOnNested {...menuDismiss}>
            <ContextMenuItem
              id={sid("agent-thinking-default")}
              icon={<ThinkingLevelIcon id={sid("agent-thinking-default-glyph")} level={savedThinkingLevel?.id} />}
              labelClassName={thinkingLevelColor(savedThinkingLevel?.id)}
              trailing={!thinkingOverride ? <Check id={sid("agent-thinking-default-check")} className="text-zinc-300" /> : null}
              label={savedThinkingLevel ? `Default (${savedThinkingLevel.label})` : "Default"}
              title={savedThinkingLevel ? `Use ${savedThinkingLevel.label}, the saved default for this model.` : "Leave the thinking level to the agent."}
              onClick={() => setThinking(null)}
              onContextMenu={(event) => openDefaultMenu(event, { kind: "thinking", level: savedThinkingShown, x: event.clientX, y: event.clientY })}
            />
            {THINKING_LEVELS.map((level) => {
              const unavailable = offered != null && !offered.includes(level.id);
              return (
              <ContextMenuItem
                id={sid(`agent-thinking-${level.id}`)}
                key={level.id}
                icon={<ThinkingLevelIcon id={sid(`agent-thinking-${level.id}-glyph`)} level={level.id} />}
                labelClassName={thinkingLevelColor(level.id)}
                trailing={level.id === thinkingOverride && !unavailable ? <Check id={sid(`agent-thinking-${level.id}-check`)} className="text-zinc-300" /> : null}
                label={level.label}
                disabled={unavailable}
                title={unavailable ? `${level.label} is not available for this model.` : undefined}
                onClick={() => setThinking(level.id)}
                onContextMenu={unavailable ? undefined : (event) => openDefaultMenu(event, { kind: "thinking", level: level.id, x: event.clientX, y: event.clientY })}
              />
              );
            })}
          </ContextMenu>
        ) : null}
        {defaultMenu?.kind === "model" ? (
          <ContextMenu id={sid("agent-model-default-menu")} label="Model default" x={defaultMenu.x} y={defaultMenu.y} nested className="z-[60] max-w-96" onClose={() => setDefaultMenu(null)} onEscape={() => { closeMenu(); return true; }}>
            <ContextMenuItem
              id={sid("agent-model-set-default")}
              icon={<Star id={sid("agent-model-set-default-icon")} size={14} />}
              label={defaultChoiceMenuLabel(defaultMenu.model ? (catalog.find((item) => item.id === defaultMenu.model)?.name ?? defaultMenu.model) : "Default")}
              title={defaultMenu.model ? `Use ${catalog.find((item) => item.id === defaultMenu.model)?.name ?? defaultMenu.model} as the default model for ${agent}.` : `Let ${agent} choose the default model.`}
              disabled={(agentSettings.models[agent] ?? "") === defaultMenu.model}
              onClick={() => persistDefaults((agents) => agentSettingsWithDefaultModel(agents, agent, defaultMenu.model), "Could not save the default model.")}
            />
          </ContextMenu>
        ) : null}
        {defaultMenu?.kind === "thinking" ? (
          <ContextMenu id={sid("agent-thinking-default-menu")} label="Thinking default" x={defaultMenu.x} y={defaultMenu.y} nested className="z-[60] max-w-96" onClose={() => setDefaultMenu(null)} onEscape={() => { closeMenu(); return true; }}>
            <ContextMenuItem
              id={sid("agent-thinking-set-default-provider")}
              icon={<Star id={sid("agent-thinking-set-default-provider-icon")} size={14} />}
              label={defaultThinkingMenuLabel(defaultMenu.level ? (THINKING_LEVELS.find((level) => level.id === defaultMenu.level)?.label ?? defaultMenu.level) : "Default", "Provider")}
              title={defaultMenu.level ? `Use ${THINKING_LEVELS.find((level) => level.id === defaultMenu.level)?.label ?? defaultMenu.level} thinking as the default for ${agent}.` : `Leave thinking to ${agent} by default.`}
              disabled={(agentSettings.thinking[agent] ?? null) === defaultMenu.level}
              onClick={() => persistDefaults((agents) => agentSettingsWithProviderThinking(agents, agent, defaultMenu.level), "Could not save the default thinking level.")}
            />
            <ContextMenuItem
              id={sid("agent-thinking-set-default-model")}
              icon={<Star id={sid("agent-thinking-set-default-model-icon")} size={14} />}
              label={defaultThinkingMenuLabel(defaultMenu.level ? (THINKING_LEVELS.find((level) => level.id === defaultMenu.level)?.label ?? defaultMenu.level) : "Default", "Model")}
              title={!model ? "Choose a model before saving a model thinking default." : defaultMenu.level ? `Use ${THINKING_LEVELS.find((level) => level.id === defaultMenu.level)?.label ?? defaultMenu.level} thinking as the default for this model.` : "Clear the saved thinking default for this model."}
              disabled={!model || (agentSettings.modelThinking[agent]?.[model] ?? null) === defaultMenu.level}
              onClick={() => persistDefaults((agents) => agentSettingsWithModelThinking(agents, agent, model, defaultMenu.level), "Could not save the default thinking level.")}
            />
          </ContextMenu>
        ) : null}
        {menu?.kind === "list" ? (
          <ContextMenu id={sid("agent-list-menu")} label="Lists" x={menu.x} y={menu.y} anchorRight={menu.right} above {...menuDismiss}>
            <ContextMenuItem id={sid("agent-list-bullet")} icon={<List size={14} />} label="Bullet list" title="Start or toggle a bullet list (- )" onClick={() => chooseList("bullet")} />
            <ContextMenuItem id={sid("agent-list-number")} icon={<ListOrdered size={14} />} label="Numbered list" title="Start or toggle a numbered list (1. )" onClick={() => chooseList("number")} />
            <ContextMenuItem id={sid("agent-list-checklist")} icon={<CheckSquare size={14} />} label="Checklist" title="Start or toggle a checklist (- [ ] )" onClick={() => chooseList("checklist")} />
          </ContextMenu>
        ) : null}
        {menu?.kind === "work" ? (
          <ContextMenu id={sid("agent-work-mode-menu")} label="Work mode" x={menu.x} y={menu.y} anchorRight={menu.right} above {...menuDismiss}>
            {workModes.map((item) => (
              <ContextMenuItem
                id={sid(`agent-work-mode-${item.id}`)}
                key={item.id}
                icon={<WorkModeIcon id={sid(`agent-work-mode-${item.id}-glyph`)} mode={item.id} className={workModeColor(item.id)} />}
                label={item.label}
                title={item.hint}
                labelClassName={workModeColor(item.id)}
                trailing={item.id === work.id ? <Check id={sid(`agent-work-mode-${item.id}-check`)} className="size-3.5 text-zinc-300" /> : null}
                onClick={() => {
                  useAgents.getState().setWorkMode(item.id, target);
                  closeMenu();
                }}
              />
            ))}
            <ContextMenuItem
              id={sid("agent-work-mode-edit")}
              icon={<ListTree id={sid("agent-work-mode-edit-glyph")} size={12} />}
              label="Edit modes"
              title="Open the Modes builder"
              onClick={() => {
                useEditor.getState().openModes(work.id);
                closeMenu();
              }}
            />
          </ContextMenu>
        ) : null}
    </>
  );
}

function WorkModeIcon({ id, mode, className }: { id: string; mode: WorkModeId; className?: string }) {
  const props = { id, size: 12, className };
  if (mode === "plan") return <ListTree {...props} />;
  if (mode === "ask") return <MessageCircle {...props} />;
  if (mode === "debug") return <Bug {...props} />;
  if (mode === "swarm") return <Users {...props} />;
  if (mode === "cheap") return <Coins {...props} />;
  if (mode === "simple") return <Zap {...props} />;
  return <Bot {...props} />;
}

function ToolbarButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}
