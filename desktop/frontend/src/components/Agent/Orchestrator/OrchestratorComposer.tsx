import { listen } from "@tauri-apps/api/event";
import { ArrowLeft, ArrowUp, Network } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AgentSession } from "../../../../../types/agents";
import type { OrchestratorAction, OrchestratorSnapshot, ThinkingMode } from "../../../../../types/git";
import { clampThinking, defaultThinking, offeredThinking, selectableAgents } from "../../../lib/agent-models";
import { orchestratorControl, orchestratorSnapshot } from "../../../lib/git-client";
import { activeRun, compatibleHarness } from "../../../lib/orchestrator";
import { useAgentCatalog } from "../../../lib/stores/agent-catalog";
import { useAgents } from "../../../lib/stores/agents";
import { activeTabOf, agentTabFor, useEditor } from "../../../lib/stores/editor";
import { resolveManagedChat } from "../../../lib/orchestrator-lifecycle";
import { useSettings } from "../../../lib/stores/settings";
import { linkedFolders } from "../../../lib/stores/skills";
import { rulePaths } from "../../../lib/transcript-prompt";
import { readState, writeState } from "../../../lib/workspace-state";
import { Button } from "../../Button";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { AgentSelectors, ComposerToolbarRow } from "../AgentComposerToolbar";
import { useAgentComposerModels } from "../useAgentComposerModels";
import { OrchestratorRunCard, TaskControls } from "./OrchestratorRunCard";

type Props = { Picker: typeof import("../AgentChat").HostProviderPicker; project: string; agent: string; name: string; group?: string; sid: (id: string) => string; focusNonce: number; disabled: boolean; empty: boolean; onDirty: (dirty: boolean) => void; conversation: (runSummary?: React.ReactElement) => React.ReactNode };

