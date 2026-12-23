import { ArrowUp, Check, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AiChatModel, ThinkingMode } from "../../../types/git";
import { THINKING_LEVELS } from "@/lib/agent-models";
import { gatewayErrorText, listGatewayModels, streamGatewayReply } from "@/lib/ai-chat-gateway";
import { gatewayFast } from "@/lib/fast-mode";
import { cn } from "@/lib/cn";
import { AgentMarkdown } from "./Agent/AgentMarkdown";
import { ChatModeFastToggle } from "./ChatMode/Conversation/ChatModeFastToggle";
import { ContextMenu, ContextMenuItem } from "./ContextMenu";
import { ModelCombobox } from "./Settings/ModelCombobox";
import { ThinkingLevelIcon } from "./ThinkingLevelIcon";

type Message = { role: "user" | "assistant"; text: string };
const defaultModel = "openai/gpt-5.4-mini";
const iconButton = "inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500 disabled:opacity-50";

export function TemporaryChat({ close, width }: { close: () => void; width: number }) {
  const [models, setModels] = useState<AiChatModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [model, setModel] = useState(defaultModel);
  const [thinking, setThinking] = useState<ThinkingMode>();
  const [fast, setFast] = useState(false);
  const [menu, setMenu] = useState<DOMRect>();
  const [catalogError, setCatalogError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reply, setReply] = useState("");
  const [reasoning, setReasoning] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const thinkingButton = useRef<HTMLButtonElement>(null);
  const level = THINKING_LEVELS.find(item => item.id === thinking)?.label ?? "Default";
  const catalog = useMemo(() => models.map(item => ({
    id: item.id, name: item.name || item.id,
    inputPerMillion: item.inputPerMillion ?? Number.NaN,
    outputPerMillion: item.outputPerMillion ?? Number.NaN,
  })), [models]);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setCatalogError("");
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        const items = await listGatewayModels();
        if (current) setModels(items);
      } catch (reason) {
        if (current) setCatalogError(gatewayErrorText(reason));
      } finally {
        if (current) setLoading(false);
      }
    });
    return () => { current = false; };
  }, [attempt]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const request = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => () => { request.current?.abort(); }, []);
  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, pending, reply, reasoning]);

  async function send() {
    if (!draft.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const next: Message[] = [...messages, { role: "user", text: draft }];
    follow.current = true;
    setPending(draft);
    setDraft("");
    setError("");
    try {
      const mode = fast ? gatewayFast(model, models) : undefined;
      const text = await streamGatewayReply({
        messages: next, model, thinking: thinking ?? "", fast: !!mode,
      }, controller.signal, {
        onText: delta => setReply(previous => previous + delta),
        onReasoning: delta => setReasoning(previous => previous + delta),
      }, mode);
      controller.signal.throwIfAborted();
      if (!text.trim()) throw new Error("The model returned no text.");
      setMessages([...next, { role: "assistant", text }]);
    } catch (reason) {
      setDraft(draft);
      if (!controller.signal.aborted) setError(gatewayErrorText(reason));
    } finally {
      request.current = null;
      setPending("");
      setReply("");
      setReasoning("");
      input.current?.focus();
    }
  }

  function closeMenu() {
    setMenu(undefined);
    thinkingButton.current?.focus();
  }

  return <aside id="temporary-chat" aria-label="Temporary chat" style={{ width }}
    className="flex min-w-0 shrink-0 flex-col bg-chrome text-xs">
    <div id="temporary-header" className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 px-3">
      Temporary chat
      <button id="temporary-close" className={iconButton} aria-label="Clear and close temporary chat" title="Clear and close temporary chat" onClick={close}>
        <X id="temporary-close-icon" size={14} />
      </button>
    </div>
    <div id="temporary-log" role="log" ref={log}
      onScroll={({ currentTarget }) => {
        follow.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 32;
      }}
      className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-sm break-words">
      {!messages.length && !pending && <p id="temporary-info" className="text-xs leading-5 text-zinc-400">
        Only this conversation goes to the selected model via Vercel AI Gateway. Closing this panel clears it locally.
      </p>}
      {messages.map((message, i) => message.role === "user"
        ? <p id={`temporary-message-${i}`} key={i} className="whitespace-pre-wrap text-sky-300">{message.text}</p>
        : <AgentMarkdown id={`temporary-message-${i}`} key={i} source={message.text} project={null} copyCodeBlocks />)}
      {pending && <p id="temporary-question" className="whitespace-pre-wrap text-sky-300">{pending}</p>}
      {reasoning && <details id="temporary-reasoning" className="text-xs text-zinc-400">
        <summary id="temporary-reasoning-label" className="cursor-pointer">Thinking</summary>{reasoning}
      </details>}
      {pending && !reply && !reasoning && <p id="temporary-wait" className="text-zinc-400">Thinking…</p>}
      {reply && <p id="temporary-reply" className="whitespace-pre-wrap">{reply}</p>}
    </div>
    {error && <p id="temporary-error" role="alert" className="px-3 text-amber-300">{error}</p>}
    {catalogError && <div id="temporary-catalog-error" className="px-3 text-amber-300" title={catalogError}>
      Models unavailable. <button id="temporary-retry" className="underline" onClick={() => setAttempt(a => a + 1)}>Retry</button>
    </div>}
    <div id="temporary-compose" className="m-2 flex flex-col gap-2 rounded-lg border border-zinc-700 bg-zinc-900 p-2 focus-within:border-zinc-500">
      <textarea id="temporary-input" ref={input} autoFocus aria-label="Message" placeholder="Ask a question" rows={3} readOnly={!!pending}
        className="max-h-[40vh] min-h-10 resize-y bg-transparent px-1 text-sm outline-none"
        value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }} />
      <div id="temporary-controls" className="flex items-center gap-1">
        <ModelCombobox id="temporary-model" compact allowCustom className="min-w-0 flex-1 [&>button]:max-w-full" title="Model"
          value={model} models={catalog} loading={loading} disabled={!!pending} emptyLabel={defaultModel}
          onChange={next => setModel(next || defaultModel)} />
        <button id="temporary-thinking" ref={thinkingButton} aria-haspopup="menu" aria-expanded={!!menu}
          aria-label={`Thinking level: ${level}`} title={`${level} thinking`} className={iconButton} disabled={!!pending}
          onClick={event => setMenu(event.currentTarget.getBoundingClientRect())}>
          <ThinkingLevelIcon id="temporary-thinking-icon" level={thinking} size={14} />
        </button>
        <ChatModeFastToggle id="temporary-fast" model={model} models={models} active={fast}
          onChange={(enabled, base) => { if (base) setModel(base); setFast(enabled); }} />
        <button id="temporary-send" disabled={!pending && !draft.trim()} title={pending ? "Stop" : "Send (Enter)"}
          aria-label={pending ? "Stop" : "Send"} className={cn(iconButton, "bg-sky-500/20 text-sky-300 hover:bg-sky-500/30")}
          onClick={() => pending ? request.current?.abort() : void send()}>
          {pending ? <Square id="temporary-stop-icon" size={12} /> : <ArrowUp id="temporary-send-icon" size={15} />}
        </button>
      </div>
    </div>
    {menu && <ContextMenu id="temporary-thinking-menu" label="Thinking" x={menu.left} y={menu.top} anchorRight={menu.right} above onClose={closeMenu}>
      {[{ id: undefined, label: "Default" }, ...THINKING_LEVELS].map(item => {
        const id = "temporary-thinking-" + (item.id ?? "default");
        return <ContextMenuItem id={id} key={id} label={item.label} icon={<ThinkingLevelIcon id={id + "-icon"} level={item.id} />}
          trailing={thinking === item.id ? <Check id={id + "-check"} /> : null}
          onClick={() => { setThinking(item.id); closeMenu(); }} />;
      })}
    </ContextMenu>}
  </aside>;
}
