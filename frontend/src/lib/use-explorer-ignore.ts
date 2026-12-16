import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { ExplorerIgnoreEntry, ExplorerIgnoreMark } from "../../../types/git";
import type { ExplorerRow } from "./explorer-view";
import { explorerIgnoreMarks } from "./git-client";
import { sameProject } from "./paths";
import { useSettings } from "./stores/settings";

type Location = { rootProject: string; rootId: string | null; relativePath: string };
type Result = { projectKey: string; marks: Map<string, ExplorerIgnoreMark> };

export function useExplorerIgnore(
  projectKey: string,
  rows: ExplorerRow[],
  resolve: (path: string) => Location,
  visible: boolean,
) {
  const [result, setResult] = useState<Result>();
  const alwaysIgnore = useSettings(state => state.editor.completionAlwaysIgnore);
  const onRulesChanged = useRef<(root: string) => void>(() => {});
  useEffect(() => {
    const stop = listen<string>("explorer-ignore-changed", ({ payload }) => onRulesChanged.current(payload));
    return () => { void stop.then(unlisten => unlisten()); };
  }, []);
  useEffect(() => {
    if (!visible || !rows.length) return;
    const batches = new Map<string, { root: string; entries: ExplorerIgnoreEntry[] }>();
    for (const { entry } of rows) {
      const { rootProject, rootId, relativePath } = resolve(entry.relativePath);
      if (!rootProject || !relativePath) continue;
      const prefix = rootId ? `${rootId}/` : "";
      const batch = batches.get(prefix) ?? { root: rootProject, entries: [] };
      batch.entries.push({ path: relativePath, folder: entry.kind === "folder" });
      batches.set(prefix, batch);
    }
    let generation = 0;
    const refresh = async () => {
      const current = ++generation;
      const marks = new Map<string, ExplorerIgnoreMark>();
      await Promise.all([...batches].map(async ([prefix, { root, entries }]) => {
        const matches = await explorerIgnoreMarks(root, entries, alwaysIgnore).catch(() => []);
        for (const match of matches) marks.set(prefix + match.path, match);
      }));
      if (current === generation) setResult({ projectKey, marks });
    };
    const timer = window.setTimeout(refresh, 40);
    onRulesChanged.current = project => {
      if ([...batches.values()].some(batch => sameProject(batch.root, project))) void refresh();
    };
    return () => {
      generation++;
      window.clearTimeout(timer);
      onRulesChanged.current = () => {};
    };
  }, [projectKey, rows, resolve, visible, alwaysIgnore]);
  return result?.projectKey === projectKey ? result.marks : undefined;
}
