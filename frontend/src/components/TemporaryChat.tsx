import { open } from "@tauri-apps/plugin-dialog";
import { standaloneDocument } from "@/lib/git-client";
import { readBinaryFile } from "@/lib/workbench-client";
import { useFiles } from "@/lib/standalone";
import { fileName, sameProject, isImagePath, isPdfPath } from "@/lib/paths";
import { temporaryQuestion, type TemporaryAttachment } from "@/lib/temporary-attachments";
import { ArrowUp, Check, Paperclip, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AiChatModel, AiChatPromptMessage, ThinkingMode } from "../../../types/git";
import { THINKING_LEVELS } from "@/lib/agent-models";
import { gatewayErrorText, listGatewayModels, streamGatewayReply } from "@/lib/ai-chat-gateway";
import { gatewayFast } from "@/lib/fast-mode";
import { cn } from "@/lib/cn";
import { AgentMarkdown } from "./Agent/AgentMarkdown";
import { ChatModeFastToggle } from "./ChatMode/Conversation/ChatModeFastToggle";
import { ContextMenu, ContextMenuItem } from "./ContextMenu";
import { ModelCombobox } from "./Settings/ModelCombobox";
import { ThinkingLevelIcon } from "./ThinkingLevelIcon";

export type { TemporaryAttachment };
type Message = AiChatPromptMessage & { display?: string };
type Props = {
  close: () => void;
  width: number;
  active: string;
  attachments: TemporaryAttachment[];
  setAttachments: React.Dispatch<React.SetStateAction<TemporaryAttachment[]>>;
};

function attached(items: TemporaryAttachment[], path: string) {
  return items.some(item => item.path && sameProject(item.path, path));
}

const attachmentName = (item: TemporaryAttachment) => item.file ? item.file.name : fileName(item.path);
const defaultModel = "openai/gpt-5.4-mini";
const iconButton = "inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500 disabled:opacity-50";

export function TemporaryChat({ close, width, active, attachments, setAttachments }: Props) {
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

  async function chooseAttachments() {
    try {
      const paths = await open({ multiple: true, directory: false, title: "Attach files or images" });
      if (!paths || !input.current) return;
      setAttachments(items => [...items, ...paths.filter(path => !attached(items, path)).map(path => ({ path }))]);
      input.current.focus();
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function send() {
    if (!draft.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const docs = [...useFiles.getState().docs.values()];
    follow.current = true;
    setPending([draft, ...attachments.map(attachmentName)].join("\n"));
    setDraft("");
    setError("");
    try {
      const question = await temporaryQuestion(draft, attachments, {
        name: fileName,
        media: path => isImagePath(path) || isPdfPath(path),
        binary: readBinaryFile,
        document: async path => docs.find(doc => sameProject(doc.path, path)) ?? standaloneDocument(path),
      }, controller.signal);
      const next = [...messages, question];
      const mode = fast ? gatewayFast(model, models) : undefined;
      const text = await streamGatewayReply({
        messages: next, model, thinking: thinking ?? "", fast: !!mode,
      }, controller.signal, {
        onText: delta => setReply(previous => previous + delta),
        onReasoning: delta => setReasoning(previous => previous + delta),
      }, mode);
      controller.signal.throwIfAborted();
      if (!text.trim()) throw new Error("The model returned no text.");
      setAttachments(items => items.filter(item => !attachments.includes(item)));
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
        This conversation and any files you attach go to the selected model via Vercel AI Gateway. Closing this panel clears it locally.
      </p>}
      {messages.map((message, i) => message.role === "user"
        ? <p id={`temporary-message-${i}`} key={i} className="whitespace-pre-wrap text-sky-300">{message.display ?? message.text}</p>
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
      {!!attachments.length && <div id="temporary-attachments" className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
        {attachments.map((item, i) => <button id={`temporary-attachment-${i}`} key={i} disabled={!!pending}
          title={item.path ?? attachmentName(item)} aria-label={"Remove " + attachmentName(item)}
          className="flex max-w-full items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700 focus-visible:outline-sky-500"
          onClick={() => setAttachments(items => items.filter(entry => entry !== item))}>
          <span id={`temporary-attachment-name-${i}`} className="truncate">{attachmentName(item)}</span>
          <X id={`temporary-remove-${i}`} size={12} className="shrink-0" />
        </button>)}
      </div>}
      {active && !attached(attachments, active) && <button id="temporary-current" disabled={!!pending}
        title={"Include current contents of " + active} className="max-w-full self-start truncate rounded px-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500"
        onClick={() => { setAttachments(items => [...items, { path: active }]); input.current?.focus(); }}>
        + Attach {fileName(active)}
      </button>}
      <textarea id="temporary-input" ref={input} autoFocus aria-label="Message" placeholder="Ask a question" rows={3} readOnly={!!pending}
        className="max-h-[40vh] min-h-10 resize-y bg-transparent px-1 text-sm outline-none"
        onPaste={event => {
          if (pending) return;
          const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
          if (!images.length) return;
          event.preventDefault();
          setAttachments(items => [...items, ...images.map(file => ({ file }))]);
        }}
        value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }} />
      <div id="temporary-controls" className="flex items-center gap-1">
        <button id="temporary-attach" title="Attach files or images" aria-label="Attach files or images"
          disabled={!!pending} className={iconButton} onClick={() => void chooseAttachments()}>
          <Paperclip id="temporary-attach-icon" size={14} />
        </button>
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
