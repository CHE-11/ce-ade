import { startupState } from "@/lib/window-state";
import { secondaryWindow } from "@/lib/workspace-state";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { activeTabOf, dirtyPaths, useEditor } from "@/lib/stores/editor";
import { useProjects } from "@/lib/stores/projects";
import { filePath, sameProject } from "@/lib/paths";
import { projectFileReference } from "@/lib/api-chat-project-files";
import { toolIsShowing, useLayout } from "@/lib/stores/layout";
import { closeTabsGuarded } from "@/lib/editor-actions";
import { closeAgentFile } from "@/lib/standalone";
import { ChatWorkspaceContext, LOCAL_CHAT, openLocalChat } from "./ChatWorkspaceContext";
import type { AiChatSummary, ChatFileEdit, ChatModeState, ChatModeTab, ChatProject } from "../../../../types/git";
import { chatModeRequest } from "@/lib/git-client";
import { aiChatDelete, aiChatList, aiChatLoad, aiChatRename, listenChatModeChanged } from "@/lib/chat-client";
import type { Workspace } from "@/lib/use-git-ui";
import { UNFILED, chatRows, closeChat, openBlankChat, restoreTabs, selectChat, type ChatRow, chatAttachment } from "@/lib/stores/chat-mode";
import { createChatSession } from "@/lib/stores/ai-chat";
import { chatLibrary, type Skill } from "@/lib/stores/skills";
import { ChatModeFiles, useChatFiles } from "./ChatModeFiles";
import { ChatModeEditor, ChatModeRunner } from "./ChatModeEditor";
import { ChatModePanel } from "./Conversation/ChatModePanel";
import { ChatModeResources, ChatModeSession } from "./Conversation/ChatModeSession";
import { useNewChat } from "./useNewChat";
import { useChatArena } from "./useChatArena";
import { usePublishChatQuestions } from "./useChatQuestions";
import type { Action, ApiHistoryProps } from "./useApiHistory";
import { readHistoryNamesOnly } from "@/lib/agent-history-search";
import { ChatModeLocalWorkspace } from "./ChatModeLocalWorkspace";
import { ChatModeEditReview } from "./ChatModeEditReview";

type Props = { folder: string; visible: boolean };
type LayoutProps = {
  onShowChat?: () => void;
  explorerChat?: import("@/lib/explorer-selection").ExplorerChat;
  workspace: Workspace;
  visible: boolean;
  folder?: string;
  localRoot?: string;
  localFileScope?: string;
  localPath?: string;
  children: React.ReactNode;
  settings: () => void;
};
type Session = ReturnType<typeof createChatSession>;
const labels = { rename: "Rename chat", delete: "Delete chat" };

function Conversation({ folder, tab, session, visible, settings, apply, error, focusOnReady, onRunArena }: Props & {
  onRunArena: () => void;
  focusOnReady?: () => void;
  tab: ChatModeTab; session: Session; settings: () => void; apply: (edit: ChatFileEdit) => Promise<void>; error: (message: string) => void;
}) {
  const { useAiChat } = session;
  useLayoutEffect(() => {
    const chat = useAiChat.getState();
    if (tab.id && !chat.conversation && !chat.openingId) void chat.openConversation(tab.id);
  }, [tab.id, useAiChat]);
  return <ChatModeSession.Provider value={session}>
    <ChatModePanel onRunArena={onRunArena} project={tab.project} instance={`mode-${tab.key}`} visible={visible && folder === session.chatFolder} onOpenSettings={settings} focusOnReady={focusOnReady} />
    <ChatModeEditReview apply={apply} error={error} />
  </ChatModeSession.Provider>;
}

function LocalHost({ node }: { node: HTMLDivElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    slot.current?.appendChild(node);
    return () => node.remove();
  }, [node]);
  return <div id="chat-local-host" ref={slot} className="flex min-h-0 min-w-0 flex-1" />;
}

