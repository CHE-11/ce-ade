import { Search } from "lucide-react";
import type { SearchHit } from "../../../types/workbench";
import { SearchPanel } from "@/components/Panels/SearchPanel/SearchPanel";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CliOpen, WindowMode } from "../../../types/git";
import { LocalFileEditor } from "@/components/ChatMode/LocalFileEditor";
import { ExplorerPanel } from "@/components/Panels/ExplorerPanel/ExplorerPanel";
import { Splitter } from "@/components/Splitter";
import { TemporaryChat, type TemporaryAttachment } from "@/components/TemporaryChat";
import { TopBar } from "@/components/TopBar";
import { cn } from "@/lib/cn";
import { useDevFeedback } from "@/lib/dev-feedback";
import type { KnowledgePath } from "@/lib/knowledge-mentions";
import { newWindow, openChange, revealChange, revealInExplorer, takeCliOpen } from "@/lib/git-client";
import { fileName, joinPath, projectKey, relativeTo, sameProject } from "@/lib/paths";
import { acquireProjectWatch } from "@/lib/project-watch";
import { closeLocalFile, confirmFileExit, dirtyFile, openFiles, useFiles } from "@/lib/standalone";
import { installWindowClose } from "@/lib/window-lifecycle";
import { indexProject, renameProjectPath } from "@/lib/workbench-client";

const action = "shrink-0 rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 focus-visible:outline-sky-500";

