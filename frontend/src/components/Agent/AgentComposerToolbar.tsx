import { FastToggle } from "../FastToggle";
import { Crop, Monitor, MousePointerSquareDashed, Zap } from "lucide-react";
import { useEditor, type BrowserEditorTab } from "../../lib/stores/editor";
import { browserLabel } from "../../lib/browser-address";
import type { PickSource } from "../../lib/selection-capture";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { agentFast, supportsFast } from "../../lib/fast-mode";
import { SwarmControls } from "./SwarmControls";
import { ArrowUp, Bot, Bug, Check, CheckSquare, Coins, FileText, Library, List, ListOrdered, ListPlus, ListTree, MessageCircle, Paperclip, Shield, Square, Users } from "lucide-react";
import { memo, useEffect, useCallback, useState, type ReactNode, type RefObject } from "react";
import type { AgentPermissionMode, ThinkingMode } from "../../../../types/git";
import { antigravityBaseModel, antigravityEffort, chatRuntimeOf, defaultThinking, RUNTIME_LABELS, THINKING_LEVELS } from "../../lib/agent-models";
import { AGENT_PERMISSIONS } from "../../lib/agent-security";
import { WORK_MODES, type WorkModeId } from "../../lib/agent-work-modes";
import { cn } from "../../lib/cn";
import { useAgents, type SessionState } from "../../lib/stores/agents";
import { useLayout } from "../../lib/stores/layout";
import { saveAgentPermission, useSettings } from "../../lib/stores/settings";
import { useSentSkillCount } from "../../lib/stores/skills";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { ThinkingLevelIcon } from "../ThinkingLevelIcon";
import { ModelCombobox } from "../Settings/ModelCombobox";
import type { ComposerInputHandle } from "./ComposerInput";
import { useAgentComposerModels } from "./useAgentComposerModels";

const WORK_MODE_COLORS: Record<WorkModeId, string> = {
  plan: "text-yellow-400",
  ask: "text-green-400",
  agent: "text-purple-400",
  cheap: "text-emerald-400",
  simple: "text-sky-400",
  debug: "text-orange-400",
  swarm: "text-red-400",
};

const MemoModelCombobox = memo(ModelCombobox);

