import { useCallback, useEffect, useRef, useState } from "react";
import {
  Excalidraw,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type {
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import type { editor } from "monaco-editor";
import { Button } from "../Button";

type SceneRead = { data: ExcalidrawInitialDataState | null; error: string | null };

function isScene(value: unknown): value is ExcalidrawInitialDataState {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "type" in value &&
    value.type === "excalidraw" &&
    "elements" in value &&
    Array.isArray(value.elements);
}

function readScene(text: string): SceneRead {
  if (!text.trim()) return { data: null, error: null };
  try {
    const value: unknown = JSON.parse(text);
    if (!isScene(value)) {
      return { data: null, error: "This file is not a valid Excalidraw scene." };
    }
    return { data: value, error: null };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "The diagram file contains invalid JSON.",
    };
  }
}

export function ExcalidrawEditor({
  model,
  focused,
  onOpenAsText,
}: {
  model: editor.ITextModel;
  focused: boolean;
  onOpenAsText: () => void;
}) {
  const [scene, setScene] = useState(() => readScene(model.getValue()));
  const [sceneRevision, setSceneRevision] = useState(0);
  const [theme, setTheme] = useState<"light" | "dark">(
    () => document.documentElement.dataset.mode === "light" ? "light" : "dark",
  );
  const initialized = useRef(false);
  const applyingScene = useRef(false);
  const pendingText = useRef<string | null>(null);
  const saveTimer = useRef<number | null>(null);

  const commitPendingText = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const text = pendingText.current;
    pendingText.current = null;
    if (text === null || model.getValue() === text) return;
    applyingScene.current = true;
    try {
      model.setValue(text);
    } finally {
      applyingScene.current = false;
    }
  }, [model]);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(document.documentElement.dataset.mode === "light" ? "light" : "dark");
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const listener = model.onDidChangeContent(() => {
      if (applyingScene.current) return;
      pendingText.current = null;
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      const next = readScene(model.getValue());
      setScene(next);
      if (!next.error) {
        initialized.current = false;
        setSceneRevision(revision => revision + 1);
      }
    });
    return () => listener.dispose();
  }, [model]);

  useEffect(() => {
    initialized.current = true;
    return () => { initialized.current = false; };
  }, [sceneRevision]);

  useEffect(() => () => commitPendingText(), [commitPendingText]);

  const onChange = useCallback((
    elements: Parameters<typeof serializeAsJSON>[0],
    appState: Parameters<typeof serializeAsJSON>[1],
    files: Parameters<typeof serializeAsJSON>[2],
  ) => {
    if (!initialized.current) return;
    const text = serializeAsJSON(elements, appState, files, "local");
    pendingText.current = text === model.getValue() ? null : text;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = pendingText.current === null
      ? null
      : window.setTimeout(commitPendingText, 250);
  }, [commitPendingText, model]);

  if (scene.error) {
    return (
      <div id="excalidraw-invalid-scene" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm font-medium text-zinc-200">Unable to open this Excalidraw file</p>
        <p className="max-w-lg break-all text-xs text-zinc-500">{scene.error}</p>
        <Button id="excalidraw-open-source" size="sm" onClick={onOpenAsText}>Open as text</Button>
      </div>
    );
  }

  return (
    <div id="excalidraw-editor" className="min-h-0 min-w-0 flex-1" onBlurCapture={commitPendingText}>
      <Excalidraw
        key={sceneRevision}
        initialData={scene.data}
        onChange={onChange}
        theme={theme}
        autoFocus={focused}
      />
    </div>
  );
}
