import { useChatTreeStyle } from "@/lib/chat-appearance";
import { useEffect, useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { ChevronUp, FileText, Folder } from "lucide-react";
import type { DirEntry } from "../../../../types/git";
import { listDirectory } from "@/lib/git-client";
import { fileName, joinPath, relativeTo } from "@/lib/paths";
import { closeLocalFile, dirtyFile, openFiles, saveFile, useFiles } from "@/lib/standalone";
import { fileRunCommand } from "@/lib/run-file";
import { messageOf } from "@/lib/tree";
import { createChatSession } from "@/lib/stores/ai-chat";
import { CHAT_TOOLS_WIDTH, closeChat, openBlankChat, reorderChatTabs, restoreTabs } from "@/lib/stores/chat-mode";
import { ChatModePanel } from "./Conversation/ChatModePanel";
import { ChatModeSession } from "./Conversation/ChatModeSession";
import { ChatModeRail, ChatModeSettingsButton, type ChatTool } from "./ChatModeRail";
import { ChatModeTabs } from "./ChatModeTabs";
import { useNewChat } from "./useNewChat";
import { useChatArena } from "./useChatArena";
import { usePublishChatQuestions } from "./useChatQuestions";
import { ChatModeToolTabs, useChatToolTabs } from "./ChatModeToolTabs";
import { LocalFileEditor } from "./LocalFileEditor";

type Props = { focused: boolean; onShowChat?: () => void; explorerChat?: import("@/lib/explorer-selection").ExplorerChat; visible: boolean; root?: string; fileScope?: string; path?: string };

export function ChatModeLocalWorkspace({ focused, explorerChat, onShowChat, visible, root: initialRoot, fileScope, path }: Props) {
  const initialProject = initialRoot ?? (fileScope ? "standalone:" + fileScope : explorerChat!.root);
  const treeStyle = useChatTreeStyle();
  const tools = useChatToolTabs();
  const [state, setState] = useState(() => ({
    ...restoreTabs([initialProject]),
    editor: Math.min(1100, Math.max(300, Math.round((window.innerWidth - (initialRoot || explorerChat ? 252 : 44)) * 0.52))),
  }));
  const project = state.tabs.find(tab => tab.key === state.active)!.project;
  const root = project.startsWith("standalone:") ? undefined : project;
  const currentState = useRef(state);
  currentState.current = state;
  const [sessions] = useState(() => new Map([[state.active, createChatSession(undefined, true)]]));
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [tool, setTool] = useState<ChatTool | null>(null);
  const [toolWidth, setToolWidth] = useState(CHAT_TOOLS_WIDTH.default);
  const [directory, setDirectory] = useState("");
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [error, setError] = useState("");
  const active = sessions.get(state.active)!;

  useEffect(() => {
    if (!visible || !root) return;
    let current = true;
    setEntries([]);
    setError("");
    void listDirectory(root, directory).then(rows => {
      if (current) setEntries(rows);
    }).catch(e => { if (current) setError(String(e)); });
    return () => { current = false; };
  }, [visible, root, directory]);

  useEffect(() => {
    const unsubscribe = state.tabs.map(({ key }) => {
      const { useAiChat } = sessions.get(key)!;
      const update = () => {
        const { conversation } = useAiChat.getState();
        setTitles(old => ({ ...old, ["draft-" + key]: conversation?.title ?? "New API Chat" }));
      };
      update();
      return useAiChat.subscribe((next, previous) => {
        if (next.conversation?.title !== previous.conversation?.title) update();
      });
    });
    const check = (event: Event) => {
      for (const { useAiChat } of sessions.values()) {
        const chat = useAiChat.getState();
        if (chat.phase !== "idle" && !(event as CustomEvent).detail.exiting) event.preventDefault();
        if (chat.draft || chat.attachments.length) (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => {
      unsubscribe.forEach(stop => stop());
      window.removeEventListener("check-window-close", check);
    };
  }, [sessions, state.tabs]);

  const runArena = useChatArena(state, setState, sessions, tools.select);
  const activate = (active: string) => { tools.select(null); setState(current => ({ ...current, active })); };
  usePublishChatQuestions("local", state.tabs, sessions, onShowChat, activate);
  const handled = useRef<typeof explorerChat>(undefined);
  const { newChat: create, focusOnReady } = useNewChat(visible && focused, state.active, () => {
    const request = handled.current !== explorerChat ? explorerChat : undefined;
    const next = openBlankChat(state, request?.root ?? project, sessions);
    if (!sessions.has(next.active)) sessions.set(next.active, createChatSession(undefined, true));
    if (request) {
      handled.current = request;
      const chat = sessions.get(next.active)!.useAiChat.getState();
      chat.setProject(request.root);
      request.attachments.forEach(chat.addAttachment);
    }
    tools.showNewChat(next);
    setState(next);
    return next.active;
  });

  useEffect(() => setDirectory(""), [root]);

  async function close(key: string) {
    const session = sessions.get(key);
    if (!session) return;
    const chat = session.useAiChat.getState();
    if (chat.phase !== "idle") return setError("Stop the reply before closing this tab.");
    if ((chat.draft || chat.attachments.length) && !await confirm("Discard the draft and close this chat tab?")) return false;
    if (session.useAiChat.getState().phase !== "idle" || !sessions.has(key)) return;
    const current = currentState.current;
    if (current.tabs.length === 1) {
      chat.newConversation();
      session.useAiChat.setState({ tabOptions: {} });
      setState(s => ({ ...s, tabs: [{ key, project: chat.project, draft: "", attachments: [] }] }));
      return;
    }
    const next = closeChat(current, key, false);
    currentState.current = next;
    sessions.delete(key);
    setState(next);
  }

  // Keep local conversations mounted when opening a file changes the window's file scope.
  const previousScope = useRef(initialRoot ?? fileScope);
  useEffect(() => {
    const scope = initialRoot ?? fileScope;
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    if (!scope || (!initialRoot && root && relativeTo(root, scope) !== null)) return;
    const target = initialRoot ?? "standalone:" + scope;
    if (target === project) return;
    const next = openBlankChat(currentState.current, target, sessions);
    if (!sessions.has(next.active)) sessions.set(next.active, createChatSession(undefined, true));
    setState(next);
  }, [initialRoot, fileScope, root, project, sessions]);

  const standaloneScope = root ? undefined : project.slice("standalone:".length);
  const selected = path && (root ? relativeTo(root, path) !== null : path === standaloneScope) ? path : undefined;
  const docs = useFiles(s => s.docs);
  const nonce = useFiles(s => s.openNonce);
  const paths = [...docs.keys()].filter(p => root ? relativeTo(root, p) !== null : p === standaloneScope);
  const fileId = (p: string) => "file-" + encodeURIComponent(p);
  const activeFile = paths.find(p => fileId(p) === tools.active);
  useEffect(() => {
    if (selected) tools.select(fileId(selected));
    else if (tools.active?.startsWith("file-")) tools.select(null);
  }, [selected, nonce]);
  useEffect(() => {
    if (visible && explorerChat && handled.current !== explorerChat) create();
  }, [visible, explorerChat, create]);
  async function closeTab(id: string) {
    const path = paths.find(p => fileId(p) === id);
    if (path && !await closeLocalFile(path)) return false;
    tools.close(id);
  }
  const attachmentPath = root && selected ? relativeTo(root, selected) : null;
  const cwd = root ?? (standaloneScope ? standaloneScope.slice(0, -fileName(standaloneScope).length) : "");
  const openDoc = useFiles(s => selected ? s.docs.get(selected) : undefined);
  const canRun = !!activeFile && activeFile === selected && !!openDoc && !openDoc.saving && !openDoc.file.binary && !openDoc.file.tooLarge;
  const runnerFile = useRef<string | undefined>(undefined);
  runnerFile.current = visible ? activeFile : undefined;
  async function runFile() {
    if (!selected || !cwd || !canRun) return;
    try {
      const run = fileRunCommand(cwd, selected);
      if (dirtyFile(openDoc)) await saveFile(selected);
      const saved = useFiles.getState().docs.get(selected);
      if (saved?.error) return setError(saved.error);
      if (runnerFile.current === selected && saved && !dirtyFile(saved) && !saved.saving) tools.openTerminal(run);
    } catch (caught) { setError(messageOf(caught)); }
  }
  return <main id="chat-local-workspace" className={visible ? "relative flex min-h-0 flex-1" : "hidden"} inert={!visible}>
    {visible && <nav id="chat-local-rail" aria-label="Chat navigation" className="flex w-11 shrink-0 flex-col items-center justify-end border-r border-zinc-800 bg-chrome py-1">
      <ChatModeSettingsButton />
    </nav>}
    {root && <aside id="chat-local-files" className="flex w-52 max-w-[30vw] shrink-0 flex-col border-r border-zinc-800 text-xs">
      <div id="chat-local-folder" title={root} className="truncate border-b border-zinc-800 p-3 font-medium">{fileName(root) || root}</div>
      <button id="chat-local-parent" disabled={!directory} className="flex items-center gap-2 truncate p-2 text-left hover:bg-zinc-800 disabled:opacity-50"
        onClick={() => setDirectory(directory.split(/[\\/]/).slice(0, -1).join("/"))}>
        <ChevronUp id="chat-local-parent-icon" size={14} />
        {directory || "Files"}
      </button>
      <div id="chat-local-entries" style={treeStyle} className="min-h-0 flex-1 overflow-auto leading-tight">
        {entries.map((entry, index) => {
          const Icon = entry.kind === "folder" ? Folder : FileText;
          return <button id={`chat-local-entry-${index}`} key={entry.relativePath} title={entry.name}
            className="flex min-h-[var(--chat-row-height)] w-full items-center gap-2 text-left hover:bg-zinc-800"
            onClick={() => entry.kind === "folder" ? setDirectory(entry.relativePath) : void openFiles([joinPath(root, entry.relativePath)])}>
            <Icon id={`chat-local-entry-icon-${index}`} size="1.08em" className="shrink-0" />
            <span id={`chat-local-entry-name-${index}`} className="truncate">{entry.name}</span>
          </button>;
        })}
      </div>
    </aside>}
    <div id="chat-local-conversations" className="flex min-w-0 flex-1 flex-col">
      <ChatModeTabs prefix="chat-local" state={state} titles={titles} sessions={sessions} create={create}
        reorder={order => { tools.reorder(order); setState(s => reorderChatTabs(s, order)); }}
        files={paths.map(p => ({ id: fileId(p), kind: "file", title: fileName(p), dirty: dirtyFile(docs.get(p)!) }))}
        tools={{ ...tools, close: id => closeTab(id).catch(e => { setError(String(e)); return false; }), select: id => {
          const path = paths.find(p => fileId(p) === id);
          if (path && path !== selected) void openFiles([path]);
          else tools.select(id);
        } }}
        actions={{ canOpenTerminal: !!cwd, openBrowser: tools.openBrowser,
          openTerminal: shell => { if (cwd) tools.openTerminal({ cwd, title: shell?.label ?? "Terminal", shell: shell?.id }); } }}
        activate={activate}
        close={key => close(key).catch(e => { setError(String(e)); return false; })} />
      {!tools.active && attachmentPath && <button id="chat-local-attach-file" className="self-start px-3 py-2 text-xs text-sky-300 hover:underline"
        onClick={() => active.useAiChat.getState().addAttachment({ path: attachmentPath, selection: null, folder: false })}>Attach {fileName(attachmentPath)} to chat</button>}
      {state.tabs.map(({ key, project }) => <div id={`chat-local-tab-${key}`} key={key}
        className={!tools.active && key === state.active ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <ChatModeSession.Provider value={sessions.get(key)!}>
          <ChatModePanel project={project} onRunArena={() => runArena(key)} instance={`local-${key}`} visible={visible && !tools.active && key === state.active}
            focusOnReady={key === state.active ? focusOnReady : undefined} onOpenSettings={() => setTool("models")} />
        </ChatModeSession.Provider>
      </div>)}
      <ChatModeToolTabs tools={tools} visible={visible} error={setError} />
      {activeFile && <ChatModeSession.Provider value={active}>
        <LocalFileEditor key={activeFile} path={activeFile} run={canRun ? runFile : undefined}
          close={() => void closeTab(fileId(activeFile)).catch(e => setError(String(e)))} />
      </ChatModeSession.Provider>}
    </div>
    {visible && <ChatModeRail local tool={tool} show={setTool} width={toolWidth} resize={setToolWidth} />}
    {error && <p id="chat-local-error" role="alert" className="absolute inset-x-4 bottom-3 rounded bg-zinc-900 p-3 text-xs text-red-300">{error}</p>}
  </main>;
}