export function AgentComposerToolbar({
  sid, project, multiProject, session, target, inputRef, agent, workMode, visible, running, providerPicker, onSummarize, sendDisabled, submitHint, send, pickMedia, pickComponent, picking, toggleList,
}: {
  sid: (id: string) => string;
  project: string | null;
  multiProject: boolean;
  session: Pick<SessionState, "name" | "recordId" | "model" | "thinking" | "fast"> | null;
  target?: { agent: string; session: string };
  inputRef: RefObject<ComposerInputHandle | null>;
  agent: string;
  workMode: WorkModeId;
  visible: boolean;
  running: boolean;
  providerPicker?: React.ReactNode;
  onSummarize?: () => void;
  sendDisabled: boolean;
  submitHint: string;
  send: () => void;
  pickMedia: () => void;
  pickComponent?: (source: PickSource, full?: boolean) => void;
  picking: boolean;
  toggleList: (kind: "bullet" | "number" | "checklist") => void;
}) {
  const [menu, setMenu] = useState<{ kind: "permission" | "work" | "thinking" | "list" | "pick"; x: number; y: number; right: number } | null>(null);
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
  // A chat without a record starts on the runtime chosen in Settings.
  const runtime = chatRuntimeOf(session?.recordId, agent, agentSettings.chatRuntime);
  const permission = AGENT_PERMISSIONS.find((item) => item.mode === agentSettings.permissionMode) ?? AGENT_PERMISSIONS.find(item => item.mode === "read-project-strict")!;
  const { accessible, catalog, modelsLoading, modelsError, resolve } = useAgentComposerModels(agent);
  const requested = session?.model ?? agentSettings.models[agent] ?? "";
  const model = resolve(requested);
  const modelUnavailable = Boolean(model && accessible && !accessible.some(item => item.id === model));
  const canFast = useAgentCatalog(state => supportsFast(state.advertised, agent, model));
  useEffect(() => {
    if (!visible || agent !== "codex") return;
    const store = useAgentCatalog.getState();
    if (!store.probing.includes(agent) && !store.advertised?.some(row => row.agent === agent && row.session === "ce-ade-models")) {
      store.probeProvider(agent, false);
    }
  }, [agent, visible]);
  const remapped = Boolean(model && requested && model !== requested && antigravityBaseModel(requested) === model);
  const savedThinking = defaultThinking(agentSettings, agent, model);
  const savedThinkingLevel = savedThinking ? THINKING_LEVELS.find((level) => level.id === savedThinking) : undefined;
  const thinkingOverride = model === requested || remapped ? session?.thinking ?? null : null;
  const thinkingValue = thinkingOverride ?? (remapped ? antigravityEffort(requested) : null) ?? savedThinking;
  const thinking = thinkingValue ? THINKING_LEVELS.find((level) => level.id === thinkingValue) : undefined;
  const sentSkills = useSentSkillCount();
  const work = WORK_MODES.find((item) => item.id === workMode) ?? WORK_MODES[1];

  const closeMenu = () => {
    setMenu(null);
    inputRef.current?.focusAtLastCaret();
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
                setMenu({ kind: "thinking", x: rect.left, y: rect.top, right: rect.right });
              }}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <ThinkingLevelIcon id={sid("agent-thinking-icon")} level={thinking?.id} size={14} />
              <span id={sid("agent-thinking-label")}>{thinking?.label ?? "Default"}</span>
            </button>
        </div>
        {workMode !== "simple" && <>
        {canFast && !modelUnavailable && (
          <FastToggle id={sid("agent-fast")} active={agentFast(agentSettings, agent, model, model === requested ? session?.fast : null)}
            onChange={fast => {
              useAgents.getState().setFast(fast, target);
              inputRef.current?.focusAtLastCaret();
            }} />
        )}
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
        </>}
        <span
          id={sid("agent-runtime")}
          title={runtime === "daemon"
            ? "This chat runs in ce-ade's agent service and keeps working when the window closes."
            : `This chat runs on ${RUNTIME_LABELS[runtime]}. A chat with messages stays on the runtime it started with. Settings > AI Agent picks the runtime for new chats.`}
          className="shrink-0 cursor-default rounded border border-zinc-700 px-1 text-[10px] leading-4 text-zinc-400"
        >
          {RUNTIME_LABELS[runtime]}
        </span>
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
          id={sid("agent-skills")}
          type="button"
          title={sentSkills > 0 ? `${sentSkills} ${sentSkills === 1 ? "skill is" : "skills are"} sent with each message` : "Skills and information for the agent"}
          aria-label="Skills"
          onClick={() => {
            inputRef.current?.focusAtLastCaret();
            useLayout.getState().showTool("skills");
          }}
          className="flex h-6 items-center gap-1 rounded px-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <Library id={sid("agent-skills-icon")} size={13} />
          {sentSkills > 0 ? (
            <span id={sid("agent-skills-count")} className="tabular-nums">
              {sentSkills}
            </span>
          ) : null}
        </button>
        {running ? (
          <button
            id={sid("agent-stop")}
            type="button"
            title="Stop (Esc)"
            aria-label="Stop the agent"
            onClick={() => {
              void useAgents.getState().cancel(target);
              inputRef.current?.focusAtLastCaret();
            }}
            className="flex size-7 items-center justify-center rounded-md bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
          >
            <Square id={sid("agent-stop-icon")} size={11} fill="currentColor" />
          </button>
        ) : null}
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
        <button
          id={sid("agent-send")}
          type="button"
          title={running ? `Queue (${submitHint})` : `Send (${submitHint})`}
          aria-label="Send"
          disabled={sendDisabled}
          onClick={send}
          className="flex size-7 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:bg-zinc-800 disabled:text-zinc-600"
        >
          {running ? <ListPlus id={sid("agent-send-icon")} size={14} /> : <ArrowUp id={sid("agent-send-icon")} size={14} />}
        </button>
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
          <ContextMenu id={sid("agent-thinking-menu")} label="Thinking" x={menu.x} y={menu.y} anchorRight={menu.right} above {...menuDismiss}>
            <ContextMenuItem
              id={sid("agent-thinking-default")}
              icon={<ThinkingLevelIcon id={sid("agent-thinking-default-glyph")} level={savedThinkingLevel?.id} />}
              trailing={!thinkingOverride ? <Check id={sid("agent-thinking-default-check")} className="text-zinc-300" /> : null}
              label={savedThinkingLevel ? `Default (${savedThinkingLevel.label})` : "Default"}
              title={savedThinkingLevel ? `Use ${savedThinkingLevel.label}, the saved default for this model.` : "Leave the thinking level to the agent."}
              onClick={() => setThinking(null)}
            />
            {THINKING_LEVELS.map((level) => (
              <ContextMenuItem
                id={sid(`agent-thinking-${level.id}`)}
                key={level.id}
                icon={<ThinkingLevelIcon id={sid(`agent-thinking-${level.id}-glyph`)} level={level.id} />}
                trailing={level.id === thinkingOverride ? <Check id={sid(`agent-thinking-${level.id}-check`)} className="text-zinc-300" /> : null}
                label={level.label}
                onClick={() => setThinking(level.id)}
              />
            ))}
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
            {WORK_MODES.map((item) => (
              <ContextMenuItem
                id={sid(`agent-work-mode-${item.id}`)}
                key={item.id}
                icon={<WorkModeIcon id={sid(`agent-work-mode-${item.id}-glyph`)} mode={item.id} className={WORK_MODE_COLORS[item.id]} />}
                label={item.label}
                title={item.hint}
                labelClassName={WORK_MODE_COLORS[item.id]}
                trailing={item.id === work.id ? <Check id={sid(`agent-work-mode-${item.id}-check`)} className="size-3.5 text-zinc-300" /> : null}
                onClick={() => {
                  useAgents.getState().setWorkMode(item.id, target);
                  closeMenu();
                }}
              />
            ))}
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
