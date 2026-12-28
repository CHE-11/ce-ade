import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ArrowUp, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { insertMentionTokens, pathMentionToken } from "@/lib/agent-context";
import { clipboardMediaFiles, mediaFromFile, mediaInfo, releasePreview } from "@/lib/agent-media";
import { mentionFilter, mentionSpans, type ParsedMention } from "@/lib/agent-mentions";
import { filterSlashCommands, type SlashCommand } from "@/lib/agent-slash";
import { cn } from "@/lib/cn";
import type { KnowledgeSkill } from "@/lib/knowledge-agent";
import { ImageInputNotice } from "../ModelInputs";
import { mentionedKnowledgePaths, knowledgePathToken, knowledgeSkillCommands, parseKnowledgeMention, type KnowledgePath } from "@/lib/knowledge-mentions";
import { vaultMentionSearch } from "@/lib/knowledge-path-search";
import { useKnowledgeTabOverComposer } from "@/lib/knowledge-tab-drag";
import { usePathDragComposer } from "@/lib/path-drag";
import { foldersPresent } from "@/lib/workbench-client";
import { MentionPopover, SlashPopover, type MentionItem } from "../Agent/AgentComposerSuggestions";
import { ComposerInput, type ComposerInputHandle } from "../Agent/ComposerInput";
import { useKnowledgeMentionItems } from "./useKnowledgeMentionItems";

const CHAT_ID = "knowledge-chat";

type Props = {
  children: React.ReactNode;
  root: string;
  visible: boolean;
  running: boolean;
  skills: KnowledgeSkill[];
  /** Vault-relative paths of the open tabs. */
  openPaths: string[];
  noImages?: string;
  onSend: (text: string) => void;
  onStop: () => void;
  onError: (message: string) => void;
};

