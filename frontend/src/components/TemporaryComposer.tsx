import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { insertMentionTokens, pathMentionToken } from "@/lib/agent-context";
import { mentionFilter, mentionSpans, type ParsedMention } from "@/lib/agent-mentions";
import type { SlashCommand } from "@/lib/agent-slash";
import { cn } from "@/lib/cn";
import { parseKnowledgeMention, type KnowledgePath } from "@/lib/knowledge-mentions";
import { MentionPopover, type MentionItem } from "./Agent/AgentComposerSuggestions";
import { ComposerInput, type ComposerInputHandle } from "./Agent/ComposerInput";
import { useKnowledgeMentionItems } from "./KnowledgeMode/useKnowledgeMentionItems";

export type TemporaryComposerHandle = {
  focus: () => void;
  /** The text on screen, including edits that did not fire an input event. */
  value: () => string;
  /** Adds `@` chips at the caret. Paths are relative to the open folder. */
  mention: (paths: KnowledgePath[]) => void;
};

type Props = {
  root: string;
  draft: string;
  setDraft: (value: string) => void;
  /** Open files, relative to `root`. */
  openPaths: string[];
  dropping: boolean;
  onSubmit: () => void;
  onImages: (files: File[]) => void;
  onError: (message: string) => void;
  /** Attachments shown above the text. */
  above: ReactNode;
  /** Controls shown below the text. */
  children: ReactNode;
};

const NO_COMMANDS: SlashCommand[] = [];

export const TemporaryComposer = forwardRef<TemporaryComposerHandle, Props>(function TemporaryComposer(
  { root, draft, setDraft, openPaths, dropping, onSubmit, onImages, onError, above, children }, ref,
) {
  const textRef = useRef(draft);
  textRef.current = draft;
  const input = useRef<ComposerInputHandle>(null);
  const [mention, setMention] = useState<ParsedMention | null>(null);
  const [selected, setSelected] = useState(0);
  const { items: found, searching } = useKnowledgeMentionItems(root, mention, true, NO_COMMANDS, openPaths, onError);
  // This chat has no skills.
  const items = useMemo(() => found.filter(item => item.kind !== "filter" || item.filter.id !== "skill"), [found]);
  // After a space the menu shows only when something matches, so ordinary sentences do not flash it.
  const menuOpen = Boolean(root && mention && (items.length || (!mention.query.includes(" ") && (searching || mention.filter))));
  useEffect(() => { setSelected(0); }, [items]);

  function changeText(value: string, caret?: number) {
    textRef.current = value;
    if (caret != null) input.current?.placeCaret(caret);
    setDraft(value);
  }

  function updateMenu(value: string, caret: number) {
    const next = parseKnowledgeMention(value.slice(0, caret));
    // A finished chip, or one expanded back to text, is not a new search.
    const token = next && mentionSpans(value).find(span => span.start === next.start);
    setMention(token && input.current?.ownsMention(token.start, token.end) ? null : next);
    setSelected(0);
  }

  function replaceMention(start: number, piece: string) {
    const value = textRef.current;
    const caret = input.current?.caret() ?? value.length;
    changeText(value.slice(0, start) + piece + value.slice(caret), start + piece.length);
  }

  function pick(item: MentionItem, openFolder = false) {
    if (!mention) return;
    const { start } = mention;
    if (item.kind === "filter") {
      replaceMention(start, `@${item.filter.aliases[0]}:`);
      setMention({ start, query: "", filter: item.filter.id });
    } else if (item.kind === "path") {
      const { path, folder } = item.hit;
      if (folder && openFolder && !/\s/.test(path)) {
        replaceMention(start, `@${path}/`);
        setMention({ start, query: `${path}/`, filter: null });
        return;
      }
      replaceMention(start, `@${pathMentionToken(path, folder)} `);
      setMention(null);
    }
  }

  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    value: () => input.current?.readValue() ?? textRef.current,
    mention(paths) {
      if (!input.current || !paths.length) return;
      const edit = insertMentionTokens(textRef.current, input.current.editingCaret(), paths.map(item => pathMentionToken(item.path, item.folder)));
      input.current.focus();
      changeText(edit.text, edit.caret);
      setMention(null);
    },
  }));

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const count = menuOpen ? items.length : 0;
    if (event.key === "Escape" && menuOpen) {
      event.preventDefault();
      event.stopPropagation();
      setMention(null);
    } else if (count && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSelected(current => (current + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
    } else if (count && !event.shiftKey && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      pick(items[selected % count]);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) input.current?.insertText("\n");
      else {
        setMention(null);
        onSubmit();
      }
    }
  }

  return <div id="temporary-compose" className={cn(
    "relative z-20 mx-3 mb-3 flex shrink-0 flex-col rounded-xl border border-zinc-700 bg-zinc-900 focus-within:border-zinc-500",
    dropping && "border-sky-500 bg-sky-500/10 focus-within:border-sky-500",
  )}>
    {above}
    <ComposerInput id="temporary-input" ref={input} value={draft} disabled={false}
      placeholder={root ? "Ask anything. Type @ to add files and folders." : "Ask anything"}
      onValue={(value, caret) => { changeText(value); updateMenu(value, caret); }}
      onCaret={caret => updateMenu(textRef.current, caret)}
      onKeyDown={onKeyDown}
      onPaste={event => {
        const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
        if (!images.length) return false;
        event.preventDefault();
        onImages(images);
        return true;
      }}
      onBlur={() => {
        // WebView2 accessibility edits can change the field without an input event.
        const value = input.current?.readValue();
        if (value != null && value !== textRef.current) changeText(value);
      }} />
    {mention && menuOpen && <MentionPopover id="temporary-mentions" indexing={searching && !items.length ? "Searching files…" : null}
      filter={mention.filter ? mentionFilter(mention.filter) : null} items={items}
      selected={items.length ? selected % items.length : 0} onPick={pick} onHover={setSelected} />}
    {children}
  </div>;
});
