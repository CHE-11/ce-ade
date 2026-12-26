import { listen } from "@tauri-apps/api/event";
import { ArrowUp, MessageSquarePlus, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent, AgentPermissionDecision, AgentQuestionAnswer, AgentQuestionRequest } from "../../../../types/agents";
import type { AgentPermissionRequest } from "@/lib/stores/agents";
import { BUILTIN_AGENTS, builtinAgentLabel, selectableAgents } from "@/lib/agent-models";
import {
  agentSessionHistory,
  cancelAgentTurn,
  ensureAgentSession,
  newAgentSession,
  respondAgentPermission,
  respondAgentQuestion,
  sendAgentPrompt,
} from "@/lib/agent-client";
import { listDirectory } from "@/lib/git-client";
import {
  applyKnowledgeEvent,
  composeKnowledgePrompt,
  historyChatItems,
  KNOWLEDGE_AGENT_SESSION,
  knowledgeRulePaths,
  parseSkillMarkdown,
  type KnowledgeChatItem,
  type KnowledgeRule,
  type KnowledgeSkill,
} from "@/lib/knowledge-agent";
import { VAULT_RULES_DIR, VAULT_SKILLS_DIR } from "@/lib/knowledge-vault";
import { slashPath } from "@/lib/knowledge-wiki";
import { joinPath } from "@/lib/paths";
import { readTextFile } from "@/lib/workbench-client";
import { currentAgentPermissions, useSettings } from "@/lib/stores/settings";
import { useAgents } from "@/lib/stores/agents";
import { cn } from "@/lib/cn";
import { AgentMarkdown } from "../Agent/AgentMarkdown";
import { ModelCombobox } from "../Settings/ModelCombobox";
import { useAgentComposerModels } from "../Agent/useAgentComposerModels";

type Props = {
  root: string;
  width: number;
  visible: boolean;
  notePath: string | null;
  noteText: string | null;
  agent: string;
  model: string;
  onAgent: (agent: string) => void;
  onModel: (model: string) => void;
  onClose: () => void;
  onBeforeSend: () => Promise<void>;
  onEdited: () => void;
  onOpen: (path: string) => void;
};

async function listFolder(root: string, folder: string) {
  try {
    return await listDirectory(root, folder);
  } catch {
    return [];
  }
}

async function listSkills(root: string): Promise<KnowledgeSkill[]> {
  const found: KnowledgeSkill[] = [];
  async function walk(folder: string) {
    const entries = await listFolder(root, folder);
    const skillFile = entries.find(entry => entry.kind !== "folder" && entry.name === "SKILL.md");
    if (skillFile && folder !== VAULT_SKILLS_DIR) {
      const relative = slashPath(skillFile.relativePath || folder + "/SKILL.md");
      const skillPath = joinPath(root, relative);
      try {
        const file = await readTextFile(root, relative);
        found.push(parseSkillMarkdown(file.text, folder.slice(VAULT_SKILLS_DIR.length + 1), skillPath));
      } catch {
        found.push({ folder: folder.slice(VAULT_SKILLS_DIR.length + 1), name: folder.split("/").pop() || folder, description: "", path: skillPath, enabled: true });
      }
    }
    for (const entry of entries) {
      if (entry.kind !== "folder") continue;
      await walk(slashPath(entry.relativePath || folder + "/" + entry.name));
    }
  }
  await walk(VAULT_SKILLS_DIR);
  return found.sort((left, right) => left.name.localeCompare(right.name));
}

async function listRules(root: string): Promise<KnowledgeRule[]> {
  const entries = await listFolder(root, VAULT_RULES_DIR);
  const rules: KnowledgeRule[] = [];
  for (const entry of entries) {
    if (entry.kind === "folder" || !/\.mdc$/i.test(entry.name)) continue;
    const relative = slashPath(entry.relativePath || VAULT_RULES_DIR + "/" + entry.name);
    try {
      const file = await readTextFile(root, relative);
      if (file.text.trim()) rules.push({ name: entry.name, path: relative, text: file.text });
    } catch {
      /* A missing rule is left out of the list. */
    }
  }
  return rules.sort((left, right) => Number(left.name !== "rules.mdc") - Number(right.name !== "rules.mdc") || left.name.localeCompare(right.name));
}

