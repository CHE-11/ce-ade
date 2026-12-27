import { useSyncExternalStore } from "react";
import { knowledgeEditor, knowledgeSelectionVersion, watchKnowledgeSelection, type NoteRange } from "@/lib/knowledge-editors";

/** The selected text of one note, kept up to date. Null when nothing is selected. */
export function useKnowledgeSelection(paneId: string, path: string, draft: string): (NoteRange & { text: string }) | null {
  useSyncExternalStore(watchKnowledgeSelection, knowledgeSelectionVersion);
  const range = path ? knowledgeEditor(paneId, path)?.selection() : null;
  const text = range ? draft.slice(range.start, range.end) : "";
  return range && text.trim() ? { ...range, text } : null;
}
