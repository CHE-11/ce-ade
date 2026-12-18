import { startupState } from "@/lib/window-state";
import { secondaryWindow } from "@/lib/workspace-state";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { PanelLeft, X } from "lucide-react";
import type { AiChatSummary, ChatFileEdit, ChatModeState, ChatModeTab, ChatProject } from "../../../../types/git";
import type { ShellOption } from "../../../../types/workbench";
import { chatModeRequest } from "@/lib/git-client";
import { aiChatDelete, aiChatList, aiChatRename, listenChatModeChanged } from "@/lib/chat-client";
import { createChatSession } from "@/lib/stores/ai-chat";
import { CHAT_TOOLS_WIDTH, UNFILED, chatRows, closeChat, restoreTabs, selectChat, toggleChatGroup } from "@/lib/stores/chat-mode";
import { chatLibrary, type Skill } from "@/lib/stores/skills";
import type { AppUpdates } from "@/lib/use-git-ui";
import { ChatModeStatusBar } from "../StatusBar/WorkbenchStatusBar";
import { ChatModeRail, type ChatTool } from "./ChatModeRail";
import { AiChatPanel } from "../SidePanels/AiChat/AiChatPanel";
import { ChatResources, ChatSession } from "../SidePanels/AiChat/ChatSession";
import { Splitter } from "../Splitter";
import { ChatModeTabs } from "./ChatModeTabs";
import { ChatModeSidebar, type Action } from "./ChatModeSidebar";
import { ChatModeEditor, type ChatDocument, type ChatModeEditorHandle } from "./ChatModeEditor";
import { ChatToolTabs, useChatToolTabs } from "./ChatToolTabs";
import { LocalChatWorkspace } from "./LocalChatWorkspace";
import { ChatEditReview } from "./ChatEditReview";

type Props = { folder: string; visible: boolean };
type LayoutProps = {
  visible: boolean;
  folder?: string;
  localRoot?: string;
  localFileScope?: string;
  localPath?: string;
  showStatusBar: boolean;
  updates: AppUpdates;
  onOpenEditorSettings: () => void;
};
type Session = ReturnType<typeof createChatSession>;
const labels = { createProject: "New project", createFile: "New file", renameProject: "Rename project", rename: "Rename chat", delete: "Delete chat" };

function Conversation({ folder, tab, session, visible, settings, apply, error }: Props & {
  tab: ChatModeTab; session: Session; settings: () => void; apply: (edit: ChatFileEdit) => Promise<void>; error: (message: string) => void;
}) {
  const { useAiChat } = session;
  useLayoutEffect(() => {
    const chat = useAiChat.getState();
    if (tab.id && !chat.conversation && !chat.openingId) void chat.openConversation(tab.id);
  }, [tab.id, useAiChat]);
  return <ChatSession.Provider value={session}>
    <AiChatPanel project={tab.project} instance={`mode-${tab.key}`} visible={visible && folder === session.chatFolder} onOpenSettings={settings} />
    <ChatEditReview apply={apply} error={error} />
  </ChatSession.Provider>;
}

export function ChatMode({ visible, folder, localRoot, localFileScope, localPath, showStatusBar, updates, onOpenEditorSettings }: LayoutProps) {
  const local = localRoot ?? localFileScope;
  const [managedStarted, setManagedStarted] = useState(!local);
  useEffect(() => {
    if (visible && !local) setManagedStarted(true);
  }, [visible, local]);
  return <div id="chat-mode" className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"} inert={!visible}>
    {managedStarted && folder && <ManagedChatWorkspace visible={visible && !local} folder={folder} />}
    {local && <LocalChatWorkspace key={local} visible={visible} root={localRoot} fileScope={localFileScope} path={localPath} />}
    {!folder && !local && <p id="chat-folder-error" role="alert" className="flex-1">Settings folder unavailable.</p>}
    {visible && showStatusBar && <ChatModeStatusBar updates={updates} onOpenEditorSettings={onOpenEditorSettings} />}
  </div>;
}

