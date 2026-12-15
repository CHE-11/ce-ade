import type { AgentContext } from "./agent-context";
import type { AgentMedia } from "./agent-media";
import type { MentionSpan } from "./agent-mentions";

export type ComposerSnapshot = {
  text: string;
  caret: number;
  chips: MentionSpan[];
  context: AgentContext[];
  media: AgentMedia[];
};

export class ComposerHistory {
  private past: ComposerSnapshot[] = [];
  private future: ComposerSnapshot[] = [];
  current?: ComposerSnapshot;
  private group = "";
  private time = 0;

  moveCaret(caret: number) {
    if (this.current) this.current.caret = caret;
    this.group = "";
  }

  // Path checks can finish after the user has already typed beyond the chip.
  attachToChip(token: string, add: (snapshot: ComposerSnapshot) => void) {
    for (const entry of [this.current, ...this.past.slice().reverse()]) {
      if (!entry?.chips.some((chip) => chip.token === token)) break;
      add(entry);
    }
  }

  record(next: ComposerSnapshot, inputType = "", now = Date.now()) {
    const prev = this.current;
    this.current = next;
    if (!prev) return;
    const sameAttachments = prev.context === next.context && prev.media === next.media;
    if (prev.text === next.text && sameAttachments) return;
    const delta = next.text.length - prev.text.length;
    const contiguous = inputType === "insertText" ? delta === 1 && next.caret === prev.caret + 1
      : inputType === "deleteContentBackward" ? delta === -1 && next.caret === prev.caret - 1
      : inputType === "deleteContentForward" && delta === -1 && next.caret === prev.caret;
    const group = contiguous && sameAttachments && prev.chips.length === next.chips.length ? inputType : "";
    if (!group || group !== this.group || now - this.time > 750) {
      this.past.push(prev);
      if (this.past.length > 100) this.past.shift();
    }
    this.group = group;
    this.time = now;
    this.future = [];
  }

  step(redo: boolean) {
    const next = (redo ? this.future : this.past).pop();
    if (!next || !this.current) return;
    (redo ? this.past : this.future).push(this.current);
    this.group = "";
    this.current = next;
    return next;
  }
}
