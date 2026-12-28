import { open } from "@tauri-apps/plugin-dialog";
import { standaloneDocument } from "@/lib/git-client";
import { mentionedKnowledgePaths, type KnowledgePath } from "@/lib/knowledge-mentions";
import { usePathDragComposer } from "@/lib/path-drag";
import { indexProject, mentionSearch, readBinaryFile, statPath } from "@/lib/workbench-client";
import { temporaryFiles } from "@/lib/standalone";
import { fileName, isAbsolutePath, isImagePath, isPdfPath, joinPath, relativeTo, sameProject } from "@/lib/paths";
import { temporaryQuestion, type TemporaryAttachment, type TemporaryMention } from "@/lib/temporary-attachments";
import { ArrowUp, Check, Copy, Loader2, Paperclip, Square, SquarePen, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AiChatModel, AiChatPromptMessage, ThinkingMode } from "../../../types/git";
import { ImageInputNotice } from "./ModelInputs";
import { rejectsImages, THINKING_LEVELS } from "@/lib/agent-models";
import { gatewayErrorText, listGatewayModels, streamGatewayReply } from "@/lib/ai-chat-gateway";
import { gatewayFast } from "@/lib/fast-mode";
import { cn } from "@/lib/cn";
import { AgentMarkdown } from "./Agent/AgentMarkdown";
import { MentionText } from "./Agent/MentionChip";
import { ChatModeFastToggle } from "./ChatMode/Conversation/ChatModeFastToggle";
import { ContextMenu, ContextMenuItem } from "./ContextMenu";
import { FileIcon } from "./Editor/FileIcon";
import { ModelCombobox } from "./Settings/ModelCombobox";
import { TemporaryComposer, type TemporaryComposerHandle } from "./TemporaryComposer";
import { ThinkingLevelIcon } from "./ThinkingLevelIcon";

export type { TemporaryAttachment };
type Message = AiChatPromptMessage & {
  /** What the user typed, without the file contents added for the model. */
  question?: string;
  names?: string[];
  notes?: string[];
  stopped?: boolean;
};
type Props = {
  root: string;
  close: () => void;
  width: number;
  active: string;
  attachments: TemporaryAttachment[];
  setAttachments: React.Dispatch<React.SetStateAction<TemporaryAttachment[]>>;
  /** Files and folders picked in the Explorer, waiting to be added to the message. */
  mentions: KnowledgePath[];
  onMentioned: () => void;
};

const CHAT_ID = "temporary-chat";
const FOLDER_LIST_LIMIT = 500;

/** Finds the files and folders behind each `@path`. Other `@` words stay as plain text. */
async function resolveMentions(root: string, text: string) {
  const found: TemporaryMention[] = [];
  const missing: string[] = [];
  if (!root) return { found, missing };
  for (const { path } of mentionedKnowledgePaths(text)) {
    const inside = isAbsolutePath(path) ? relativeTo(root, path) : path.replaceAll("\\", "/");
    // "Look at @src/app.ts." ends the sentence, not the file name.
    const trimmed = inside?.replace(/[.,;:!?)]+$/, "");
    let label = "";
    let folder = false;
    for (const candidate of new Set([trimmed, inside])) {
      if (!candidate) continue;
      const stat = await statPath(root, candidate).catch(() => null);
      if (!stat?.exists) continue;
      label = candidate;
      folder = stat.folder;
      break;
    }
    if (!label) {
      missing.push(path);
      continue;
    }
    const mention: TemporaryMention = { label, path: joinPath(root, label) };
    if (folder) {
      await indexProject(root);
      // The search leaves out ignored files and files hidden from agents.
      const hits = await mentionSearch(root, label + "/", "files", FOLDER_LIST_LIMIT, []);
      const prefix = label.toLowerCase() + "/";
      mention.folder = {
        files: hits.filter(hit => !hit.folder && hit.path.toLowerCase().startsWith(prefix))
          .map(hit => ({ label: hit.path, path: joinPath(root, hit.path) })),
        more: hits.length >= FOLDER_LIST_LIMIT,
      };
    }
    found.push(mention);
  }
  return { found, missing };
}

