import { useRef, useState } from "react";
import type { ChatFileEdit } from "../../../../types/git";
import { useChatSession } from "./Conversation/ChatModeSession";
import { FileDiff } from "./LocalFileEditor";
import { fileReferenceLabel } from "@/lib/api-chat-project-files";
import { useProjects } from "@/lib/stores/projects";

export function ChatModeEditReview({ apply, error }: { apply: (edit: ChatFileEdit) => Promise<void>; error: (message: string) => void }) {
  const { useAiChat } = useChatSession();
  const edits = useAiChat(state => state.fileEdits);
  const enabled = useAiChat(state => state.editFiles);
  const idle = useAiChat(state => state.phase === "idle");
  const [review, setReview] = useState<ChatFileEdit>();
  const [saving, setSaving] = useState(false);
  const applying = useRef(false);
  const selected = review && edits.includes(review) ? review : undefined;
  if (!enabled || !edits.length) return null;
  const label = (path: string) => fileReferenceLabel(path, useProjects.getState().projects);

  function dismiss(edit: ChatFileEdit) {
    useAiChat.setState(state => ({ fileEdits: state.fileEdits.filter(item => item !== edit) }));
    setReview(undefined);
  }

  async function save(edit: ChatFileEdit) {
    const state = useAiChat.getState();
    if (applying.current || !state.editFiles || state.phase !== "idle" || !state.fileEdits.includes(edit)) return;
    applying.current = true;
    setSaving(true);
    try {
      await apply(edit);
      dismiss(edit);
    } catch (caught) {
      error(String(caught));
    } finally {
      applying.current = false;
      setSaving(false);
    }
  }

  return <section id="chat-edit-proposals" aria-label="Proposed file changes" className="flex min-h-0 shrink-0 flex-col rounded border border-zinc-800 p-2 text-xs">
    {selected ? <>
      <div id="chat-edit-review-header" className="flex items-center gap-2">
        <span id="chat-edit-review-path" className="flex-1 truncate" title={label(selected.path)}>{label(selected.path)}</span>
        <button id="chat-edit-apply" type="button" disabled={!idle || saving} onClick={() => void save(selected)}
          className="rounded bg-sky-700 px-2 py-1 disabled:opacity-50">Apply changes</button>
        <button id="chat-edit-dismiss" type="button" disabled={saving} onClick={() => dismiss(selected)} className="px-2 py-1 text-zinc-400">Dismiss</button>
        <button id="chat-edit-back" type="button" disabled={saving} onClick={() => setReview(undefined)} className="px-2 py-1 text-zinc-400">Back</button>
      </div>
      <div id="chat-edit-diff-host" className="mt-2 flex h-56 max-h-[32vh] min-h-0 flex-col">
        <FileDiff id="chat-edit-diff" before={selected.original} after={selected.text} />
      </div>
    </> : <div id="chat-edit-list" className="max-h-24 overflow-auto">
      {edits.map((edit, index) => <button id={`chat-edit-review-${index}`} key={edit.path} type="button" title={label(edit.path)}
        onClick={() => setReview(edit)} className="block w-full truncate rounded px-2 py-1 text-left text-sky-300 hover:bg-zinc-800">
        Review changes to {label(edit.path)}
      </button>)}
    </div>}
  </section>;
}