function ManagedChatWorkspace({ visible, folder }: Props) {
  const [projects, setProjects] = useState<ChatProject[]>([]);
  const [state, set] = useState<ChatModeState>(() => restoreTabs([]));
  const tools = useChatToolTabs();
  const fileEditor = useRef<ChatModeEditorHandle>(null);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [action, act] = useState<Action>();
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [tool, showTool] = useState<ChatTool | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [catalogVersion, reloadSkills] = useState(0);
  const [pendingAttachment, queueAttachment] = useState<{ project: string; path: string }>();
  const [sidebar, showSidebar] = useState(true);
  const [history, setHistory] = useState<Record<string, AiChatSummary[]>>({});
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<string[]>();
  const search = query.trim().toLowerCase();
  const [files, setFiles] = useState<Record<string, string[]>>({});
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(new Set<string>());
  const [documents, setDocuments] = useState<Record<string, ChatDocument>>({});
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  useEffect(() => {
    const check = (event: Event) => {
      if (busy.size) event.preventDefault();
      if (Object.values(documents).some(doc => doc.text !== doc.original) ||
          (secondaryWindow() && state.tabs.some(tab => tab.draft || tab.attachments.length))) {
        (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => window.removeEventListener("check-window-close", check);
  }, [busy, documents, state.tabs]);
  const sessions = useRef(new Map<string, Session>());
  const readSequence = useRef(0);
  const writes = useRef(Promise.resolve());
  const active = state.tabs.find(t => t.key === state.active);
  const project = active?.project;
  const doc = project ? documents[project] : undefined;
  const [current, setCurrent] = useState<Session>();
  const fail = (e: unknown) => setError(String(e));

  useEffect(() => {
    let stale = false;
    void chatModeRequest(folder, { kind: "open" }).then(({ projects, state }) => {
      if (stale) return;
      setProjects(projects);
      set(restoreTabs([UNFILED, ...projects.map(p => p.id)], startupState(secondaryWindow(), state)));
      setLoaded(true);
    }).catch(e => { if (!stale) fail(e); });
    return () => { stale = true; };
  }, [folder, retry]);

  useEffect(() => {
    if (!loaded || secondaryWindow()) return;
    const save = () => {
      writes.current = writes.current.then(() => chatModeRequest(folder, { kind: "persist", state }));
      const pending = writes.current;
      writes.current = pending.catch(fail);
      return pending;
    };
    const timer = setTimeout(save, 150);
    const flush = (event: Event) => {
      clearTimeout(timer);
      (event as CustomEvent<Promise<void>[]>).detail.push(save());
    };
    window.addEventListener("flush-chat-layout", flush);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("flush-chat-layout", flush);
    };
  }, [folder, state, loaded]);

  useEffect(() => {
    if (!visible) return;
    let generation = 0;
    const update = () => {
      refresh(n => n + 1);
      const request = ++generation;
      void chatModeRequest(folder, { kind: "open" }).then(({ projects }) => {
        if (request === generation) setProjects(old => JSON.stringify(old) === JSON.stringify(projects) ? old : projects);
      }).catch(e => { if (request === generation) fail(e); });
    };
    const stop = listenChatModeChanged(update);
    window.addEventListener("focus", update);
    update();
    return () => { generation++; window.removeEventListener("focus", update); void stop.then(fn => fn()); };
  }, [folder, visible]);

  useEffect(() => {
    if (!visible) return;
    let stale = false;
    void Promise.all([UNFILED, ...projects.map(p => p.id)].map(async id => [id, await aiChatList(id, folder)] as const))
      .then(rows => { if (!stale) setHistory(Object.fromEntries(rows)); })
      .catch(e => { if (!stale) fail(e); });
    return () => { stale = true; };
  }, [folder, projects, revision, visible]);

  useEffect(() => {
    if (!visible) return;
    let stale = false;
    void Promise.all([UNFILED, ...projects.map(p => p.id)].map(async id => [id, await chatModeRequest(folder, { kind: "files", project: id })] as const))
      .then(rows => { if (!stale) setFiles(Object.fromEntries(rows)); })
      .catch(e => { if (!stale) fail(e); });
    return () => { stale = true; };
  }, [folder, projects, revision, visible]);

  useEffect(() => {
    if (!visible) return;
    let stale = false;
    void chatLibrary().then(list => { if (!stale) setSkills(list); })
      .catch(e => { if (!stale) fail(e); });
    return () => { stale = true; };
  }, [visible, catalogVersion]);

  // Only visited tabs need a store. A single native pump routes completions by turn ID.
  useLayoutEffect(() => {
    if (!active) { setCurrent(undefined); return; }
    let session = sessions.current.get(active.key);
    if (!session) {
      session = createChatSession(folder);
      session.useAiChat.setState({ project: active.project, draft: active.draft, attachments: active.attachments });
      sessions.current.set(active.key, session);
    }
    setCurrent(session);
  }, [folder, state.active, active?.project]);

  const tabKeys = state.tabs.map(t => t.key).join(",");
  useLayoutEffect(() => {
    const stops: (() => void)[] = [];
    for (const [key, session] of sessions.current) {
      if (!state.tabs.some(t => t.key === key)) { sessions.current.delete(key); continue; }
      stops.push(session.useAiChat.subscribe((next, prev) => {
        if (next.phase !== prev.phase) {
          setBusy(old => {
            const keys = new Set(old);
            if (next.phase === "idle") keys.delete(key);
            else keys.add(key);
            return keys;
          });
        }
        if (next.draft !== prev.draft || next.attachments !== prev.attachments || next.conversation?.id !== prev.conversation?.id) {
          set(old => ({ ...old, tabs: old.tabs.map(t => t.key !== key ? t : {
            ...t, id: next.conversation?.id ?? t.id, draft: next.draft, attachments: next.attachments, editedAt: Date.now(),
          }) }));
        }
      }));
    }
    return () => stops.forEach(stop => stop());
  }, [tabKeys, state.active]);

  useEffect(() => {
    const id = active?.id ?? (active && "draft-" + active.key);
    if (!id || !loaded || project !== UNFILED) return;
    const timestamp = Date.now();
    set(s => ({ ...s, lastUsed: { ...s.lastUsed, [id]: timestamp } }));
  }, [active?.id, active?.key, loaded, project]);

  useEffect(() => {
    setMatches(undefined);
    if (!visible || !sidebar || !search) return;
    let stale = false;
    const timer = setTimeout(() => {
      void chatModeRequest(folder, { kind: "searchChats", query: search }).then(ids => {
        if (!stale) setMatches(ids);
      }).catch(e => { if (!stale) { fail(e); setMatches([]); } });
    }, 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [folder, search, visible, sidebar, history]);

  const rows = chatRows(state, history);
  const titles: Record<string, string> = {};
  for (const chat of Object.values(rows).flat()) titles[chat.id] = chat.title;

  function newChat(projectId = UNFILED) {
    tools.select(null);
    setQuery("");
    set(s => selectChat(s, projectId, undefined, true));
  }

  function begin(next: Action) {
    setName("name" in next ? next.name : "");
    act(next);
  }

  function close(key: string) {
    if (sessions.current.get(key)?.useAiChat.getState().importing) return setError("Wait for the files to finish importing.");
    if (busy.has(key)) return setError("Stop the reply before closing this tab.");
    set(s => closeChat(s, key));
  }

  function activateProject(id: string) {
    tools.select(null);
    if (project !== id) set(s => selectChat(s, id));
  }

  const terminalProject = useRef<string | null>(null);
  terminalProject.current = visible && loaded ? project ?? UNFILED : null;
  async function openTerminal(shell?: ShellOption) {
    const target = terminalProject.current;
    if (!target) return;
    try {
      const cwd = await chatModeRequest(folder, { kind: "projectDirectory", project: target });
      if (terminalProject.current === target) tools.openTerminal({ cwd, title: shell?.label ?? "Terminal", shell: shell?.id });
    } catch (caught) {
      if (terminalProject.current === target) fail(caught);
    }
  }

  async function openFile(name?: string, target = project) {
    if (!target) return;
    activateProject(target);
    const project = target;
    const doc = documentsRef.current[project];
    if (name && doc?.name === name) return;
    const sequence = ++readSequence.current;
    const image = name && /\.(png|jpe?g|gif|webp|bmp|avif|ico|heic|heif)$/i.test(name)
      ? await chatModeRequest(folder, { kind: "previewImage", project, name }) : undefined;
    const [text, directory] = name && !image ? await Promise.all([
      chatModeRequest(folder, { kind: "readFile", project, name }),
      chatModeRequest(folder, { kind: "fileDirectory", project, name }),
    ]) : ["", undefined];
    if (sequence !== readSequence.current) return;
    if (doc && doc.text !== doc.original && !await confirm(`Discard unsaved changes to ${doc.name}?`)) return;
    if (sequence !== readSequence.current) return;
    setDocuments(old => {
      const next = { ...old };
      if (name) next[project] = { name, project, text, original: text, image, directory };
      else delete next[project];
      return next;
    });
  }

  async function applyFileEdit(project: string, edit: ChatFileEdit) {
    const open = documentsRef.current[project];
    if (open?.name === edit.path && open.text !== open.original) {
      throw new Error("Save or discard your editor changes before applying the proposal.");
    }
    await chatModeRequest(folder, { kind: "saveFile", project, name: edit.path, original: edit.original, text: edit.text });
    setDocuments(current => {
      const doc = current[project];
      if (doc?.name !== edit.path || doc.text !== doc.original || doc.original !== edit.original) return current;
      return { ...current, [project]: { ...doc, original: edit.text, text: edit.text } };
    });
  }

  async function submit() {
    if (!action || working) return;
    setWorking(true);
    setError("");
    const title = name.trim();
    try {
      if (action.kind === "createProject" || action.kind === "renameProject") {
        const list = await chatModeRequest(folder, action.kind === "createProject"
          ? { kind: "createProject", name: title } : { ...action, name: title });
        setProjects(list);
        if (action.kind === "createProject") set(s => selectChat(s, list[list.length - 1].id));
      } else if (action.kind === "createFile") {
        await chatModeRequest(folder, { kind: "createFile", project: action.project, name: title });
        await openFile(title, action.project);
      } else if ("id" in action) {
        const matchesId = (t: ChatModeTab) => (t.id ?? "draft-" + t.key) === action.id;
        const tab = state.tabs.find(matchesId);
        const local = action.id.startsWith("draft-");
        if (action.kind === "delete") {
          if (tab && busy.has(tab.key)) throw new Error("Stop the reply before deleting this conversation.");
          if (!local) await aiChatDelete(action.id, folder);
          set(s => {
            const open = s.tabs.find(matchesId);
            const next = open ? closeChat(s, open.key, false) : s;
            return { ...next, closedDrafts: next.closedDrafts?.filter(t => !matchesId(t)) };
          });
        } else if (local) {
          const rename = (t: ChatModeTab) => matchesId(t) ? { ...t, draftTitle: title } : t;
          set(s => ({ ...s, tabs: s.tabs.map(rename), closedDrafts: s.closedDrafts?.map(rename) }));
        } else {
          const conversation = await aiChatRename(action.id, title, folder);
          if (tab) sessions.current.get(tab.key)?.useAiChat.setState({ conversation });
        }
      }
      act(undefined);
      refresh(n => n + 1);
    } catch (e) { fail(e); }
    finally { setWorking(false); }
  }

  const ready = active && current && current === sessions.current.get(active.key);
  useLayoutEffect(() => {
    if (!pendingAttachment || !ready || project !== pendingAttachment.project) return;
    current.useAiChat.getState().addAttachment({ path: pendingAttachment.path, folder: false, selection: null });
    queueAttachment(undefined);
  }, [pendingAttachment, ready, project, current]);

  function insertSkill(command: string) {
    if (!current || !active) return;
    current.useAiChat.setState(s => ({
      draft: s.draft + (s.draft && !/\s$/.test(s.draft) ? " " : "") + "/" + command + " ",
      draftNonce: s.draftNonce + 1,
    }));
    if (window.innerWidth < 1280) showTool(null);
    requestAnimationFrame(() => document.getElementById(`mode-${active.key}-ai-chat-input`)?.focus());
  }

  return <main id="chat-managed-workspace" className={visible ? "relative flex min-h-0 flex-1" : "hidden"} inert={!visible}>
    {sidebar && <>
      <ChatModeSidebar visible={visible} projects={projects} history={rows} active={active} state={state}
        query={query} search={setQuery} matches={matches}
        files={files} file={doc?.name}
        act={begin} newChat={newChat}
        select={(id, chat) => { tools.select(null); setQuery(""); set(s => selectChat(s, id, chat)); }}
        toggle={id => set(s => ({ ...s, collapsed: s.collapsed.includes(id) ? s.collapsed.filter(p => p !== id) : [...s.collapsed, id] }))}
        toggleGroup={(id, group) => set(s => toggleChatGroup(s, id, group))}
        open={(id, name) => void openFile(name, id).catch(fail)}
        attach={(id, path) => { activateProject(id); queueAttachment({ project: id, path }); }} />
      <Splitter id="chat-sidebar-resize" orientation="vertical" size={state.sidebar} min={164} max={420}
        label="Resize chat sidebar" onResize={sidebar => set(s => ({ ...s, sidebar }))} />
    </>}
    <div id="chat-content" className="flex min-w-0 flex-1 flex-col">
      <div id="chat-navigation" className="flex shrink-0 bg-chrome">
        <button id="chat-toggle-sidebar" aria-label="Toggle sidebar" aria-expanded={sidebar} className="border-b border-zinc-800 px-3 text-zinc-400 hover:text-white" onClick={() => showSidebar(v => !v)}><PanelLeft id="chat-toggle-icon" size={16} /></button>
        <div id="chat-tab-area" className="min-w-0 flex-1">
          <ChatModeTabs state={state} titles={titles} busy={busy} create={() => newChat(project)}
            tools={tools} actions={{ canRun: !!doc?.directory && !doc.image, canOpenTerminal: loaded,
              run: () => fileEditor.current?.run(), openBrowser: tools.openBrowser, openTerminal: shell => void openTerminal(shell) }}
            activate={active => { tools.select(null); set(s => ({ ...s, active })); }} close={key => void close(key)} />
        </div>
      </div>
      <div id="chat-reading-area" className="flex min-h-0 flex-1">
        <div id="chat-column" className={tools.active ? "hidden" : "mx-auto flex min-w-0 max-w-4xl flex-1 flex-col px-1 pb-3 sm:px-4"}
          data-bubbles={state.appearance?.bubbles}
          style={state.appearance && { maxWidth: state.appearance.width, "--chat-text-size": state.appearance.size + "px",
            "--chat-line-height": state.appearance.spacing } as React.CSSProperties}>
          {!loaded ? <p id="chat-loading" className="m-auto text-sm text-zinc-400">Opening Chat Mode…</p>
            : !active ? <div id="chat-start" className="m-auto text-center">
              <h1 id="chat-start-title" className="text-xl font-semibold">Start a conversation</h1>
              <button id="chat-first-chat" className="rounded-md bg-sky-600 px-4 py-2 text-sm hover:bg-sky-500" onClick={() => newChat()}>New chat</button>
            </div> : ready && <ChatResources.Provider value={{ skills, files: files[active.project] ?? [], imported: () => refresh(n => n + 1) }}>
              <Conversation key={active.key} folder={folder} tab={active} session={current}
              visible={visible && !tools.active} settings={() => showTool("models")}
              apply={edit => applyFileEdit(active.project, edit)} error={setError} />
            </ChatResources.Provider>}
        </div>
        <ChatToolTabs tools={tools} visible={visible} error={setError} />
        {doc && <>
          <Splitter id="chat-editor-resize" label="Resize file editor" orientation="vertical" size={state.editor} min={180} max={1100}
            invert onResize={editor => set(s => ({ ...s, editor }))} />
          <ChatModeEditor key={doc.project + doc.name} ref={fileEditor} folder={folder} doc={doc} width={state.editor} visible={visible}
            close={() => void openFile().catch(fail)} error={setError} onRun={tools.openTerminal} />
        </>}
      </div>
    </div>
    {visible && <ChatModeRail tool={tool} width={state.toolsWidth ?? CHAT_TOOLS_WIDTH.default}
      appearance={state.appearance} changeAppearance={appearance => set(s => ({ ...s, appearance }))}
      resize={toolsWidth => set(s => ({ ...s, toolsWidth }))} show={next => {
      if (tool === "models") void current?.useAiChat.getState().refresh();
      if (next === "skills") reloadSkills(n => n + 1);
      showTool(next);
    }} skills={skills} refresh={() => reloadSkills(n => n + 1)} insert={ready ? insertSkill : undefined} />}
    {action && <div id="chat-modal" className="absolute inset-0 z-20 grid place-items-center bg-black/60">
      <form id="chat-form" className="w-80 rounded-lg border border-zinc-700 bg-zinc-900 p-4 text-sm shadow-xl"
        onKeyDown={e => { if (e.key === "Escape" && !working) act(undefined); }}
        onSubmit={e => { e.preventDefault(); void submit(); }}>
        <label id="chat-action-label" htmlFor="chat-name" className="font-medium">{labels[action.kind]}</label>
        {action.kind === "delete" ? <p id="chat-delete-confirm" className="mt-3 break-words">Delete “{name}” and its drafts?</p>
          : <input id="chat-name" autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} className="mt-3 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5" />}
        <div id="chat-form-actions" className="mt-4 flex justify-end gap-3">
          <button id="chat-cancel" disabled={working} type="button" onClick={() => act(undefined)}>Cancel</button>
          <button id="chat-confirm" type="submit" disabled={working || (!name.trim() && action.kind !== "delete")} className="rounded bg-sky-700 px-3 py-1.5 disabled:opacity-50">{action.kind === "delete" ? "Delete" : "Save"}</button>
        </div>
      </form>
    </div>}
    {error && <div id="chat-mode-error" role="alert" className="absolute inset-x-4 bottom-3 z-30 flex items-center justify-between rounded border border-red-900 bg-zinc-900 p-3 text-xs text-red-300">
      {error}
      {!loaded && <button id="chat-retry" onClick={() => { setError(""); setRetry(v => v + 1); }}>Retry</button>}
      <button id="chat-error-close" aria-label="Dismiss" onClick={() => setError("")}><X id="chat-dismiss-icon" size={14} /></button>
    </div>}
  </main>;
}