export function DumbPage({ launches }: { launches: CliOpen[] }) {
  const initial = launches[0];
  const [root, setRoot] = useState(initial?.folders[0] ?? initial?.files[0]?.replace(/[^\\/]+$/, "") ?? "");
  const [error, setError] = useState(initial?.errors.join(" ") ?? "");
  const [chat, setChat] = useState(false);
  const [attachments, setAttachments] = useState<TemporaryAttachment[]>([]);
  const [mentions, setMentions] = useState<KnowledgePath[]>([]);
  const onMentioned = useCallback(() => setMentions([]), []);
  const [search, setSearch] = useState<{ text: string; nonce: number } | null>(null);
  const [target, setTarget] = useState<SearchHit>();
  const currentRoot = useRef(root);
  currentRoot.current = root;
  function showSearch() {
    setSearch({ text: "", nonce: Date.now() });
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (root && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        showSearch();
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [root]);
  async function openResult(relative: string, hit?: SearchHit) {
    const path = joinPath(root, relative);
    await openFiles([path]);
    if (currentRoot.current === root && sameProject(useFiles.getState().active, path) && hit) {
      setTarget({ ...hit, path });
    }
  }
  const [viewport, setViewport] = useState(window.innerWidth);
  const [left, setLeft] = useState(260);
  const [right, setRight] = useState(360);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const overlay = viewport < 1024;
  const reserve = chat && !overlay ? 304 : 0;
  const leftMax = Math.max(180, Math.min(560, viewport - 360 - reserve));
  const leftWidth = Math.min(left, leftMax);
  const rightMax = Math.max(304, overlay ? viewport - 48 : viewport - leftWidth - 360);
  const rightWidth = Math.min(right, rightMax);
  function closeChat() {
    setAttachments([]);
    setMentions([]);
    setChat(false);
    document.getElementById("dumb-chat-toggle")?.focus();
  }
  const active = useFiles(s => s.active);
  const docs = useFiles(s => s.docs);
  const started = useRef(false);
  const openingMode = useRef(false);
  const report = (reason: unknown) => setError(String(reason));
  const launch = (mode: WindowMode, request?: CliOpen) => void newWindow(mode, request).catch(report);

  useDevFeedback({
    rootPaths: root ? [root] : [], repoCount: 0, selectedPaths: active ? [active] : [], activePath: active || null,
    activeStatus: null, statuses: {}, busyAction: null, error: error || null, discovering: false,
    statusLoading: false, diffLoading: false, gitReady: false, diffFiles: [], diffTruncated: false, logs: [], dialogs: {},
  });

  useEffect(() => {
    document.title = (fileName(active || root) || "Dumb") + " — ce-ade";
  }, [active, root]);
  useEffect(() => installWindowClose(() => false, confirmFileExit, setError), []);
  useEffect(() => {
    if (!root) return;
    const watch = acquireProjectWatch(root);
    let current = true;
    void watch.ready.then(async () => { if (current) await indexProject(root); }).catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; watch.release(); };
  }, [root]);

  useEffect(() => {
    function forward(request: CliOpen) {
      launch(request.mode ?? (request.folders.length ? "agent" : "chat"), request);
    }
    if (!started.current) {
      started.current = true;
      if (initial?.files.length) void openFiles(initial.files);
      for (const folder of initial?.folders.slice(1) ?? []) {
        launch("dumb", { mode: "dumb", folders: [folder], files: [], errors: [], forwarded: false });
      }
      launches.slice(1).forEach(forward);
    }
    let disposed = false;
    const drain = async () => {
      if (!disposed) (await takeCliOpen()).forEach(forward);
    };
    const stop = listen("cli-open", () => void drain().catch(report), { target: getCurrentWindow().label });
    void stop.then(drain).catch(report);
    return () => { disposed = true; void stop.then(unlisten => unlisten()); };
  }, [launches, initial]);

  async function pick(directory: boolean) {
    const path = await open({ directory, multiple: false });
    if (!path) return;
    if (directory) setRoot(path);
    else {
      if (!root) setRoot(path.replace(/[^\\/]+$/, ""));
      await openFiles([path]);
    }
  }

  function checkClosed(relative: string) {
    const target = projectKey(joinPath(root, relative));
    for (const path of useFiles.getState().docs.keys()) {
      const key = projectKey(path);
      if (key === target || key.startsWith(target + "/")) throw new Error("Close " + fileName(path) + " first.");
    }
  }

  async function closeFile() {
    if (!await closeLocalFile(active, true)) return;
    const next = useFiles.getState().recent[0];
    if (next && !useFiles.getState().active) await openFiles([next]);
  }

  return <div id="app-shell" className="flex h-full flex-col bg-zinc-950 text-zinc-100">
    <TopBar
      mode="dumb"
      onModeChange={mode => {
        if (mode === "dumb" || openingMode.current) return;
        openingMode.current = true;
        void newWindow(mode).catch(report).finally(() => { openingMode.current = false; });
      }}
      onNewWindow={() => launch("dumb")}
    />
    {error && <div id="dumb-error" role="alert" className="flex items-center justify-between gap-2 bg-amber-950/50 px-3 py-1 text-xs text-amber-200">
      {error}<button id="dumb-dismiss" className={action} onClick={() => setError("")}>Dismiss</button>
    </div>}
    <main id="dumb-workspace" className="relative flex min-h-0 flex-1">
      <aside id="dumb-explorer" style={{ width: leftWidth }} className="flex shrink-0 flex-col overflow-hidden bg-chrome">
        <div id="dumb-open" className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 px-1 [&>button]:px-1">
          <button id="dumb-folder" className={action} onClick={() => void pick(true).catch(report)}>Open folder</button>
          <button id="dumb-file" className={action} onClick={() => void pick(false).catch(report)}>Open file</button>
          <button id="dumb-search" disabled={!root} aria-pressed={!!search} aria-label={search ? "Show Explorer" : "Search folder"}
            title={search ? "Show Explorer" : "Search folder (Ctrl+Shift+F)"}
            className={cn(action, "ml-auto disabled:opacity-40", search && "bg-zinc-800 text-sky-400")}
            onClick={() => search ? setSearch(null) : showSearch()}>
            <Search id="dumb-search-icon" size={15} />
          </button>
        </div>
        {root && <div id="dumb-search-panel" className={cn("flex min-h-0 flex-1 flex-col", !search && "hidden")}>
          <SearchPanel key={root} project={root} projects={[]} seed={search} active={!!search} onOpenLocal={openResult} />
        </div>}
        <div id="dumb-tree" className={cn("flex min-h-0 flex-1 flex-col", search && "hidden")}>
        {root && <ExplorerPanel visible={!search} key={root} project={root} projectName={fileName(root) || root} reveal={null}
          workspace={{
            diff: null, activePath: null, diffLoading: false, reportError: setError,
            revealChange: async (repo, path) => { await revealChange(repo, path).catch(report); },
            revealInExplorer: async path => { await revealInExplorer(path).catch(report); },
            openChange: async (repo, path, mode) => { await openChange(repo, path, mode).catch(report); },
          }}
          chatFiles={{
            standalone: true,
            attach: (path, folder) => {
              setChat(true);
              setMentions(items => [...items, { path, folder }]);
            },
            active: relativeTo(root, active) ?? undefined, checkClosed,
            move: async (from, to, replace) => {
              checkClosed(from);
              checkClosed(to);
              await renameProjectPath(root, from, to, [], replace);
            },
          }}
          onOpenFile={path => void openFiles([joinPath(root, path)])} />}
        </div>
      </aside>
      <Splitter id="dumb-explorer-resize" label="Resize explorer" orientation="vertical"
        min={180} max={leftMax} size={leftWidth} onResize={setLeft} onReset={() => setLeft(260)} />
      <section id="dumb-editor" className="flex min-w-0 flex-1 flex-col">
        <div id="dumb-toolbar" className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-800 px-1">
          <div id="dumb-files" className="flex min-w-0 flex-1 overflow-x-auto">
            {docs.size === 1 && <span id="dumb-path" title={active} className="truncate px-2 text-xs text-zinc-400">{active.slice(0, -fileName(active).length)}</span>}
            {docs.size > 1 && [...docs].map(([path, doc], index) => <button id={`dumb-file-${index}`} key={path} title={path} aria-label={path}
              aria-pressed={active === path} className={cn(action, "max-w-48 truncate", active === path && "bg-zinc-800 text-zinc-100")}
              onClick={() => void openFiles([path])}>{dirtyFile(doc) && "● "}{fileName(path)}</button>)}
          </div>
          <button id="dumb-chat-toggle" aria-expanded={chat} title={chat ? "Clear and close temporary chat" : "Open temporary chat"}
            className={cn(action, chat && "bg-zinc-800 text-sky-400")}
            onClick={() => chat ? closeChat() : setChat(true)}>Temporary chat</button>
        </div>
        {active ? <LocalFileEditor temporary path={active} target={target && sameProject(target.path, active) ? target : undefined} onReveal={() => setTarget(undefined)} close={() => void closeFile().catch(report)} /> :
          <p id="dumb-empty" className="m-auto text-sm text-zinc-400">Open a file to start editing.</p>}
      </section>
      {chat && <div id="dumb-chat-panel" className={cn("flex min-h-0 shrink-0", overlay && "absolute inset-y-0 right-0 z-10")}>
        <Splitter id="dumb-chat-resize" label="Resize chat" orientation="vertical" invert
          min={304} max={rightMax} size={rightWidth} onResize={setRight} onReset={() => setRight(360)} />
        <TemporaryChat root={root} active={active} attachments={attachments} setAttachments={setAttachments}
          mentions={mentions} onMentioned={onMentioned} close={closeChat} width={rightWidth} />
      </div>}
    </main>
  </div>;
}