export function ChatWorkspace({ explorerChat, onShowChat, visible: agentVisible, folder = "", workspace,
  localRoot, localFileScope, localPath, settings, children }: LayoutProps) {
  const local = Boolean(localRoot || localFileScope || explorerChat);
  // File-scoped chats own unsaved local buffers. Keep them alive when their editor host moves or closes.
  const [localNode] = useState(() => {
    const node = document.createElement("div");
    node.id = "chat-local-container";
    node.className = "flex min-h-0 min-w-0 flex-1";
    return node;
  });
  const historyDock = useLayout(s => !s.zen && (toolIsShowing(s.left, "history") || toolIsShowing(s.right, "history") ||
    (s.bottomOpen && !s.bottomCollapsed && s.bottomTab === "history")));
  const historyTab = useEditor(s => s.groups.some(group => {
    const tab = group.active && s.tabs[group.active];
    return tab && tab.kind === "view" && tab.tool === "history";
  }));
  const panelOpen = historyDock || historyTab;
  const focused = useEditor(s => {
    const tab = activeTabOf(s);
    return tab?.kind === "apiChat" ? tab.key : undefined;
  });
  const shown = useEditor(useShallow(s => s.groups.flatMap(group => {
    const tab = group.active && s.tabs[group.active];
    return tab && tab.kind === "apiChat" ? [tab.key] : [];
  })));
  const open = useEditor(useShallow(s => s.groups.flatMap(group => group.tabs.flatMap(id => {
    const tab = s.tabs[id];
    return tab?.kind === "apiChat" ? [tab.key] : [];
  }))));
  const visible = Boolean(folder && agentVisible && (panelOpen || shown.some(key => key !== LOCAL_CHAT)));
  const [started, start] = useState(false);
  useEffect(() => { if (visible) start(true); }, [visible]);
  const [projects, setProjects] = useState<ChatProject[]>([]);
  const [state, set] = useState<ChatModeState>(() => restoreTabs([]));
  const [loadedFolder, setLoadedFolder] = useState<string>();
  const loaded = !!folder && loadedFolder === folder;
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [action, act] = useState<Action>();
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [sidebar, showSidebar] = useState<"chats" | "files">("chats");
  useEffect(() => { if (!panelOpen) showSidebar("chats"); }, [panelOpen]);
  const documents = useChatFiles(folder, visible, { active: focused ?? null, select: openDocument, close }, setError);
  const latestDocs = useRef(documents);
  latestDocs.current = documents;
  function openDocument(key: string) {
    closeAgentFile();
    useEditor.getState().openApiChat(key, "Chat file", () => {
      const files = latestDocs.current;
      const doc = files.docs.find(item => item.id === key);
      if (!doc) return true;
      return files.close(key);
    });
  }
  const [history, setHistory] = useState<Record<string, AiChatSummary[]>>({});
  const [query, setQuery] = useState("");
  const [namesOnly, setNamesOnly] = useState(readHistoryNamesOnly);
  const [matches, setMatches] = useState<{ search: string; ids: string[] }>();
  const search = query.trim().toLowerCase();
  const [files, setFiles] = useState<Record<string, string[]>>({});
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(new Set<string>());
  useEffect(() => {
    const check = (event: Event) => {
      if (busy.size && !(event as CustomEvent).detail.exiting) event.preventDefault();
      if (secondaryWindow() && state.tabs.some(tab => tab.draft || tab.attachments.length)) {
        (event as CustomEvent<{ dirty: boolean }>).detail.dirty = true;
      }
    };
    window.addEventListener("check-window-close", check);
    return () => window.removeEventListener("check-window-close", check);
  }, [busy, state.tabs]);
  const sessions = useRef(new Map<string, Session>());
  const writes = useRef(Promise.resolve());
  const pendingNewChat = useRef<{ group?: string } | null>(null);
  const markPendingRef = useRef<((key: string | undefined) => void) | null>(null);
  const active = state.tabs.find(t => t.key === focused);
  const current = focused ? sessions.current.get(focused) : undefined;
  const visibleProjects = JSON.stringify([...new Set(state.tabs.filter(t => shown.includes(t.key)).map(t => t.project))]);
  const fail = (e: unknown) => setError(String(e));

  // App Config can change while Agent stays mounted. Retire the old chat tabs before
  // restoring the next folder and never persist a previous folder's layout into it.
  useLayoutEffect(() => {
    if (!loadedFolder || loadedFolder === folder) return;
    const editor = useEditor.getState();
    const ids = Object.values(editor.tabs).filter(tab => tab.kind === "apiChat" && tab.key !== LOCAL_CHAT).map(tab => tab.id);
    if (ids.length) editor.closeTabs(ids);
    sessions.current.clear();
    pendingNewChat.current = null;
    setLoadedFolder(undefined);
    set(restoreTabs([]));
    setBusy(new Set());
    setHistory({});
    setFiles({});
    setProjects([]);
    setQuery("");
    setError("");
    act(undefined);
  }, [folder, loadedFolder]);

  useEffect(() => {
    if (!started || !folder) return;
    let stale = false;
    void chatModeRequest(folder, { kind: "open" }).then(({ projects, state: saved }) => {
      if (stale) return;
      setProjects(projects);
      const restored = restoreTabs([UNFILED, ...projects.map(p => p.id)], startupState(secondaryWindow(), saved));
      const pending = pendingNewChat.current;
      pendingNewChat.current = null;
      if (pending) {
        const next = openBlankChat(restored, UNFILED, sessions.current);
        set(next);
        setLoadedFolder(folder);
        markPendingRef.current?.(next.active);
        activate(next.active, undefined, pending.group);
        return;
      }
      set(restored);
      setLoadedFolder(folder);
    }).catch(e => { if (!stale) fail(e); });
    return () => { stale = true; };
  }, [folder, retry, started]);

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
    if (!loaded) return;
    for (const project of JSON.parse(visibleProjects) as string[]) {
      void chatModeRequest(folder, { kind: "files", project })
        .then(names => { if (!stale) setFiles(old => ({ ...old, [project]: names })); })
        .catch(e => { if (!stale) fail(e); });
    }
    return () => { stale = true; };
  }, [folder, visibleProjects, loaded, revision, visible]);

  useEffect(() => {
    if (!visible) return;
    let stale = false;
    void chatLibrary().then(list => { if (!stale) setSkills(list); })
      .catch(e => { if (!stale) fail(e); });
    return () => { stale = true; };
  }, [visible, panelOpen]);

  // Only visited tabs need a store. A single native pump routes completions by turn ID.
  const tabKeys = state.tabs.map(t => t.key).join(",");
  useLayoutEffect(() => {
    if (!loaded) return;
    let created = false;
    for (const tab of state.tabs) {
      if (sessions.current.has(tab.key) || !shown.includes(tab.key)) continue;
      const session = createChatSession(folder, false, documents.openDraft);
      session.useAiChat.setState({ project: tab.project, draft: tab.draft, attachments: tab.attachments, tabOptions: tab.options ?? {} });
      sessions.current.set(tab.key, session);
      created = true;
    }
    if (created) set(old => ({ ...old }));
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
        const draftChanged = next.draft !== prev.draft || next.attachments !== prev.attachments;
        const optionsChanged = next.tabOptions !== prev.tabOptions;
        const id = next.conversation?.id;
        if (draftChanged || optionsChanged || (id && id !== prev.conversation?.id)) {
          const editedAt = draftChanged ? Date.now() : undefined;
          set(old => {
            const tab = old.tabs.find(t => t.key === key);
            if (!tab || (!draftChanged && !optionsChanged && id === tab.id)) return old;
            const updated = { ...tab, options: next.tabOptions, id: id ?? tab.id, draft: next.draft, attachments: next.attachments,
              editedAt: editedAt ?? tab.editedAt };
            return { ...old, tabs: old.tabs.map(t => t === tab ? updated : t) };
          });
        }
      }));
    }
    return () => stops.forEach(stop => stop());
  }, [folder, tabKeys, loaded, shown]);
  function editorTab(key: string) {
    return Object.values(useEditor.getState().tabs).find(tab => tab.kind === "apiChat" && tab.key === key);
  }
  function close(key: string) {
    const tab = editorTab(key);
    if (tab) useEditor.getState().closeTabs([tab.id]);
  }
  function canCloseChat(key: string) {
    const chat = sessions.current.get(key)?.useAiChat.getState();
    if (chat?.importing || (chat && chat.phase !== "idle")) {
      setError(chat.importing ? "Wait for the files to finish importing." : "Stop the reply before closing this tab.");
      return false;
    }
    return true;
  }
  function activate(key: string, replaceKey?: string, group?: string) {
    closeAgentFile();
    useEditor.getState().openApiChat(key, "New API Chat", () => canCloseChat(key), replaceKey, group);
  }
  const previous = useRef(open);
  useLayoutEffect(() => {
    const closed = previous.current.filter(key => !open.includes(key));
    previous.current = open;
    set(s => {
      const next = closed.reduce((current, key) => closeChat(current, key), s);
      return focused && focused !== next.active && next.tabs.some(tab => tab.key === focused)
        ? { ...next, active: focused } : next;
    });
  }, [open, focused]);

  const runArena = useChatArena(state, set, sessions.current, () => {}, documents.openDraft, activate);
  usePublishChatQuestions("managed", state.tabs, sessions.current, onShowChat, activate, history);

  useEffect(() => {
    setMatches(undefined);
    if (!visible || !panelOpen || namesOnly || sidebar !== "chats" || !search) return;
    let stale = false;
    const timer = setTimeout(() => {
      void chatModeRequest(folder, { kind: "searchChats", query: search }).then(ids => {
        if (!stale) setMatches({ search, ids });
      }).catch(e => { if (!stale) { fail(e); setMatches({ search, ids: [] }); } });
    }, 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [folder, search, visible, panelOpen, namesOnly, sidebar, history]);

  const rows = useMemo(() => chatRows(state, history), [state, history]);
  useLayoutEffect(() => {
    const editor = useEditor.getState();
    const titles = new Map(rows.map(chat => [chat.id, chat.title]));
    const updates: typeof editor.tabs = {};
    for (const item of Object.values(editor.tabs)) {
      if (item.kind !== "apiChat" || item.key === LOCAL_CHAT) continue;
      const tab = state.tabs.find(t => t.key === item.key);
      const doc = documents.tabs.find(t => t.id === item.key);
      if (!tab && !doc) continue;
      const title = doc?.title || tab?.arenaLabel || titles.get(tab?.id ?? "draft-" + item.key) ||
        sessions.current.get(item.key)?.useAiChat.getState().conversation?.title || "New API Chat";
      if (item.title !== title) updates[item.id] = { ...item, title };
    }
    if (Object.keys(updates).length) useEditor.setState({ tabs: { ...editor.tabs, ...updates } });
  }, [state.tabs, history, open, documents.docs]);

  const openChats = state.tabs.filter(tab => open.includes(tab.key));
  const { newChat, replaceChat, markPending, focusOnReady } = useNewChat(
    visible && loaded && !!focused && focused !== LOCAL_CHAT && !action, state.active, (replaceKey, group) => {
      if (!folder) return;
      if (!loaded) {
        pendingNewChat.current = { group };
        start(true);
        return;
      }
      if (replaceKey && !canCloseChat(replaceKey)) return;
      setQuery("");
      showSidebar("chats");
      // Only reuse a parked blank when there are no open conversation tabs.
      const next = openChats.length
        ? selectChat(state, UNFILED, undefined, true)
        : openBlankChat(state, UNFILED, sessions.current);
      set(next);
      activate(next.active, replaceKey, group);
      return next.active;
    });
  markPendingRef.current = markPending;

  function select(chats: ChatRow[]) {
    setQuery("");
    let next = state;
    for (const chat of chats) {
      next = selectChat(next, chat.project, chat.id);
      activate(next.active);
    }
    set(next);
  }

  function begin(next: Action) {
    setName(next.name);
    act(next);
  }

  async function applyFileEdit(tab: ChatModeTab, edit: ChatFileEdit) {
    const chat = sessions.current.get(tab.key)?.useAiChat.getState();
    const conversation = chat?.conversation?.id;
    if (!conversation || !chat.editFiles || chat.phase !== "idle" || !chat.fileEdits.includes(edit) ||
        chat.project !== tab.project || conversation !== tab.id) {
      throw new Error("This proposal is no longer active.");
    }
    const reference = projectFileReference(edit.path);
    if (reference) {
      const project = useProjects.getState().projects.find(item => item.id === reference.id && item.localPath);
      if (!project) throw new Error("This attachment's project is not available on this computer.");
      const { project: activeRoot, docs } = useEditor.getState();
      const target = filePath(project.path, reference.relative);
      if (activeRoot && dirtyPaths(docs).some(path => sameProject(filePath(activeRoot, path), target))) {
        throw new Error("Save or discard the file's unsaved changes before applying this proposal.");
      }
    }
    const doc = documents.docs.find(d => "files/" + d.name === edit.path);
    if (doc && (doc.saving || doc.confirmingClose || doc.text !== edit.original)) {
      throw new Error("The open file changed. Reattach it and request a fresh edit.");
    }
    if (doc) {
      doc.cancelAutoSave?.();
      doc.saving = true;
      documents.changed();
    }
    try {
      await chatModeRequest(folder, { kind: "applyEdit", project: tab.project, conversation,
        grant: edit.grant, name: edit.path, original: edit.original, saved: doc?.original, text: edit.text });
      if (!doc) return;
      doc.original = edit.text;
      // Preserve any typing that arrived while the native save was in flight.
      if (doc.text === edit.original) {
        const editor = doc.instance;
        const model = editor?.getModel();
        if (editor && model) {
          editor.pushUndoStop();
          editor.executeEdits("chat.apply", [{ range: model.getFullModelRange(), text: edit.text }]);
          editor.pushUndoStop();
        } else doc.text = edit.text;
      }
    } finally {
      if (doc) {
        doc.saving = false;
        const queued = doc.queuedSave;
        doc.queuedSave = undefined;
        documents.changed();
        queued?.();
      }
    }
  }

  async function submit() {
    if (!action || working) return;
    setWorking(true);
    setError("");
    const title = name.trim();
    if (action.kind === "rename" && title === action.name) {
      act(undefined);
      setWorking(false);
      return;
    }
    try {
      const matchesId = (t: ChatModeTab) => (t.id ?? "draft-" + t.key) === action.id;
      const tab = state.tabs.find(matchesId);
      const local = action.id.startsWith("draft-");
      if (action.kind === "delete") {
        const ids = action.ids ?? [action.id];
        for (const t of state.tabs) {
          if (!ids.includes(t.id ?? "draft-" + t.key)) continue;
          if (busy.has(t.key) || sessions.current.get(t.key)?.useAiChat.getState().importing)
            throw new Error("Stop replies and finish imports before deleting chats.");
        }
        const deleted = new Set<string>();
        try {
          for (const id of ids) {
            if (!id.startsWith("draft-")) await aiChatDelete(id, folder);
            deleted.add(id);
          }
        } finally {
          if (deleted.size) {
            const removed = (t: ChatModeTab) => deleted.has(t.id ?? "draft-" + t.key);
            state.tabs.filter(removed).forEach(tab => close(tab.key));
            set(s => {
              const next = s.tabs.filter(removed).reduce((current, t) => closeChat(current, t.key, false), s);
              return { ...next, closedDrafts: next.closedDrafts?.filter(t => !removed(t)) };
            });
            if (deleted.size < ids.length) {
              act(undefined);
              refresh(n => n + 1);
            }
          }
        }
      } else if (local) {
        const rename = (t: ChatModeTab) => matchesId(t) ? { ...t, draftTitle: title, editedAt: Date.now() } : t;
        set(s => ({ ...s, tabs: s.tabs.map(rename), closedDrafts: s.closedDrafts?.map(rename) }));
      } else {
        const conversation = await aiChatRename(action.id, title, folder);
        if (tab) sessions.current.get(tab.key)?.useAiChat.setState({ conversation });
      }
      act(undefined);
      refresh(n => n + 1);
    } catch (e) { fail(e); }
    finally { setWorking(false); }
  }

  const ready = active && current && current.chatFolder === folder;

  async function attachChat(id: string) {
    if (!ready || !active || id === active.id || id.startsWith("draft-")) return;
    const store = current.useAiChat;
    store.setState(s => ({ importing: s.importing + 1 }));
    try {
      const item = chatAttachment(await aiChatLoad(id, folder));
      if (sessions.current.get(active.key) !== current) return;
      const chat = store.getState();
      if (!chat.attachments.some(a => a.path.startsWith(`chat:${id}/`))) chat.addAttachment(item);
      if (activeTabOf(useEditor.getState())?.id === editorTab(active.key)?.id) {
        document.getElementById(`mode-${active.key}-ai-chat-input`)?.focus();
      }
    } catch (error) {
      store.setState({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      store.setState(s => ({ importing: s.importing - 1 }));
    }
  }

  const loading = <p id="chat-loading" className="m-auto p-3 text-xs text-zinc-400" role="status">
    {folder ? "Loading chats…" : "Settings folder unavailable."}
  </p>;
  const apiHistory: ApiHistoryProps = {
    visible: visible && panelOpen && sidebar === "chats", history: loaded ? rows : [], active,
    state: { ...state, tabs: openChats }, query, search: setQuery, matches: matches?.search === search ? matches.ids : undefined, files: documents.tabs,
    tools: { tabs: [], active: documents.active?.id ?? null, select: openDocument, close: documents.close },
    act: begin, newChat: active ? () => replaceChat(active.key) : newChat, newChatInTab: newChat,
    close: key => {
      const tab = editorTab(key);
      if (tab) void closeTabsGuarded([tab.id]);
    },
    attach: ready ? attachChat : undefined, openMany: select, select: chat => select([chat]),
  };
  const filesView = !loaded ? loading :
    <ChatModeFiles files={documents} workspace={workspace} visible={visible && panelOpen}
      error={setError} terminal={cwd => useEditor.getState().openTerminal(cwd)}
      attach={(path, folder) => {
        if (folder) return setError("Attach individual files. Folders are not shared with chat.");
        if (!ready) return setError("Open a chat before attaching files.");
        current.useAiChat.getState().addAttachment({ path: "files/" + path, folder, selection: null });
      }} />;

  function renderTab(key: string) {
    if (key === LOCAL_CHAT) return <LocalHost node={localNode} />;
    if (!loaded) return loading;
    const doc = documents.docs.find(d => d.id === key);
    if (doc) return <><ChatModeEditor folder={folder} doc={doc} changed={documents.changed} visible={visible}
      suffix={"-" + key} close={() => void documents.close(key)} error={setError} />
      {doc.runner && <ChatModeRunner doc={doc} visible={visible} changed={documents.changed} error={setError} />}</>;
    const tab = state.tabs.find(t => t.key === key);
    const session = sessions.current.get(key);
    if (!tab || !session) return loading;
    return <div id={focused === key ? "chat-column" : "chat-column-" + key} data-chat-column=""
      className="mx-auto flex min-h-0 w-full min-w-0 max-w-4xl flex-1 flex-col px-1 pb-3 sm:px-4"
      data-bubbles={state.appearance?.bubbles}
      style={state.appearance && { maxWidth: state.appearance.width, "--chat-text-size": state.appearance.size + "px",
        "--chat-line-height": state.appearance.spacing } as React.CSSProperties}>
      <ChatModeResources.Provider value={{ skills, filesRoot: documents.root,
        openFiles: documents.docs.map(doc => "files/" + doc.name), files: files[tab.project] ?? [], imported: () => refresh(n => n + 1) }}>
        <Conversation folder={folder} tab={tab} session={session} onRunArena={() => runArena(key)}
          focusOnReady={key === focused ? focusOnReady : undefined} visible={visible} settings={settings}
          apply={edit => applyFileEdit(tab, edit)} error={setError} />
      </ChatModeResources.Provider>
    </div>;
  }

  return <ChatWorkspaceContext.Provider value={{ history: apiHistory, loading: loaded ? null : loading,
    refresh: () => refresh(n => n + 1), namesOnly, setNamesOnly, files: filesView, local, settings, renderTab, newChat,
    showFiles: sidebar === "files", toggleFiles: () => showSidebar(sidebar === "files" ? "chats" : "files") }}>
    {children}
    {local && createPortal(<ChatModeLocalWorkspace focused={focused === LOCAL_CHAT} explorerChat={explorerChat} visible={agentVisible && shown.includes(LOCAL_CHAT)}
      root={localRoot} fileScope={localFileScope} path={localPath} onShowChat={onShowChat && (() => { onShowChat(); openLocalChat(); })} />, localNode)}
    {agentVisible && action && <div id="chat-modal" role="dialog" aria-modal="true" aria-labelledby="chat-action-label" className="absolute inset-0 z-20 grid place-items-center bg-black/60">
      <form id="chat-form" className="w-80 rounded-lg border border-zinc-700 bg-zinc-900 p-4 text-sm shadow-xl"
        onKeyDown={e => {
          if (action.kind === "delete" && e.key === "Enter" && e.repeat) e.preventDefault();
          if (e.key === "Escape" && !working) act(undefined);
        }}
        onSubmit={e => { e.preventDefault(); void submit(); }}>
        <label id="chat-action-label" htmlFor="chat-name" className="font-medium">{action.ids ? "Delete selected chats" : labels[action.kind]}</label>
        {action.kind === "delete" ? <p id="chat-delete-confirm" className="mt-3 break-words"> {action.ids ? "Delete " + action.ids.length + " selected chats and their drafts?" : <>Delete &ldquo;{name}&rdquo; and its drafts?</>}</p>
          : <input id="chat-name" autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} className="mt-3 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5" />}
        <div id="chat-form-actions" className="mt-4 flex justify-end gap-3">
          <button id="chat-cancel" disabled={working} type="button" onClick={() => act(undefined)}>Cancel</button>
          <button id="chat-confirm" type="submit" autoFocus={action.kind === "delete"} aria-keyshortcuts="Enter"
            disabled={working || (!name.trim() && action.kind !== "delete")} className="rounded bg-sky-700 px-3 py-1.5 disabled:opacity-50">{action.kind === "delete" ? "Delete" : "Save"}</button>
        </div>
      </form>
    </div>}
    {agentVisible && error && <div id="chat-mode-error" role="alert" className="absolute inset-x-4 bottom-3 z-30 flex items-center justify-between rounded border border-red-900 bg-zinc-900 p-3 text-xs text-red-300">
      {error}
      {!loaded && <button id="chat-retry" onClick={() => { setError(""); setRetry(v => v + 1); }}>Retry</button>}
      <button id="chat-error-close" aria-label="Dismiss" onClick={() => setError("")}><X id="chat-dismiss-icon" size={14} /></button>
    </div>}
  </ChatWorkspaceContext.Provider>;
}