function newTurnId() {
  return "turn-knowledge-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

export function KnowledgeChatPanel({ root, width, visible, notePath, noteText, agent, model, onAgent, onModel, onClose, onBeforeSend, onEdited, onOpen }: Props) {
  const runtime = useAgents(state => state.runtime);
  const customAgents = useSettings(state => state.agents.customAgents);
  const enabledAgents = useSettings(state => state.agents.enabledAgents);
  const agentOrder = useSettings(state => state.agents.agentOrder);
  const defaultAgent = useSettings(state => state.agents.defaultAgent);
  const timeoutSecs = useSettings(state => state.agents.timeoutSecs);
  const known = [...new Set([...(runtime?.builtinAgents.length ? runtime.builtinAgents : BUILTIN_AGENTS), ...customAgents.map(item => item.name)])];
  const agents = selectableAgents(known, enabledAgents, agentOrder);
  const selected = agents.includes(agent) ? agent : agents.includes(defaultAgent) ? defaultAgent : agents[0] ?? "codex";
  const labelOf = (name: string) => customAgents.find(item => item.name === name)?.label || builtinAgentLabel(name);
  const { catalog, modelsLoading, resolve } = useAgentComposerModels(selected);
  const chosenModel = resolve(model);
  const [items, setItems] = useState<KnowledgeChatItem[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [recordId, setRecordId] = useState<string | null>(null);
  const [skills, setSkills] = useState<KnowledgeSkill[]>([]);
  const [rules, setRules] = useState<KnowledgeRule[]>([]);
  const [permission, setPermission] = useState<AgentPermissionRequest | null>(null);
  const [question, setQuestion] = useState<AgentQuestionRequest | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [access, setAccess] = useState<"read-project-strict" | "edit-project-ask">("edit-project-ask");
  const turnId = useRef<string | null>(null);
  const allowTurn = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    if (!agent && selected) onAgent(selected);
  }, [agent, selected, onAgent]);

  useEffect(() => {
    if (!visible || !root) return;
    let current = true;
    void Promise.all([listSkills(root), listRules(root)]).then(([nextSkills, nextRules]) => {
      if (!current) return;
      setSkills(nextSkills);
      setRules(nextRules);
    }).catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [visible, root]);

  useEffect(() => {
    if (!root || !selected) return;
    let current = true;
    setItems([]);
    setRecordId(null);
    setError("");
    void ensureAgentSession(root, selected, KNOWLEDGE_AGENT_SESSION).then(async session => {
      if (!current) return;
      setRecordId(session.recordId);
      const history = await agentSessionHistory(root, selected, KNOWLEDGE_AGENT_SESSION, 80, session.recordId);
      if (current) setItems(historyChatItems(history));
    }).catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [root, selected]);

  useEffect(() => {
    const stopEvent = listen<AgentEvent>("agent-event", ({ payload }) => {
      if (!turnId.current || payload.turnId !== turnId.current) return;
      setItems(current => applyKnowledgeEvent(current, payload));
    });
    const stopPermission = listen<AgentPermissionRequest>("agent-permission-request", ({ payload }) => {
      if (!turnId.current || payload.turnId !== turnId.current) return;
      if (allowTurn.current) {
        void respondAgentPermission(payload.turnId, payload.requestId, true, "once").catch(reason => setError(String(reason)));
        return;
      }
      setPermission(payload);
    });
    const stopQuestion = listen<AgentQuestionRequest>("agent-question-request", ({ payload }) => {
      if (!turnId.current || payload.turnId !== turnId.current) return;
      setQuestion(payload);
      setAnswers({});
    });
    const stopCleared = listen<{ requestId: string }>("agent-permission-cleared", ({ payload }) => {
      setPermission(current => current?.requestId === payload.requestId ? null : current);
    });
    const stopQuestionCleared = listen<{ requestId: string }>("agent-question-cleared", ({ payload }) => {
      setQuestion(current => current?.requestId === payload.requestId ? null : current);
    });
    return () => {
      void stopEvent.then(stop => stop());
      void stopPermission.then(stop => stop());
      void stopQuestion.then(stop => stop());
      void stopCleared.then(stop => stop());
      void stopQuestionCleared.then(stop => stop());
    };
  }, []);

  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [items, running, permission, question]);

  const included = useMemo(() => skills.filter(skill => skill.enabled).map(skill => skill.name), [skills]);

  async function send() {
    const text = draft.trim();
    if (!text || running || !root) return;
    setDraft("");
    setError("");
    follow.current = true;
    const id = newTurnId();
    turnId.current = id;
    allowTurn.current = false;
    setRunning(true);
    setItems(current => [...current, { kind: "user", id: "user-" + id, text }]);
    try {
      await onBeforeSend();
      const session = recordId ? { recordId } : await ensureAgentSession(root, selected, KNOWLEDGE_AGENT_SESSION);
      if (!recordId) setRecordId(session.recordId);
      const permissions = await currentAgentPermissions();
      const files = notePath ? [notePath] : [];
      const prompt = composeKnowledgePrompt({ text, skills, root, notePath, noteText, files });
      const result = await sendAgentPrompt({
        turnId: id,
        project: root,
        agent: selected,
        session: KNOWLEDGE_AGENT_SESSION,
        recordId: session.recordId,
        prompt,
        rulePaths: knowledgeRulePaths(root, notePath, files),
        permissionMode: access,
        policyJson: permissions.policyJson,
        alwaysAsk: permissions.alwaysAsk,
        policyOverride: null,
        model: chosenModel || null,
        thinking: null,
        timeoutSecs,
        attachments: [],
        workMode: "agent",
      });
      if (result.recordId) setRecordId(result.recordId);
      if (result.status !== "done" && result.status !== "cancelled") {
        setItems(current => [...current, { kind: "error", id: "error-" + id, text: result.message || result.stderr || "The agent stopped." }]);
      }
      onEdited();
      const [nextSkills, nextRules] = await Promise.all([listSkills(root), listRules(root)]);
      setSkills(nextSkills);
      setRules(nextRules);
    } catch (caught) {
      setError(String(caught));
      setItems(current => [...current, { kind: "error", id: "error-" + id, text: String(caught) }]);
    } finally {
      if (turnId.current === id) turnId.current = null;
      setRunning(false);
      setPermission(null);
      setQuestion(null);
    }
  }

  async function stop() {
    if (!running) return;
    try {
      await cancelAgentTurn(root, selected, KNOWLEDGE_AGENT_SESSION, turnId.current);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function fresh() {
    if (running) await stop();
    try {
      const session = await newAgentSession(root, selected, KNOWLEDGE_AGENT_SESSION);
      setRecordId(session.recordId);
      setItems([]);
      setError("");
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function answerPermission(allow: boolean, decision: AgentPermissionDecision) {
    if (!permission) return;
    if (decision === "allowTurn") allowTurn.current = true;
    try {
      await respondAgentPermission(permission.turnId, permission.requestId, allow, decision);
      setPermission(null);
    } catch (caught) {
      setError(String(caught));
    }
  }

  async function answerQuestion(cancelled: boolean) {
    if (!question) return;
    const payload: AgentQuestionAnswer[] = question.questions.map(item => ({
      id: item.id,
      question: item.question,
      selected: answers[item.id] ? [answers[item.id]] : [],
      other: answers[item.id] && !item.options.some(option => option.label === answers[item.id]) ? answers[item.id] : null,
    }));
    try {
      await respondAgentQuestion(question.requestId, payload, cancelled);
      setQuestion(null);
    } catch (caught) {
      setError(String(caught));
    }
  }

  return (
    <aside id="knowledge-chat" aria-label="Knowledge chat" style={{ width }} className="flex min-w-0 shrink-0 flex-col overflow-hidden border-l border-zinc-800 bg-chrome">
      <div id="knowledge-chat-header" className="flex h-9 items-center gap-1 border-b border-zinc-800 px-2">
        <span id="knowledge-chat-title" className="min-w-0 flex-1 truncate text-xs text-zinc-200">Chat</span>
        <button id="knowledge-chat-new" type="button" title="New chat" aria-label="New chat" className="inline-flex size-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" onClick={() => void fresh()}>
          <MessageSquarePlus id="knowledge-chat-new-icon" size={14} />
        </button>
        <button id="knowledge-chat-close" type="button" title="Close chat" aria-label="Close chat" className="inline-flex size-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" onClick={onClose}>
          <X id="knowledge-chat-close-icon" size={14} />
        </button>
      </div>
      <div id="knowledge-chat-controls" className="flex flex-col gap-1 border-b border-zinc-800 px-2 py-1.5">
        <div id="knowledge-chat-provider-row" className="flex items-center gap-1">
          <select id="knowledge-chat-provider" aria-label="Provider" className="h-7 min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 px-1 text-xs text-zinc-200" value={selected} onChange={event => { onAgent(event.target.value); onModel(""); }}>
            {agents.map(name => <option id={"knowledge-chat-provider-" + name} key={name} value={name}>{labelOf(name)}</option>)}
          </select>
          <select id="knowledge-chat-access" aria-label="Access" className="h-7 rounded border border-zinc-800 bg-zinc-950 px-1 text-xs text-zinc-200" value={access} onChange={event => setAccess(event.target.value === "read-project-strict" ? "read-project-strict" : "edit-project-ask")}>
            <option id="knowledge-chat-access-read" value="read-project-strict">Read</option>
            <option id="knowledge-chat-access-edit" value="edit-project-ask">Edit</option>
          </select>
        </div>
        <div id="knowledge-chat-model">
          <ModelCombobox id="knowledge-chat-model-picker" value={chosenModel} models={catalog} loading={modelsLoading} disabled={running} compact emptyLabel="Default model" onChange={onModel} />
        </div>
        <p id="knowledge-chat-includes" className="truncate text-[11px] text-zinc-500" title={[...rules.map(rule => rule.name), ...included].join(", ")}>
          {rules.length} rule{rules.length === 1 ? "" : "s"} · {included.length} skill{included.length === 1 ? "" : "s"}
          {rules[0] ? <> · <button id="knowledge-chat-open-rules" type="button" className="text-zinc-400 hover:text-zinc-200" onClick={() => onOpen(joinPath(root, rules[0].path))}>{rules[0].name}</button></> : null}
        </p>
      </div>
      <div id="knowledge-chat-log" ref={log} className="min-h-0 flex-1 overflow-y-auto px-2 py-2" onScroll={event => {
        const node = event.currentTarget;
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
      }}>
        {items.length === 0 && <p id="knowledge-chat-empty" className="px-1 text-xs text-zinc-500">Ask about a note, or ask for a draft. Skills and rules come from .ce-ade-vault.</p>}
        {items.map(item => (
          <div id={"knowledge-chat-item-" + item.id} key={item.id} className={cn("mb-2 text-xs", item.kind === "user" ? "text-zinc-100" : "text-zinc-300")}>
            {item.kind === "user" && <p id={"knowledge-chat-user-" + item.id} className="whitespace-pre-wrap rounded bg-zinc-800/80 px-2 py-1.5">{item.text}</p>}
            {item.kind === "message" && <div id={"knowledge-chat-message-" + item.id}><AgentMarkdown id={"knowledge-chat-markdown-" + item.id} source={item.text} project={root} /></div>}
            {item.kind === "thought" && <p id={"knowledge-chat-thought-" + item.id} className="whitespace-pre-wrap text-zinc-500">{item.text}</p>}
            {item.kind === "tool" && <p id={"knowledge-chat-tool-" + item.id} className="truncate text-zinc-400">{item.title} · {item.status}</p>}
            {item.kind === "error" && <p id={"knowledge-chat-error-" + item.id} className="whitespace-pre-wrap text-amber-200">{item.text}</p>}
          </div>
        ))}
        {running && !permission && !question && <p id="knowledge-chat-running" className="text-[11px] text-zinc-500">Working…</p>}
      </div>
      {permission && (
        <div id="knowledge-chat-permission" className="border-t border-zinc-800 px-2 py-2 text-xs text-zinc-200">
          <p id="knowledge-chat-permission-text">{permission.toolCall?.title || permission.prompt || "Allow this action?"}</p>
          <div id="knowledge-chat-permission-actions" className="mt-1.5 flex flex-wrap gap-1">
            <button id="knowledge-chat-allow" type="button" className="rounded bg-zinc-100 px-2 py-0.5 text-zinc-900" onClick={() => void answerPermission(true, "once")}>Allow once</button>
            <button id="knowledge-chat-allow-turn" type="button" className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800" onClick={() => void answerPermission(true, "allowTurn")}>Allow this turn</button>
            <button id="knowledge-chat-deny" type="button" className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800" onClick={() => void answerPermission(false, "deny")}>Deny</button>
          </div>
        </div>
      )}
      {question && (
        <div id="knowledge-chat-question" className="border-t border-zinc-800 px-2 py-2 text-xs text-zinc-200">
          {question.questions.map(item => (
            <div id={"knowledge-chat-question-" + item.id} key={item.id} className="mb-2">
              <p id={"knowledge-chat-question-text-" + item.id}>{item.question}</p>
              <div id={"knowledge-chat-question-options-" + item.id} className="mt-1 flex flex-wrap gap-1">
                {item.options.map(option => (
                  <button id={"knowledge-chat-question-option-" + item.id + "-" + option.label} key={option.label} type="button" className={cn("rounded px-2 py-0.5", answers[item.id] === option.label ? "bg-zinc-100 text-zinc-900" : "text-zinc-300 hover:bg-zinc-800")} onClick={() => setAnswers(current => ({ ...current, [item.id]: option.label }))}>{option.label}</button>
                ))}
              </div>
              <input id={"knowledge-chat-question-other-" + item.id} className="mt-1 h-7 w-full rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200" value={answers[item.id] ?? ""} onChange={event => setAnswers(current => ({ ...current, [item.id]: event.target.value }))} />
            </div>
          ))}
          <div id="knowledge-chat-question-actions" className="flex gap-1">
            <button id="knowledge-chat-question-send" type="button" className="rounded bg-zinc-100 px-2 py-0.5 text-zinc-900" onClick={() => void answerQuestion(false)}>Answer</button>
            <button id="knowledge-chat-question-cancel" type="button" className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800" onClick={() => void answerQuestion(true)}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p id="knowledge-chat-status" role="alert" className="border-t border-zinc-800 px-2 py-1 text-[11px] text-red-300">{error}</p>}
      <form id="knowledge-chat-composer" className="flex items-end gap-1 border-t border-zinc-800 p-2" onSubmit={event => { event.preventDefault(); void send(); }}>
        <textarea id="knowledge-chat-input" aria-label="Message" rows={3} className="min-h-16 min-w-0 flex-1 resize-none rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 outline-none focus:border-zinc-600" placeholder="Write, read, or ask about this vault" value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void send();
          }
        }} />
        {running ? (
          <button id="knowledge-chat-stop" type="button" aria-label="Stop" title="Stop" className="inline-flex size-7 items-center justify-center rounded bg-zinc-800 text-zinc-100" onClick={() => void stop()}>
            <Square id="knowledge-chat-stop-icon" size={12} />
          </button>
        ) : (
          <button id="knowledge-chat-send" type="submit" aria-label="Send" title="Send" disabled={!draft.trim()} className="inline-flex size-7 items-center justify-center rounded bg-zinc-100 text-zinc-900 disabled:opacity-40">
            <ArrowUp id="knowledge-chat-send-icon" size={14} />
          </button>
        )}
      </form>
    </aside>
  );
}