export function OrchestratorComposer({ Picker, project, agent, name, group, sid, focusNonce, disabled, empty, onDirty, conversation }: Props) {
  const [state, setState] = useState<OrchestratorSnapshot>();
  const [error, setError] = useState("");
  const [confirmation, setPending] = useState<{ action: OrchestratorAction; revision: number }>();
  const pending = confirmation?.action;
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const key = `orchestrator:${JSON.stringify([project, agent, name])}`;
  const [text, setText] = useState(() => readState(key, ""));
  const [modelId, setModel] = useState<string>(() => readState(`${key}:model`, ""));
  const [level, setLevel] = useState<ThinkingMode | null>(() => readState(`${key}:thinking`, null));
  const input = useRef<HTMLTextAreaElement>(null);
  const choices = useAgentComposerModels(agent);
  const settings = useSettings(s => s.agents);
  const runtime = useAgents(s => s.runtime);
  const providers = selectableAgents(runtime?.orchestratorHarnesses ?? [], settings.enabledAgents, settings.agentOrder, settings.modelIgnore).filter(compatibleHarness);
  const advertised = useAgentCatalog(s => s.advertised);
  const model = choices.resolve(modelId || settings.models[agent] || "") || choices.catalog[0]?.id || "";
  const run = state?.runs.at(-1);
  const active = activeRun(run);
  const offered = offeredThinking(advertised, agent, active && run ? run.model : model);
  const thinking = clampThinking(active && run ? run.thinking : level ?? defaultThinking(settings, agent, model), offered);
  const child = name.startsWith("assignment-");
  const focusedNonce = useRef(0);
  useEffect(() => {
    if (!focusNonce) { focusedNonce.current = 0; return; }
    if (!input.current || disabled || busy || pending || focusedNonce.current === focusNonce) return;
    input.current.focus();
    focusedNonce.current = focusNonce;
  }, [focusNonce, disabled, busy, pending]);
  useEffect(() => { if (!child) onDirty(!!text); }, [child, onDirty, text]);
  useEffect(() => {
    let disposed = false;
    const refresh = () => void orchestratorSnapshot(project, agent, name).then(next => {
      if (!disposed) setState(old => old && next.revision < old.revision ? old : next);
    }).catch(e => { if (!disposed) setError(String(e)); });
    const changed = listen<{project: string; agent: string; session: string}>("orchestrator-changed", ({payload}) => {
      if (payload.project === project && payload.agent === agent && (child || payload.session === name)) refresh();
    });
    const errors = listen<{project: string; session: string; error: string}>("orchestrator-error", ({payload}) => {
      if (!disposed && payload.project === project && payload.session === name) setError(payload.error);
    });
    void changed.then(() => { if (!disposed) refresh(); });
    return () => { disposed = true; void changed.then(stop => stop()); void errors.then(stop => stop()); };
  }, [project, agent, name, child, reload]);
  const draft = (value: string) => { setText(value); writeState(key, value); };
  const navigation = useRef(0);
  useEffect(() => () => { navigation.current++; }, [disabled]);
  const open = async (saved: AgentSession) => {
    const ticket = ++navigation.current;
    const origin = activeTabOf(useEditor.getState())?.id;
    const current = () => {
      const editor = useEditor.getState();
      return navigation.current === ticket && editor.project === project && useAgents.getState().project === project && activeTabOf(editor)?.id === origin;
    };
    if (!current()) return;
    try {
      const chat = await resolveManagedChat(project, agent, saved, current);
      if (!chat || !current()) return;
      useAgents.getState().select(agent, chat.name, chat.recordId);
      useEditor.getState().openAgent(agent, chat.name, { group });
      if (chat.closed) void useAgents.getState().refreshSessions();
    } catch (e) { if (current()) setError(String(e)); }
  };
  const execute = async (action: OrchestratorAction) => {
    if (!state || busy || disabled) return;
    setPending(undefined);
    // A live refresh must never retarget an open confirmation to another run or attempt.
    if (confirmation && confirmation.revision !== state.revision) {
      setError("The run changed. Review the latest assignments and confirm again.");
      return;
    }
    setBusy(true); setError("");
    try {
      await orchestratorControl(state, action);
      if (action.action === "start" || action.action === "instruct") draft("");
      if (action.action === "harness") {
        writeState(`orchestrator:${JSON.stringify([project, action.agent, name])}`, text);
        const editor = useEditor.getState();
        const tab = agentTabFor(editor.tabs, agent, name);
        if (editor.project === project && tab) {
          useAgents.getState().select(action.agent, name, state.parent.recordId);
          editor.retargetAgent(tab.id, action.agent, name);
          void useAgents.getState().refreshSessions();
        }
      }
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const control = (action: OrchestratorAction) => {
    if (!state || pending) return;
    if ("confirmed" in action || action.action === "cleanup") setPending({ action, revision: state.revision });
    else void execute(action);
  };
  const send = () => {
    if (!text.trim() || !state || busy || disabled || run?.phase === "interrupted") return;
    const guidance = { rulePaths: rulePaths(text, [], []), linkedSkills: [...linkedFolders(project)] };
    if (active) control({ action: "instruct", text, guidance });
    else if (model) control({ action: "start", goal: text, model, thinking, confirmed: true, guidance });
  };
  const owned = state?.runs.flatMap(r => r.tasks.map(task => ({ run: r, task, attempt: task.attempts.find(a => a.chat.name === name) }))).find(row => row.attempt);
  const assignment = owned?.attempt?.assignment ?? owned?.task.assignment;
  const latest = owned && owned.attempt === owned.task.attempts.at(-1);
  // Only live controls need a pinned pane. Settled runs share the message scrollback.
  const pinned = active || empty;
  const cards = !child && state && run ? <div key={run.id} className={pinned ? "min-h-16 space-y-2 overflow-auto" : "mt-[var(--chat-message-gap)] space-y-2"}>
    <OrchestratorRunCard id={sid(`orchestrator-run-${run.id}`)} project={project} run={run} open={open} control={disabled || busy ? undefined : control}/>
    {state.runs.length > 1 && <details className="space-y-2">
      <summary className="cursor-pointer rounded py-1 text-zinc-400 hover:text-zinc-200">Previous runs ({state.runs.length - 1})</summary>
      {state.runs.slice(0, -1).reverse().map(r => <OrchestratorRunCard key={r.id} id={sid(`orchestrator-run-${r.id}`)} project={project} run={r} previous open={open}
        control={!active && r.phase === "integrated" && !disabled && !busy ? control : undefined}/>)}
    </details>}
  </div> : undefined;
  return <>
    {conversation(pinned ? undefined : cards)}
    <div id={sid("orchestrator")} className={`orchestrator-text flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto px-3 pb-3 ${empty && !child ? "flex-1" : "max-h-[50%]"}`}>
    {error && <div role="alert" className="text-amber-400">{error} <button id={sid("orchestrator-refresh")} type="button" className="underline" onClick={() => { setError(""); setReload(i => i+1); }}>Refresh</button></div>}
    {child ? <div className="orchestrator-controls space-y-2 overflow-auto rounded-lg border border-zinc-800 p-3">
      {state?.parent.closed && <p>Parent unavailable. Archived conversations can be reopened from History.</p>}
      {state && !state.parent.closed && <Button id={sid("orchestrator-parent")} size="xs" variant="link" className="max-w-full" onClick={() => open(state.parent)}>
        <ArrowLeft size={13} className="shrink-0"/><span className="truncate">{state.parent.title || "Open Orchestrator"}</span>
      </Button>}
      {owned && assignment && <>
        <div className="flex flex-wrap items-center gap-x-2">
          <h3 className="min-w-0 flex-[1_1_12rem] font-semibold text-zinc-100">{assignment.title}</h3>
          <span role="status" className="text-zinc-400 first-letter:uppercase">{latest ? owned.task.state : "Previous attempt"}</span>
          {owned.run === run && latest && <TaskControls id={sid("orchestrator-child")} task={owned.task} run={owned.run} control={disabled || busy || state?.parent.closed ? undefined : control}/>}
        </div>
        <details id={sid("orchestrator-assignment")} className="space-y-1 text-zinc-300">
          <summary className="cursor-pointer text-zinc-400 hover:text-zinc-200">Assignment details · {agent} · {assignment.model} · {assignment.thinking || "Default"}</summary>
          <p className="whitespace-pre-wrap">{assignment.objective}</p>
          <p><strong>Acceptance:</strong> {assignment.acceptance}</p>
          <p><strong>Files:</strong> {assignment.files.join(", ") || "Investigation only"}</p>
          {!!assignment.after.length && <p><strong>After:</strong> {assignment.after.join(", ")}</p>}
          <p><strong>Worktree:</strong> <code>{owned.attempt?.tree.path}</code></p>
        </details>
      </>}
    </div> : <>
      {!run && empty && <div id={sid("orchestrator-empty")} className="my-auto flex flex-col items-center gap-2 py-4 text-center">
        <Network size={26} strokeWidth={1.6} className="text-sky-400"/><h2 className="text-[16px] font-medium text-zinc-100">Orchestrator</h2>
        <p className="max-w-sm text-zinc-400">Describe your goal. I’ll assign independent work to agents, review their findings, and verify the result.</p>
      </div>}
      {pinned && cards}
      <div className="shrink-0 rounded-lg border border-zinc-700 focus-within:border-sky-500/70">
        <textarea ref={input} id={sid("orchestrator-goal")} aria-label={active ? "Update instructions" : "Describe your goal"} rows={run ? 2 : 3} value={text} disabled={disabled || busy}
          onChange={e => draft(e.target.value)} placeholder={active ? "Give the Orchestrator new instructions…" : "Describe your goal…"}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
          className="block w-full resize-none bg-transparent px-3 py-2 outline-none"/>
        <ComposerToolbarRow sid={sid}>
          <AgentSelectors sid={sid} managed agent={agent} providerPicker={<Picker sid={sid} agent={agent} providers={providers} disabled={!!run || disabled || busy || !state} onChange={next => control({ action: "harness", agent: next })}/>}
            catalog={choices.catalog} modelsLoading={choices.modelsLoading} model={active && run ? run.model : model} modelTitle="Orchestrator model"
            setModel={value => { setModel(value); setLevel(null); writeState(`${key}:model`, value); writeState(`${key}:thinking`, null); }}
            offered={offered} thinkingOverride={level} thinkingValue={thinking} setThinking={v => { setLevel(v); writeState(`${key}:thinking`, v); }}
            disabled={active || disabled || busy} workMode="agent" setWorkMode={() => {}} closeMenu={() => input.current?.focus()}/>
          <Button id={sid("orchestrator-send")} size="xs" className="ml-auto" variant="primary" aria-label="Send to Orchestrator" title="Send to Orchestrator (Enter)" disabled={!text.trim() || !state || disabled || busy || run?.phase === "interrupted" || (!active && !model)} onClick={send}><ArrowUp size={14}/></Button>
        </ComposerToolbarRow>
      </div>
    </>}
    <ActionConfirmDialog id={sid("orchestrator-confirm")} open={!!pending} title={pending?.action === "cleanup" ? "Remove integrated worktree?" : "Start Orchestrator with Full Access?"}
      copy={pending?.action === "cleanup" ? `Remove the clean checkout for ${pending.branch}? The branch and transcript will be kept.` : "The Orchestrator and its agents can read and modify files and execute commands with Full Access. Separate Git worktrees are not a sandbox. Agents work from the latest commit. Uncommitted changes are excluded. Verified changes can integrate automatically once your checkout is clean. Other chats keep their existing permissions."}
      confirmLabel={pending?.action === "cleanup" ? "Remove checkout" : pending?.action === "resume" ? "Resume review" : pending?.action === "integrate" ? "Retry integration" : pending?.action === "retry" ? "Retry assignment" : "Start Orchestrator"}
      onClose={() => { setPending(undefined); input.current?.focus(); }} onConfirm={() => pending && void execute(pending)}/>
    </div>
  </>;
}
