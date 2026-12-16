import { listen } from "@tauri-apps/api/event";
import type { editor } from "monaco-editor";
import { useEffect } from "react";
import { refreshEndpointer, useEndpointer, type EndpointIndex as Index } from "./stores/endpointer";
import type { FsChanged, SearchBatch, SearchHit } from "../../../types/workbench";
import { joinPath, relativeTo, sameProject } from "./paths";
import { annotations, frontendLinkAt } from "./endpointer-annotations";
import { useEditor } from "./stores/editor";
import { editorPathForFile, useProjects, workspaceProjects } from "./stores/projects";
import { cancelSearch, createFile, readTextFile, searchText, statPath, writeTextFile } from "./workbench-client";

export const configPath = ".ce-ade/endpointer.json";
const sides = ["backend", "frontend"] as const;
type Side = typeof sides[number];
type Filter = { folders_to_include?: string[]; extensions_to_include?: string[] };
type Config = Partial<Record<Side, Filter>> & { enabled?: boolean };
export type Endpoint = { root: string; path: string; line: number; side: Side; label: string };
const verbs = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const defaults = ["js", "ts", "jsx", "tsx", "py"];
const exclude = "node_modules dist build public coverage test tests tmp temp vendor assets lib static out output logs log backup backups cache"
  .split(" ").map(name => `**/${name}/**`).join(",");

export function openEndpoint(root: string, path = configPath, line = 1) {
  const { project, openFile } = useEditor.getState();
  const file = project && editorPathForFile(project, joinPath(root, path));
  if (file) openFile(file, { line, column: 1 });
}

export async function addEndpointerConfig(root: string) {
  if (!(await statPath(root, configPath)).exists) {
    const file = await createFile(root, configPath);
    const filter = { folders_to_include: [], extensions_to_include: [] };
    const result = await writeTextFile({
      project: root, path: configPath, encoding: "utf-8", eol: "lf", expectedMtimeMs: file.mtimeMs,
      text: JSON.stringify({ enabled: true, frontend: filter, backend: filter }, null, 2),
    });
    if (result.conflict) throw new Error("endpointer.json changed while creating it.");
  }
  refreshEndpointer();
  openEndpoint(root);
}

function accepts(filter: Filter = {}) {
  const folders = (filter.folders_to_include ?? []).map(folder =>
    folder.replaceAll("\\", "/").replace(/^\.?\/+|\/+$/g, ""));
  const extensions = filter.extensions_to_include ?? [];
  const suffixes = (folders.length || extensions.length ? extensions : defaults)
    .map(ext => "." + ext.replace(/^\./, ""));
  return (path: string) => (!folders.length || folders.some(folder => !folder || path.startsWith(folder + "/")))
    && (!suffixes.length || suffixes.some(ext => path.endsWith(ext)));
}

// Independent tokens keep panel searches and background indexing cancellable separately.
let nextToken = 1_000_000_000;
async function indexRoot(root: string, signal: AbortSignal): Promise<Index> {
  const endpoints: Endpoint[] = [];
  try {
    if (!(await statPath(root, configPath)).exists) return { root, endpoints, missing: true };
    const config: Config = JSON.parse((await readTextFile(root, configPath)).text);
    if (config.enabled !== true) return { root, endpoints, message: "Disabled in endpointer.json" };
    const filters = { frontend: accepts(config.frontend), backend: accepts(config.backend) };
    const token = nextToken++;
    const hits: SearchHit[] = [];
    const stop = await listen<SearchBatch>("search-hit", ({ payload }) => {
      if (payload.token === token) hits.push(...payload.hits);
    });
    const cancel = () => void cancelSearch(token).catch(() => undefined);
    try {
      if (signal.aborted) return { root, endpoints };
      signal.addEventListener("abort", cancel);
      const summary = await searchText(root, "//[ \\t]*ENDPOINTER[ \\t]*<(frontend|backend)>", {
        regex: true, caseSensitive: true, wholeWord: false, include: "", exclude,
      }, token);
      for (const hit of hits) {
        if (signal.aborted) break;
        if (!sides.some(side => filters[side](hit.path))) continue;
        // Search previews can truncate long annotations. Read the full line in that case.
        let matches = [...annotations(hit.preview)];
        if (matches.length < hit.ranges.length) {
          const line = (await readTextFile(root, hit.path)).text.split("\n")[hit.line - 1] ?? "";
          matches = [...annotations(line)];
        }
        for (const { side, label } of matches) {
          if (filters[side](hit.path)) endpoints.push({ root, path: hit.path, line: hit.line, side, label });
        }
      }
      const rank = (item: Endpoint) => verbs.indexOf(item.label.split(" ")[0]);
      endpoints.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label) || a.path.localeCompare(b.path) || a.line - b.line);
      return { root, endpoints, frontend: filters.frontend, message: summary.truncated ? "Search limit reached. Results may be incomplete." : undefined };
    } finally {
      signal.removeEventListener("abort", cancel);
      stop();
    }
  } catch (error) {
    return { root, endpoints, message: String(error) };
  }
}

