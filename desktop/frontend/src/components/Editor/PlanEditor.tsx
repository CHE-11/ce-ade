import { useEffect, useRef } from "react";
import type { editor } from "monaco-editor";
import { watchEditorSize } from "../../lib/monaco/layout";
import { BASE_EDITOR_OPTIONS, editorOptions } from "../../lib/monaco/options";
import { monaco, setupMonaco } from "../../lib/monaco/setup";
import { MONACO_THEME } from "../../lib/monaco/theme";
import { projectKey } from "../../lib/paths";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { tabTitle, useEditor, type PlanEditorTab } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";
import { useZoomLevel } from "../../lib/zoom";

export function PlanEditor({ tab, focused }: { tab: PlanEditorTab; focused: boolean }) {
  const key = sessionKey(tab.agent, tab.session);
  const markdown = useAgents((state) => state.states[key]?.plan?.markdown);
  const linkedPath = useAgents(state => state.states[key]?.plan?.linkedPath);
  const hasPlan = markdown !== undefined;
  const plansHydrated = useAgents((state) =>
    Boolean(state.project && state.plansHydratedFor === projectKey(state.project)),
  );
  const busy = useAgents((state) => Boolean(state.states[key]?.running || state.states[key]?.queue.length));
  const settings = useSettings((state) => state.editor);
  const zoom = useZoomLevel();
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<editor.IStandaloneCodeEditor | null>(null);

  useEffect(() => {
    void useAgents.getState().prepareSession(tab.agent, tab.session);
  }, [tab.agent, tab.session]);

  useEffect(() => {
    if (!hasPlan) return;
    const initial = useAgents.getState().states[key]?.plan;
    if (!host.current || !initial) return;
    setupMonaco();
    const model = monaco.editor.createModel(initial.markdown, "markdown");
    const view = monaco.editor.create(host.current, {
      ...BASE_EDITOR_OPTIONS,
      ...editorOptions(useSettings.getState().editor),
      theme: MONACO_THEME,
      ariaLabel: tabTitle(tab),
      model,
    });
    instance.current = view;
    const stopLayout = watchEditorSize(view, host.current);
    const changes = model.onDidChangeContent(() => {
      const store = useAgents.getState();
      const current = store.states[key];
      const value = model.getValue(monaco.editor.EndOfLinePreference.LF);
      if (current?.plan && !current.running && !current.queue.length && current.plan.markdown !== value) {
        store.editPlan(key, value);
      }
    });
    return () => {
      changes.dispose();
      stopLayout();
      view.dispose();
      model.dispose();
      instance.current = null;
    };
  }, [key, tab.id, hasPlan]);

  useEffect(() => {
    if (markdown === undefined) {
      if (plansHydrated) useEditor.getState().closeTabs([tab.id]);
      return;
    }
    const model = instance.current?.getModel();
    if (model && model.getValue(monaco.editor.EndOfLinePreference.LF) !== markdown) model.setValue(markdown);
  }, [markdown, plansHydrated, tab.id]);

  useEffect(() => {
    instance.current?.updateOptions({ ...editorOptions(settings, zoom), readOnly: busy });
  }, [settings, zoom, busy]);

  useEffect(() => {
    if (focused) instance.current?.focus();
  }, [focused]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-1.5 text-xs text-zinc-400">
        <span id={domId("plan-editor-status", tab.id)} className="truncate" title={linkedPath}>{busy ? "Read-only while the agent is working" : `Autosaves to ${linkedPath ?? ".ce-ade/plans/"}`}</span>
        <button type="button" className="text-sky-400 hover:underline" onClick={() => useEditor.getState().openAgent(tab.agent, tab.session)}>
          Back to chat
        </button>
      </div>
      {hasPlan ? (
        <div id={domId("plan-editor", tab.id)} ref={host} className="min-h-0 flex-1 overflow-hidden" />
      ) : (
        <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">Loading plan…</div>
      )}
    </div>
  );
}
