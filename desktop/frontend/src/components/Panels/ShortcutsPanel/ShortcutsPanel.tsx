import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { resetShortcuts, sameShortcuts } from "@/lib/shortcuts";
import { useSettings } from "@/lib/stores/settings";
import { messageOf } from "@/lib/tree";
import { ShortcutsSettings } from "../../Settings/ShortcutsSettings";

const AUTOSAVE_DELAY_MS = 400;

type Props = {
  /** False while another view covers this panel. Recording stops until it is showing again. */
  active: boolean;
  onSaved: () => void;
  ref: Ref<() => Promise<boolean>>;
};

export function ShortcutsPanel({ active, onSaved, ref }: Props) {
  const stored = useSettings((state) => state.keybindings);
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...useSettings.getState().keybindings }));
  const [baseline, setBaseline] = useState<Record<string, string>>(() => ({ ...useSettings.getState().keybindings }));
  const [error, setError] = useState<string | null>(null);
  const draftRef = useRef(draft);
  const baselineRef = useRef(baseline);
  const storedRef = useRef(stored);
  draftRef.current = draft;
  baselineRef.current = baseline;

  useEffect(() => {
    if (storedRef.current === stored) return;
    const previous = storedRef.current;
    storedRef.current = stored;
    setDraft((current) => {
      if (!sameShortcuts(current, previous)) return current;
      const next = { ...stored };
      draftRef.current = next;
      return next;
    });
    setBaseline((current) => {
      if (!sameShortcuts(current, previous)) return current;
      const next = { ...stored };
      baselineRef.current = next;
      return next;
    });
  }, [stored]);

  const pending = useRef(Promise.resolve());
  const flush = useCallback(async () => {
    // A close request may arrive while an earlier shortcut is still being saved.
    const job = pending.current.then(async () => {
      const source = draftRef.current;
      if (sameShortcuts(source, baselineRef.current)) return;
      try {
        await useSettings.getState().saveKeybindings(source);
        const saved = { ...useSettings.getState().keybindings };
        baselineRef.current = saved;
        setBaseline(saved);
        if (sameShortcuts(draftRef.current, source)) {
          draftRef.current = saved;
          setDraft(saved);
        }
        setError(null);
        onSaved();
      } catch (caught) {
        setError(messageOf(caught));
      }
    });
    pending.current = job;
    await job;
    return sameShortcuts(draftRef.current, baselineRef.current);
  }, [onSaved]);

  useImperativeHandle(ref, () => flush, [flush]);
  useEffect(() => {
    if (sameShortcuts(draft, baseline)) return;
    const timer = window.setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draft, baseline, flush]);

  return (
    <div id="shortcuts-panel" data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <ShortcutsSettings
        active={active}
        busy={false}
        value={draft}
        error={error}
        onChange={(next) => {
          setDraft(next);
          setError(null);
        }}
        onReset={() => {
          setDraft(resetShortcuts(draft));
          setError(null);
        }}
        onSubmit={() => void flush()}
      />
    </div>
  );
}
