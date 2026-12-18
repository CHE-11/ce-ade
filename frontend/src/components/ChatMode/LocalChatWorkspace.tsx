import { useEffect, useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { ChevronUp, FileText, Folder } from "lucide-react";
import type { DirEntry } from "../../../../types/git";
import { listDirectory } from "@/lib/git-client";
import { fileName, joinPath, relativeTo } from "@/lib/paths";
import { dirtyFile, leaveFile, openFiles, saveFile, useFiles } from "@/lib/standalone";
import { fileRunCommand } from "@/lib/run-file";
import { messageOf } from "@/lib/tree";
import { createChatSession } from "@/lib/stores/ai-chat";
import { blankTab, CHAT_TOOLS_WIDTH, closeChat, restoreTabs } from "@/lib/stores/chat-mode";
import { AiChatPanel } from "../SidePanels/AiChat/AiChatPanel";
import { ChatSession } from "../SidePanels/AiChat/ChatSession";
import { Splitter } from "../Splitter";
import { ChatModeRail, type ChatTool } from "./ChatModeRail";
import { ChatModeTabs } from "./ChatModeTabs";
import { ChatToolTabs, useChatToolTabs } from "./ChatToolTabs";
import { LocalFileEditor } from "./LocalFileEditor";

type Props = { visible: boolean; root?: string; fileScope?: string; path?: string };

export function LocalChatWorkspace({ visible, root, fileScope, path }: Props) {
  const project = root ?? "standalone:" + fileScope;
  const tools = useChatToolTabs();
  const [state, setState] = useState(() => ({
    ...restoreTabs([project]),
    editor: Math.min(1100, Math.max(300, Math.round((window.innerWidth - (root ? 252 : 44)) * 0.52))),
  }));
  const currentState = useRef(state);
  currentState.current = state;
  const [sessions] = useState(() => new Map([[state.active, createChatSession(undefined, true)]]));
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(new Set<string>());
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
        const { conversation, phase } = useAiChat.getState();
        setTitles(old => ({ ...old, ["draft-" + key]: conversation?.title ?? "New chat" }));
        setBusy(old => {
          const next = new Set(old);
          if (phase === "idle") next.delete(key);
          else next.add(key);
          return next;
        });
      };
      update();
      return useAiChat.subscribe((next, previous) => {
        if (next.conversation?.title !== previous.conversation?.title || next.phase !== previous.phase) update();
      });
    });
    const check = (event: Event) => {
      for (const { useAiChat } of sessions.values()) {
        const chat = useAiChat.getState();
        if (chat.phase !== "idle") event.preventDefault();
        if (chat.draft || chat.attachments.length) (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => {
      unsubscribe.forEach(stop => stop());
      window.removeEventListener("check-window-close", check);
    };
  }, [sessions, state.tabs]);

  function create() {
    tools.select(null);
    const tab = blankTab(project);
    sessions.set(tab.key, createChatSession(undefined, true));
    setState(current => ({ ...current, tabs: [...current.tabs, tab], active: tab.key }));
  }

  async function close(key: string) {
    const session = sessions.get(key);
    if (!session) return;
    const chat = session.useAiChat.getState();
    if (chat.phase !== "idle") return setError("Stop the reply before closing this tab.");
    if ((chat.draft || chat.attachments.length) && !await confirm("Discard the draft and close this chat tab?")) return;
    if (session.useAiChat.getState().phase !== "idle" || !sessions.has(key)) return;
    const current = currentState.current;
    if (current.tabs.length === 1) {
      chat.newConversation();
      return;
    }
    const next = closeChat(current, key, false);
    currentState.current = next;
    sessions.delete(key);
    setState(next);
  }

  const selected = path && (!root || relativeTo(root, path) !== null) ? path : undefined;
  const attachmentPath = root && selected ? relativeTo(root, selected) : null;
  const cwd = root ?? (fileScope ? fileScope.slice(0, -fileName(fileScope).length) : "");
  const openDoc = useFiles(s => selected ? s.docs.get(selected) : undefined);
  const canRun = !!openDoc && !openDoc.saving && !openDoc.file.binary && !openDoc.file.tooLarge;
  const runnerFile = useRef<string | undefined>(undefined);
  runnerFile.current = visible ? selected : undefined;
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
    {root && <aside id="chat-local-files" className="flex w-52 max-w-[30vw] shrink-0 flex-col border-r border-zinc-800 text-xs">
      <div id="chat-local-folder" title={root} className="truncate border-b border-zinc-800 p-3 font-medium">{fileName(root) || root}</div>
      <button id="chat-local-parent" disabled={!directory} className="flex items-center gap-2 truncate p-2 text-left hover:bg-zinc-800 disabled:opacity-50"
        onClick={() => setDirectory(directory.split(/[\\/]/).slice(0, -1).join("/"))}>
        <ChevronUp id="chat-local-parent-icon" size={14} />
        {directory || "Files"}
      </button>
      <div id="chat-local-entries" className="min-h-0 flex-1 overflow-auto">
        {entries.map((entry, index) => {
          const Icon = entry.kind === "folder" ? Folder : FileText;
          return <button id={`chat-local-entry-${index}`} key={entry.relativePath} title={entry.name}
            className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-zinc-800"
            onClick={() => entry.kind === "folder" ? setDirectory(entry.relativePath) : void openFiles([joinPath(root, entry.relativePath)])}>
            <Icon id={`chat-local-entry-icon-${index}`} size={14} className="shrink-0" />
            <span id={`chat-local-entry-name-${index}`} className="truncate">{entry.name}</span>
          </button>;
        })}
      </div>
    </aside>}
    <div id="chat-local-conversations" className="flex min-w-0 flex-1 flex-col">
      <ChatModeTabs prefix="chat-local" state={state} titles={titles} busy={busy} create={create}
        tools={tools} actions={{ canRun, canOpenTerminal: !!cwd, run: () => void runFile(), openBrowser: tools.openBrowser,
          openTerminal: shell => { if (cwd) tools.openTerminal({ cwd, title: shell?.label ?? "Terminal", shell: shell?.id }); } }}
        activate={active => { tools.select(null); setState(current => ({ ...current, active })); }} close={key => void close(key).catch(e => setError(String(e)))} />
      {!tools.active && attachmentPath && <button id="chat-local-attach-file" className="self-start px-3 py-2 text-xs text-sky-300 hover:underline"
        onClick={() => active.useAiChat.getState().addAttachment({ path: attachmentPath, selection: null, folder: false })}>Attach {fileName(attachmentPath)} to chat</button>}
      {state.tabs.map(({ key }) => <div id={`chat-local-tab-${key}`} key={key}
        className={!tools.active && key === state.active ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <ChatSession.Provider value={sessions.get(key)!}>
          <AiChatPanel project={project} instance={`local-${key}`} visible={visible && !tools.active && key === state.active} onOpenSettings={() => setTool("models")} />
        </ChatSession.Provider>
      </div>)}
      <ChatToolTabs tools={tools} visible={visible} error={setError} />
    </div>
    {selected && <>
      <Splitter id="chat-local-editor-resize" label="Resize file editor" orientation="vertical" invert size={state.editor} min={180} max={1100}
        onResize={editor => setState(current => ({ ...current, editor }))} />
      <ChatSession.Provider value={active}><LocalFileEditor key={selected} path={selected} width={state.editor} close={leaveFile} /></ChatSession.Provider>
    </>}
    {visible && <ChatModeRail modelsOnly tool={tool} show={setTool} width={toolWidth} resize={setToolWidth} />}
    {error && <p id="chat-local-error" role="alert" className="absolute inset-x-4 bottom-3 rounded bg-zinc-900 p-3 text-xs text-red-300">{error}</p>}
  </main>;
}