export function useEndpointerIndex(project: string | null) {
  const rootsKey = useProjects(() => JSON.stringify(project ? workspaceProjects(project)?.map(item => item.path) ?? [project] : []));
  const revision = useEndpointer(state => state.revision);
  useEffect(() => {
    const roots: string[] = JSON.parse(rootsKey);
    const controller = new AbortController();
    useEndpointer.setState({ indexes: [], loading: true });
    void (async () => {
      const indexes: Index[] = [];
      for (const root of roots) {
        if (controller.signal.aborted) return;
        indexes.push(await indexRoot(root, controller.signal));
      }
      if (!controller.signal.aborted) useEndpointer.setState({ indexes, loading: false });
    })();
    let timer: number | undefined;
    const stop = listen<FsChanged>("fs-changed", ({ payload }) => {
      if (!roots.some(root => sameProject(root, payload.project))) return;
      if (payload.paths.includes(configPath)) {
        window.clearTimeout(timer);
        timer = window.setTimeout(refreshEndpointer, 300);
      }
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      void stop.then(dispose => dispose());
    };
  }, [rootsKey, revision]);
}

export function installEndpointer(instance: editor.IStandaloneCodeEditor) {
  const links = instance.createDecorationsCollection();
  const targets = new Map<string, Endpoint>();
  let timer: number | undefined;
  function update() {
    const model = instance.getModel();
    const marks: editor.IModelDeltaDecoration[] = [];
    if (model && targets.size && useEndpointer.getState().indexes.some(index => {
      const path = relativeTo(index.root, model.uri.fsPath);
      return path && index.frontend?.(path);
    })) {
      for (const match of model.findMatches("//\\s*ENDPOINTER\\s*<frontend>", false, true, true, null, false)) {
        const line = match.range.startLineNumber;
        for (const annotation of annotations(model.getLineContent(line))) {
          const target = targets.get(annotation.label);
          if (!target || annotation.side !== "frontend" || match.range.startColumn !== annotation.commentColumn) continue;
          marks.push({
            range: { startLineNumber: line, startColumn: annotation.startColumn, endLineNumber: line, endColumn: annotation.endColumn },
            options: {
              inlineClassName: "endpointer-link",
              hoverMessage: { value: `Click to open ${target.path}:${target.line}` },
            },
          });
        }
      }
    }
    links.set(marks);
  }
  function load() {
    targets.clear();
    const file = instance.getModel()?.uri.fsPath;
    const indexes = useEndpointer.getState().indexes;
    const local = file && indexes.find(index => relativeTo(index.root, file) !== null);
    for (const index of local ? [local, ...indexes.filter(index => index !== local)] : indexes) {
      for (const endpoint of index.endpoints) {
        if (endpoint.side === "backend" && !targets.has(endpoint.label)) targets.set(endpoint.label, endpoint);
      }
    }
    update();
  }
  load();
  const unsubscribe = useEndpointer.subscribe(load);
  let pressed: Endpoint | undefined;
  function linkAt({ event, target }: editor.IEditorMouseEvent) {
    if (!links.length || !event.leftButton || event.shiftKey || event.altKey || !target.position) return;
    const modifier = event.ctrlKey || event.metaKey;
    const { lineNumber, column } = target.position;
    const text = instance.getModel()?.getLineContent(lineNumber) ?? "";
    const label = frontendLinkAt(text, column, modifier);
    return label ? targets.get(label) : undefined;
  }
  const actions = [
    instance.onDidChangeModel(load),
    instance.onDidChangeModelContent(() => {
      if (!targets.size) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 200);
    }),
    instance.onMouseDown(mouse => {
      pressed = linkAt(mouse);
    }),
    instance.onMouseUp(mouse => {
      const route = pressed;
      pressed = undefined;
      if (!route || linkAt(mouse) !== route || !instance.getSelection()?.isEmpty()) return;
      mouse.event.preventDefault();
      openEndpoint(route.root, route.path, route.line);
    }),
    instance.addAction({ id: "ce-ade.endpointer.refresh", label: "Refresh Endpointer", run: refreshEndpointer }),
    ...sides.map(side => instance.addAction({
      id: "ce-ade.endpointer." + side,
      label: `Paste ${side === "backend" ? "Backend" : "Frontend"} Endpoint Template`,
      contextMenuGroupId: "endpointer", precondition: "!editorReadonly",
      run: current => {
        const selection = current.getSelection();
        if (!selection) return;
        current.pushUndoStop();
        current.executeEdits("endpointer", [{ range: selection, text: `// ENDPOINTER <${side}> method: "GET", endpoint: "/api/endpoint"` }]);
        current.pushUndoStop();
      },
    })),
  ];
  return { dispose() {
    unsubscribe();
    window.clearTimeout(timer);
    links.clear();
    actions.forEach(action => action.dispose());
  } };
}
