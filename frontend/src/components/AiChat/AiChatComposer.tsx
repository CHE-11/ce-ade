import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { MentionHit } from "../../../../types/workbench";
import { continueListOnEnter } from "@/lib/composer-lists";
import { useAiChat } from "@/lib/stores/ai-chat";
import { useEditor } from "@/lib/stores/editor";
import { useSettings } from "@/lib/stores/settings";
import { mentionSearch } from "@/lib/workbench-client";
import { focusedCodeEditor } from "../Editor/CodeEditor";

type Props = {
  sid: (id: string) => string;
  project: string | null;
  disabled: boolean;
};

function mentionAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  return { start: before.length - match[2].length - 1, query: match[2] };
}

export function AiChatComposer({ sid, project, disabled }: Props) {
  const draft = useAiChat((state) => state.draft);
  const attachments = useAiChat((state) => state.attachments);
  const running = useAiChat((state) => Boolean(state.turnId));
  const setDraft = useAiChat((state) => state.setDraft);
  const addAttachment = useAiChat((state) => state.addAttachment);
  const removeAttachment = useAiChat((state) => state.removeAttachment);
  const send = useAiChat((state) => state.send);
  const stop = useAiChat((state) => state.stop);
  const chat = useSettings((state) => state.chat);
  const area = useRef<HTMLTextAreaElement>(null);
  const [hits, setHits] = useState<MentionHit[]>([]);
  const [active, setActive] = useState(0);
  const mention = useMemo(() => mentionAt(draft, area.current?.selectionStart ?? draft.length), [draft]);

  useEffect(() => {
    if (!project || !mention) {
      setHits([]);
      return;
    }
    const recent = useEditor.getState().recent;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void mentionSearch(project, mention.query, "all", 12, recent).then((next) => {
        if (!cancelled) {
          setHits(next);
          setActive(0);
        }
      }).catch(() => {
        if (!cancelled) setHits([]);
      });
    }, mention.query ? 40 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [project, mention?.query, mention?.start]);

  const choose = (hit: MentionHit) => {
    if (!mention) return;
    const next = `${draft.slice(0, mention.start)}${draft.slice((area.current?.selectionStart ?? draft.length))}`;
    setDraft(next.trimEnd());
    addAttachment({ path: hit.path, folder: hit.folder, selection: null });
    setHits([]);
    area.current?.focus();
  };

  const attachSelection = () => {
    const editor = focusedCodeEditor();
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    if (!model || !selection || selection.isEmpty()) return;
    const text = model.getValueInRange(selection);
    const editorState = useEditor.getState();
    const group = editorState.groups.find((item) => item.id === editorState.activeGroup);
    const tab = group?.active ? editorState.tabs[group.active] : undefined;
    addAttachment({ path: tab?.kind === "file" ? tab.path : "selection", folder: false, selection: text });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
      event.preventDefault();
      attachSelection();
      return;
    }
    if (hits.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      if (event.key === "ArrowDown") setActive((value) => (value + 1) % hits.length);
      else if (event.key === "ArrowUp") setActive((value) => (value - 1 + hits.length) % hits.length);
      else choose(hits[active] ?? hits[0]);
      return;
    }
    if (event.key === "Enter" && chat.autoLists && !event.shiftKey && chat.sendKey === "ctrl-enter") {
      const edit = continueListOnEnter(draft, event.currentTarget.selectionStart);
      if (edit) {
        event.preventDefault();
        setDraft(edit.text);
        requestAnimationFrame(() => area.current?.setSelectionRange(edit.caret, edit.caret));
        return;
      }
    }
    const submit = chat.sendKey === "ctrl-enter" ? event.key === "Enter" && (event.ctrlKey || event.metaKey) : event.key === "Enter" && !event.shiftKey;
    if (submit) {
      event.preventDefault();
      if (chat.autoLists && chat.sendKey === "enter") {
        const edit = continueListOnEnter(draft, event.currentTarget.selectionStart);
        if (edit) {
          setDraft(edit.text);
          requestAnimationFrame(() => area.current?.setSelectionRange(edit.caret, edit.caret));
          return;
        }
      }
      void send();
    }
  };

  return (
    <div id={sid("ai-chat-composer")} className="border-t border-zinc-800 px-2 py-2">
      {attachments.length > 0 ? (
        <div id={sid("ai-chat-attachments")} className="mb-1.5 flex flex-wrap gap-1">
          {attachments.map((item, index) => (
            <button
              id={sid(`ai-chat-attachment-${index}`)}
              key={`${item.path}:${item.selection ?? ""}:${index}`}
              type="button"
              onClick={() => removeAttachment(item.path, item.selection)}
              className="rounded-full border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-500"
              title="Remove"
            >
              {item.selection ? `Selection · ${item.path}` : item.path}
            </button>
          ))}
        </div>
      ) : null}
      {hits.length > 0 ? (
        <div id={sid("ai-chat-mentions")} className="mb-1 max-h-36 overflow-y-auto rounded border border-zinc-800 bg-zinc-950">
          {hits.map((hit, index) => (
            <button
              id={sid(`ai-chat-mention-${index}`)}
              key={hit.path}
              type="button"
              onMouseDown={(event) => {
                event.preventDefault();
                choose(hit);
              }}
              className={`block w-full truncate px-2 py-1 text-left text-[11px] ${index === active ? "bg-zinc-800 text-zinc-100" : "text-zinc-300"}`}
            >
              {hit.folder ? `${hit.path}/` : hit.path}
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        id={sid("ai-chat-input")}
        ref={area}
        value={draft}
        disabled={disabled}
        spellCheck={chat.spellCheck}
        placeholder={project ? "Ask AI Chat… (@ file, Ctrl+L selection)" : "Ask AI Chat…"}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        rows={3}
        className="w-full resize-none rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-zinc-100 outline-none"
        style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
      />
      <div id={sid("ai-chat-composer-actions")} className="mt-1.5 flex items-center justify-between">
        <p id={sid("ai-chat-composer-hint")} className="text-[11px] text-zinc-500">
          {chat.sendKey === "ctrl-enter" ? "Ctrl+Enter to send" : "Enter to send"}
        </p>
        {running ? (
          <button id={sid("ai-chat-stop")} type="button" onClick={() => void stop()} className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800">
            Stop
          </button>
        ) : (
          <button id={sid("ai-chat-send")} type="button" disabled={disabled} onClick={() => void send()} className="rounded-md bg-sky-700 px-2 py-1 text-xs text-white hover:bg-sky-600 disabled:opacity-50">
            Send
          </button>
        )}
      </div>
    </div>
  );
}