function UserBubble({ id, message }: { id: string; message: Message }) {
  return <article id={id} aria-label="You" className="flex flex-col items-end gap-1">
    <div id={id + "-bubble"} className="max-w-[85%] rounded-2xl rounded-br-md bg-sky-600/20 px-3 py-2 text-zinc-100">
      <p id={id + "-text"} className="whitespace-pre-wrap" style={chatText}><MentionText id={id + "-mentions"} text={message.question ?? message.text} /></p>
      {!!message.names?.length && <div id={id + "-files"} className="mt-1.5 flex flex-wrap gap-1">
        {message.names.map((name, i) => <span id={`${id}-file-${i}`} key={i} title={name}
          className="inline-flex max-w-full items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-xs">
          <FileIcon id={`${id}-file-icon-${i}`} path={name} size={12} />
          <span id={`${id}-file-name-${i}`} className="truncate">{name}</span>
        </span>)}
      </div>}
    </div>
    {message.notes?.map((note, i) => <p id={`${id}-note-${i}`} key={i} className="max-w-[85%] text-right text-xs text-zinc-400">{note}</p>)}
  </article>;
}

const chatText = { fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" };
const replyBubble = "min-w-0 max-w-[92%] rounded-2xl rounded-bl-md border border-zinc-800 bg-zinc-900 px-3 py-2";

function attached(items: TemporaryAttachment[], path: string) {
  return items.some(item => item.path && sameProject(item.path, path));
}

const attachmentName = (item: TemporaryAttachment) => item.file ? item.file.name : fileName(item.path);
const defaultModel = "openai/gpt-5.4-mini";
const iconButton = "inline-flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500 disabled:opacity-50";

export function TemporaryChat({ root, close, width, active, attachments, setAttachments, mentions, onMentioned }: Props) {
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
  const input = useRef<TemporaryComposerHandle>(null);
  const panel = useRef<HTMLElement>(null);
  const dropping = usePathDragComposer() === CHAT_ID;
  const docs = temporaryFiles.useFiles(state => state.docs);
  const openKey = [...docs.keys()].flatMap(path => relativeTo(root, path) || []).join("\n");
  const openPaths = useMemo(() => openKey ? openKey.split("\n") : [], [openKey]);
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
  const [pending, setPending] = useState<Message>();
  const [copied, setCopied] = useState(-1);
  const request = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => () => { request.current?.abort(); }, []);
  useEffect(() => { input.current?.focus(); }, []);

  /** Files and folders inside the open folder become `@` chips. A file from elsewhere is attached. */
  function mention(paths: KnowledgePath[]) {
    const inside: KnowledgePath[] = [];
    for (const { path, folder } of paths) {
      const relative = isAbsolutePath(path) ? relativeTo(root, path) : path;
      if (relative) inside.push({ path: relative, folder });
      else if (relative === null && !folder) setAttachments(items => attached(items, path) ? items : [...items, { path }]);
    }
    input.current?.mention(inside);
  }
  const mentionRef = useRef(mention);
  mentionRef.current = mention;
  const taken = useRef<KnowledgePath[]>(undefined);
  useEffect(() => {
    if (!mentions.length || taken.current === mentions) return;
    taken.current = mentions;
    mentionRef.current(mentions);
    onMentioned();
  }, [mentions, onMentioned]);

  // Explorer rows use pointer drags and report the drop with this event.
  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    const drop = (event: Event) => {
      const { detail } = event as CustomEvent<KnowledgePath | KnowledgePath[]>;
      mentionRef.current([detail].flat().filter(item => item?.path));
    };
    node.addEventListener("ce-ade-attach-path", drop);
    return () => node.removeEventListener("ce-ade-attach-path", drop);
  }, []);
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

  const noImages = rejectsImages(model, models);
  // Temporary chat resends previous messages, including their image bytes.
  const historyImages = noImages && messages.some(message => message.images?.some(image => image.mime.startsWith("image/")));
  const imageBlocked = historyImages || (noImages && attachments.some(item => item.file ? true : isImagePath(item.path)));

  async function send() {
    const draft = (input.current?.value() ?? "").trim();
    if (!draft || request.current || imageBlocked) return;
    const controller = new AbortController();
    request.current = controller;
    const docs = [...temporaryFiles.useFiles.getState().docs.values()];
    let question: Message | undefined;
    let partial = "";
    follow.current = true;
    setPending({ role: "user", text: draft, names: attachments.map(attachmentName) });
    setDraft("");
    setError("");
    const finish = (sent: Message, answer: Message) => {
      setAttachments(items => items.filter(item => !attachments.includes(item)));
      setMessages([...messages, sent, answer]);
    };
    try {
      const { found, missing } = await resolveMentions(root, draft);
      const prepared = await temporaryQuestion(draft, attachments, {
        name: fileName,
        media: path => isImagePath(path) || isPdfPath(path),
        binary: readBinaryFile,
        document: async path => docs.find(doc => sameProject(doc.path, path)) ?? standaloneDocument(path),
      }, controller.signal, found);
      question = { ...prepared, notes: [...prepared.notes, ...missing.map(path => `@${path} was not found, so it was sent as text`)] };
      if (noImages && question.images?.some(image => image.mime.startsWith("image/"))) {
        throw new Error(`Images not accepted by ${model}. Remove image mentions or switch models.`);
      }
      setPending(question);
      const mode = fast ? gatewayFast(model, models) : undefined;
      const text = await streamGatewayReply({
        messages: [...messages, question], model, thinking: thinking ?? "", fast: !!mode,
      }, controller.signal, {
        onText: delta => { partial += delta; setReply(partial); },
        onReasoning: delta => setReasoning(previous => previous + delta),
      }, mode);
      controller.signal.throwIfAborted();
      if (!text.trim()) throw new Error("The model returned no text.");
      finish(question, { role: "assistant", text });
    } catch (reason) {
      // Stopping keeps what was already written.
      if (controller.signal.aborted && question && partial.trim()) finish(question, { role: "assistant", text: partial, stopped: true });
      else {
        setDraft(current => current.trim() ? draft + "\n" + current : draft);
        if (!controller.signal.aborted) setError(gatewayErrorText(reason));
      }
    } finally {
      request.current = null;
      setPending(undefined);
      setReply("");
      setReasoning("");
      input.current?.focus();
    }
  }

  function newChat() {
    setMessages([]);
    setError("");
    setCopied(-1);
    input.current?.focus();
  }

  async function copyReply(index: number) {
    try {
      await navigator.clipboard.writeText(messages[index].text);
      setCopied(index);
    } catch {
      setError("Could not copy to the clipboard.");
    }
  }

  const activeInside = active ? relativeTo(root, active) : null;
  const activeAdded = !active || attached(attachments, active)
    || mentionedKnowledgePaths(draft).some(item => item.path === activeInside);

  function closeMenu() {
    setMenu(undefined);
    thinkingButton.current?.focus();
  }

  return <aside id={CHAT_ID} ref={panel} data-agent-composer="" aria-label="Temporary chat" style={{ width }}
    className="flex min-w-0 shrink-0 flex-col bg-chrome text-xs">
    <div id="temporary-header" className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 pr-2 pl-3">
      <h2 id="temporary-title" className="min-w-0 flex-1 truncate font-medium">Temporary chat</h2>
      <button id="temporary-new" className={iconButton} aria-label="New chat" title="New chat" disabled={!!pending || !messages.length} onClick={newChat}>
        <SquarePen id="temporary-new-icon" size={14} />
      </button>
      <button id="temporary-close" className={iconButton} aria-label="Clear and close temporary chat" title="Clear and close temporary chat" onClick={close}>
        <X id="temporary-close-icon" size={14} />
      </button>
    </div>
    <div id="temporary-log" role="log" ref={log}
      onScroll={({ currentTarget }) => {
        follow.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 32;
      }}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto p-3 wrap-anywhere">
      {!messages.length && !pending && <div id="temporary-empty" className="m-auto flex max-w-64 flex-col gap-2 text-center">
        <p id="temporary-empty-title" className="text-sm font-medium text-zinc-200">Ask about your files</p>
        {root && <p id="temporary-empty-hint" className="leading-5 text-zinc-400">Type @ to mention a file or folder, or drag one here from the Explorer.</p>}
        <p id="temporary-info" className="leading-5 text-zinc-400">
          Messages and the files you add go to the selected model through Vercel AI Gateway. Closing this panel clears the chat.
        </p>
      </div>}
      {messages.map((message, i) => message.role === "user"
        ? <UserBubble id={`temporary-message-${i}`} key={i} message={message} />
        : <article id={`temporary-message-${i}`} key={i} aria-label="Assistant" className="flex flex-col items-start gap-1">
          <div id={`temporary-bubble-${i}`} className={replyBubble}>
            <AgentMarkdown id={`temporary-text-${i}`} source={message.text} project={null} copyCodeBlocks />
          </div>
          <div id={`temporary-actions-${i}`} className="flex items-center gap-1 text-zinc-400">
            <button id={`temporary-copy-${i}`} className={iconButton} title={copied === i ? "Copied" : "Copy reply"}
              aria-label={copied === i ? "Copied" : "Copy reply"} onClick={() => void copyReply(i)}>
              {copied === i ? <Check id={`temporary-copied-icon-${i}`} size={13} /> : <Copy id={`temporary-copy-icon-${i}`} size={13} />}
            </button>
            {message.stopped && <span id={`temporary-stopped-${i}`}>Stopped</span>}
          </div>
        </article>)}
      {pending && <UserBubble id="temporary-question" message={pending} />}
      {pending && <div id="temporary-answer" className="flex flex-col items-start gap-2">
        {reasoning && <details id="temporary-reasoning" className="max-w-[92%] text-zinc-400">
          <summary id="temporary-reasoning-label" className="cursor-pointer">Thinking</summary>
          <p id="temporary-reasoning-text" className="mt-1 leading-5 whitespace-pre-wrap">{reasoning}</p>
        </details>}
        {reply ? <div id="temporary-reply" className={replyBubble}>
          <AgentMarkdown id="temporary-reply-text" source={reply} project={null} streaming />
        </div> : <div id="temporary-wait" role="status" className={cn(replyBubble, "flex items-center gap-2 text-zinc-400")}>
          <Loader2 id="temporary-wait-icon" size={13} className="animate-spin motion-reduce:animate-none" />
          {pending.question === undefined ? "Reading files…" : "Thinking…"}
        </div>}
      </div>}
    </div>
    {error && <p id="temporary-error" role="alert" className="px-3 pb-2 text-amber-300">{error}</p>}
    {catalogError && <div id="temporary-catalog-error" className="px-3 pb-2 text-amber-300" title={catalogError}>
      Models unavailable. <button id="temporary-retry" className="underline" onClick={() => setAttempt(a => a + 1)}>Retry</button>
    </div>}
    <TemporaryComposer ref={input} root={root} draft={draft} setDraft={setDraft} openPaths={openPaths} dropping={dropping}
      onSubmit={() => void send()} onError={setError}
      onImages={files => setAttachments(items => [...items, ...files.map(file => ({ file }))])}
      above={<>
        <ImageInputNotice id="temporary-image-notice" model={noImages ? model : undefined} history={historyImages} />
        {(!!attachments.length || !activeAdded) && <div id="temporary-attachments" className="flex max-h-28 flex-wrap gap-1 overflow-y-auto px-2 pt-2">
        {attachments.map((item, i) => <button id={`temporary-attachment-${i}`} key={i} disabled={!!pending}
          title={item.path ?? attachmentName(item)} aria-label={"Remove " + attachmentName(item)}
          className="flex max-w-full items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700 focus-visible:outline-sky-500"
          onClick={() => setAttachments(items => items.filter(entry => entry !== item))}>
          <span id={`temporary-attachment-name-${i}`} className="truncate">{attachmentName(item)}</span>
          <X id={`temporary-remove-${i}`} size={12} className="shrink-0" />
        </button>)}
        {!activeAdded && <button id="temporary-current" title={"Add " + active}
          className="max-w-full truncate rounded border border-dashed border-zinc-700 px-2 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500"
          onClick={() => { mention([{ path: active, folder: false }]); input.current?.focus(); }}>
          + {fileName(active)}
        </button>}
      </div>}
      </>}>
      <div id="temporary-controls" className="flex items-center gap-1 px-2 pb-2">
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
        <button id="temporary-send" disabled={!pending && (!draft.trim() || imageBlocked)} title={pending ? "Stop" : "Send (Enter)"}
          aria-label={pending ? "Stop" : "Send"} className={cn(iconButton, "rounded-full bg-sky-500/20 text-sky-300 hover:bg-sky-500/30")}
          onClick={() => pending ? request.current?.abort() : void send()}>
          {pending ? <Square id="temporary-stop-icon" size={12} /> : <ArrowUp id="temporary-send-icon" size={15} />}
        </button>
      </div>
    </TemporaryComposer>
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
