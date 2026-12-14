import { useEffect, useRef, useState } from "react";
import { resetShortcuts, sameShortcuts } from "@/lib/shortcuts";
import { useSettings } from "@/lib/stores/settings";
import { messageOf } from "@/lib/tree";
import { ShortcutsSettings } from "../../Settings/ShortcutsSettings";

const AUTOSAVE_DELAY_MS = 400;

type Props = {
  /** False while another view covers this panel. Recording stops until it is showing again. */
  active: boolean;
};

export function ShortcutsPanel({ active }: Props) {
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

  useEffect(() => {
    return () => {
      const source = draftRef.current;
      if (sameShortcuts(source, baselineRef.current)) return;
      void useSettings.getState().saveKeybindings(source).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (sameShortcuts(draft, baseline)) return;
    const source = draft;
    const timer = window.setTimeout(() => {
      void useSettings
        .getState()
        .saveKeybindings(source)
        .then(() => {
          const saved = { ...useSettings.getState().keybindings };
          baselineRef.current = saved;
          setBaseline(saved);
          if (sameShortcuts(draftRef.current, source)) {
            draftRef.current = saved;
            setDraft(saved);
          }
          setError(null);
        })
        .catch((caught) => setError(messageOf(caught)));
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [draft, baseline]);

  return (
    <div id="shortcuts-panel" data-text-find="" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
      <div id="shortcuts-header" className="flex h-8 shrink-0 items-center px-3">
        <span id="shortcuts-panel-title" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
          Keyboard Shortcuts
        </span>
      </div>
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
        onSubmit={() => undefined}
      />
    </div>
  );
}