export function KnowledgeComposer({ children, noImages, root, visible, running, skills, openPaths, onSend, onStop, onError }: Props) {
  const [text, setText] = useState("");
  const textRef = useRef(text);
  const inputRef = useRef<ComposerInputHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [mention, setMention] = useState<ParsedMention | null>(null);
  const [slash, setSlash] = useState<{ start: number; query: string } | null>(null);
  const [selected, setSelected] = useState(0);
  const [diskOver, setDiskOver] = useState(false);
  const pathOver = usePathDragComposer() === CHAT_ID;
  const tabOver = useKnowledgeTabOverComposer(CHAT_ID);
  const commands = useMemo(() => knowledgeSkillCommands(skills), [skills]);
  const slashHits = useMemo(() => slash ? filterSlashCommands(commands, slash.query) : [], [commands, slash]);
  const { items, searching } = useKnowledgeMentionItems(root, mention, visible, commands, openPaths, onError, vaultMentionSearch);
  // After a space the menu shows only when something matches, so ordinary sentences do not flash it.
  const mentionOpen = Boolean(mention && (items.length > 0 || (!mention.query.includes(" ") && (searching || mention.filter))));
  const slashOpen = !mention && slashHits.length > 0;
  useEffect(() => { setSelected(0); }, [items]);

  function closeMenus() {
    setMention(null);
    setSlash(null);
  }

  function updateMenus(value: string, caret: number) {
    const before = value.slice(0, caret);
    let next = parseKnowledgeMention(before);
    // A finished chip, or one the user expanded back to text, is not a new search.
    const start = next?.start;
    const token = mentionSpans(value).find(span => span.start === start);
    if (token && inputRef.current?.ownsMention(token.start, token.end)) next = null;
    const match = next ? null : /(^|\s)\/([^\s/]*)$/.exec(before);
    setMention(next);
    setSlash(match ? { start: caret - match[2].length - 1, query: match[2] } : null);
    setSelected(0);
  }

  function changeText(value: string, caret?: number) {
    textRef.current = value;
    if (caret != null) inputRef.current?.placeCaret(caret);
    setText(value);
  }

  function replaceFrom(start: number, piece: string) {
    const value = textRef.current;
    const caret = inputRef.current?.caret() ?? value.length;
    changeText(value.slice(0, start) + piece + value.slice(caret), start + piece.length);
  }

  function pickMention(item: MentionItem) {
    if (!mention) return;
    if (item.kind === "filter") {
      replaceFrom(mention.start, `@${item.filter.aliases[0]}:`);
      setMention({ start: mention.start, query: "", filter: item.filter.id });
      setSelected(0);
      return;
    }
    const token = item.kind === "path" ? `@${pathMentionToken(item.hit.path, item.hit.folder)}`
      : item.kind === "skill" ? `@skill:${item.command.id}` : item.tokens.join(" ");
    replaceFrom(mention.start, token + " ");
    closeMenus();
  }

  function pickSlash(command: SlashCommand) {
    if (!slash) return;
    replaceFrom(slash.start, `/${command.id} `);
    closeMenus();
  }

  function insertPaths(paths: KnowledgePath[]) {
    const input = inputRef.current;
    if (!input || !paths.length) return;
    const edit = insertMentionTokens(textRef.current, input.editingCaret(), paths.map(item => knowledgePathToken(root, item)));
    input.focus();
    changeText(edit.text, edit.caret);
    closeMenus();
  }

  async function insertDiskPaths(paths: string[]) {
    const folders = await foldersPresent(paths).catch(() => []);
    insertPaths(paths.map((path, index) => ({ path, folder: folders[index] ?? false })));
  }

  async function pasteMedia(files: File[]) {
    for (const file of files) {
      const result = await mediaFromFile(root, file);
      if ("error" in result) {
        onError(result.error);
        continue;
      }
      releasePreview(result.media.previewUrl);
      insertPaths([{ path: result.media.path, folder: false }]);
    }
  }

  const insertRef = useRef(insertPaths);
  insertRef.current = insertPaths;
  const insertDiskRef = useRef(insertDiskPaths);
  insertDiskRef.current = insertDiskPaths;

  // Explorer rows and vault tabs use pointer drags and report the drop with this event.
  useEffect(() => {
    const node = formRef.current?.closest("[data-agent-composer]");
    if (!node) return;
    const attach = (event: Event) => {
      const detail = (event as CustomEvent<KnowledgePath | KnowledgePath[]>).detail;
      insertRef.current((Array.isArray(detail) ? detail : [detail]).filter(item => item?.path));
    };
    node.addEventListener("ce-ade-attach-path", attach);
    return () => node.removeEventListener("ce-ade-attach-path", attach);
  }, []);

  // Files dragged in from the desktop.
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    const stop = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      if (payload.type === "leave") {
        setDiskOver(false);
        return;
      }
      const scale = window.devicePixelRatio || 1;
      const target = document.elementFromPoint(payload.position.x / scale, payload.position.y / scale);
      const over = Boolean(target && formRef.current?.closest("[data-agent-composer]")?.contains(target));
      setDiskOver(over && payload.type !== "drop");
      if (over && payload.type === "drop") void insertDiskRef.current(payload.paths);
    });
    return () => {
      disposed = true;
      setDiskOver(false);
      void stop.then(unlisten => unlisten()).catch(() => undefined);
    };
  }, [visible]);

  const imageBlocked = (value: string) => !!noImages && mentionedKnowledgePaths(value)
    .some(item => !item.folder && mediaInfo(item.path)?.kind === "image");

  function submit() {
    const value = (inputRef.current?.readValue() ?? textRef.current).trim();
    if (!value || running || imageBlocked(value)) return;
    changeText("");
    closeMenus();
    onSend(value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const count = mentionOpen ? items.length : slashOpen ? slashHits.length : 0;
    if (event.key === "Escape" && (mentionOpen || slashOpen)) {
      event.preventDefault();
      event.stopPropagation();
      closeMenus();
      return;
    }
    if (count && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSelected(current => (current + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
      return;
    }
    if (count && !event.shiftKey && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      if (mentionOpen) pickMention(items[selected % count]);
      else pickSlash(slashHits[selected % count]);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.shiftKey) inputRef.current?.insertText("\n");
    else submit();
  }

  return (
    <form
      id="knowledge-chat-composer"
      ref={formRef}
      className="relative z-20 shrink-0 border-t border-zinc-800 p-2"
      onSubmit={event => { event.preventDefault(); submit(); }}
    >
      <div id="knowledge-chat-composer-box" className={cn("relative flex flex-col rounded-lg border border-zinc-800 bg-zinc-950 focus-within:border-zinc-600", (pathOver || tabOver || diskOver) && "border-sky-500 bg-sky-500/5")}>
        <ImageInputNotice id="knowledge-chat-image-notice" model={noImages} />
        <div id="knowledge-chat-input-slot" className="min-w-0">
          <ComposerInput
            id="knowledge-chat-input"
            ref={inputRef}
            value={text}
            disabled={false}
            placeholder="Type @ to mention a vault file, folder or skill. Drop files and folders anywhere in chat."
            onValue={(value, caret) => { changeText(value); updateMenus(value, caret); }}
            onCaret={caret => updateMenus(textRef.current, caret)}
            onKeyDown={onKeyDown}
            onPaste={event => {
              const files = clipboardMediaFiles(event.clipboardData)
                .filter(file => mediaInfo(file.name) || /^(image|video)\//.test(file.type));
              if (!files.length) return false;
              event.preventDefault();
              void pasteMedia(files);
              return true;
            }}
            onBlur={() => {
              // WebView2 accessibility edits can change the field without an input event.
              const value = inputRef.current?.readValue();
              if (value != null && value !== textRef.current) changeText(value);
            }}
          />
        </div>
        {mention && mentionOpen && (
          <MentionPopover
            id="knowledge-chat-mentions"
            indexing={searching && !items.length ? "Searching vault…" : null}
            filter={mention.filter ? mentionFilter(mention.filter) : null}
            items={items}
            selected={items.length ? selected % items.length : 0}
            onPick={pickMention}
            onHover={setSelected}
          />
        )}
        {slashOpen && <SlashPopover id="knowledge-chat-slash" commands={slashHits} selected={selected % slashHits.length} onPick={pickSlash} onHover={setSelected} />}
        <div id="knowledge-chat-toolbar" className="flex items-end gap-1 p-1">
          {children}
          {running ? (
            <button id="knowledge-chat-stop" type="button" aria-label="Stop" title="Stop" className="inline-flex size-7 shrink-0 items-center justify-center rounded bg-zinc-800 text-zinc-100" onClick={onStop}>
              <Square id="knowledge-chat-stop-icon" size={12} />
            </button>
          ) : (
            <button id="knowledge-chat-send" type="submit" aria-label="Send" title="Send" disabled={!text.trim() || imageBlocked(text)} className="inline-flex size-7 shrink-0 items-center justify-center rounded bg-zinc-100 text-zinc-900 disabled:opacity-40">
              <ArrowUp id="knowledge-chat-send-icon" size={14} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
