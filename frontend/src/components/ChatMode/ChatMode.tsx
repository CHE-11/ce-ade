import { CompanionPanel, useCompanionSession } from "../Panels/CompanionPanel/CompanionPanel";
import { startupState } from "@/lib/window-state";
import { secondaryWindow } from "@/lib/workspace-state";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Files, MessagesSquare, Smartphone, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { AiChatSummary, ChatFileEdit, ChatModeState, ChatModeTab, ChatProject } from "../../../../types/git";
import type { ShellOption } from "../../../../types/workbench";
import { chatModeRequest } from "@/lib/git-client";
import { aiChatDelete, aiChatList, aiChatLoad, aiChatRename, listenChatModeChanged } from "@/lib/chat-client";
import { chatAttachment } from "@/lib/stores/chat-mode";
import { createChatSession } from "@/lib/stores/ai-chat";
import { CHAT_TOOLS_WIDTH, UNFILED, chatRows, closeChat, openBlankChat, reorderChatTabs, restoreTabs, selectChat } from "@/lib/stores/chat-mode";
import { chatLibrary, type Skill } from "@/lib/stores/skills";
import type { AppUpdates, Workspace } from "@/lib/use-git-ui";
import { ChatModeFiles, useChatFiles } from "./ChatModeFiles";
import { ChatModeEditor, ChatModeRunner } from "./ChatModeEditor";
import { ChatModeStatusBar } from "../StatusBar/WorkbenchStatusBar";
import { ChatModeRail, ChatModeSettingsButton, type ChatTool } from "./ChatModeRail";
import { ChatModePanel } from "./Conversation/ChatModePanel";
import { ChatModeResources, ChatModeSession } from "./Conversation/ChatModeSession";
import { Splitter } from "../Splitter";
import { ChatModePanes } from "./ChatModePanes";
import { browserLabel } from "@/lib/browser-address";
import { browserReference } from "@/lib/git-client";
import { blankTab, tabReference } from "@/lib/stores/chat-mode";
import { useNewChat } from "./useNewChat";
import { ChatModeSidebar, type Action } from "./ChatModeSidebar";
import { ChatModeToolTabs, useChatToolTabs } from "./ChatModeToolTabs";
import { ChatModeLocalWorkspace } from "./ChatModeLocalWorkspace";
import { ChatModeEditReview } from "./ChatModeEditReview";

type Props = { folder: string; visible: boolean };
type LayoutProps = {
  explorerChat?: import("@/lib/explorer-selection").ExplorerChat;
  workspace: Workspace;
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
const labels = { rename: "Rename chat", delete: "Delete chat" };

function Conversation({ folder, tab, session, visible, settings, apply, error, focusOnReady }: Props & {
  focusOnReady?: () => void;
  tab: ChatModeTab; session: Session; settings: () => void; apply: (edit: ChatFileEdit) => Promise<void>; error: (message: string) => void;
}) {
  const { useAiChat } = session;
  useLayoutEffect(() => {
    const chat = useAiChat.getState();
    if (tab.id && !chat.conversation && !chat.openingId) void chat.openConversation(tab.id);
  }, [tab.id, useAiChat]);
  return <ChatModeSession.Provider value={session}>
    <ChatModePanel project={tab.project} instance={`mode-${tab.key}`} visible={visible && folder === session.chatFolder} onOpenSettings={settings} focusOnReady={focusOnReady} />
    <ChatModeEditReview apply={apply} error={error} />
  </ChatModeSession.Provider>;
}

export function ChatMode({ explorerChat, visible, folder, workspace, localRoot, localFileScope, localPath, showStatusBar, updates, onOpenEditorSettings }: LayoutProps) {
  const [managedFor, setManagedFor] = useState<typeof explorerChat>();
  const showExplorer = explorerChat && managedFor !== explorerChat;
  const local = Boolean(localRoot || localFileScope || showExplorer);
  const [managedStarted, setManagedStarted] = useState(!local);
  useEffect(() => {
    if (visible && !local) setManagedStarted(true);
  }, [visible, local]);
  return <div id="chat-mode" className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"} inert={!visible}>
    {explorerChat && !localRoot && !localFileScope && folder && (
      <button id="chat-switch-local" type="button" className="self-start px-3 py-1 text-xs text-zinc-400 hover:text-zinc-100"
        onClick={() => setManagedFor(showExplorer ? explorerChat : undefined)}>
        {showExplorer ? "Show managed chats" : "Show local chats"}
      </button>
    )}
    {managedStarted && folder && <ChatModeManagedWorkspace visible={visible && !local} folder={folder} workspace={workspace} />}
    {(localRoot || localFileScope || explorerChat) && <ChatModeLocalWorkspace explorerChat={explorerChat} visible={visible && local} root={localRoot} fileScope={localFileScope} path={localPath} />}
    {!folder && !local && <p id="chat-folder-error" role="alert" className="flex-1">Settings folder unavailable.</p>}
    {visible && showStatusBar && <ChatModeStatusBar updates={updates} onOpenEditorSettings={onOpenEditorSettings} />}
  </div>;
}

function ChatModeManagedWorkspace({ visible, folder, workspace }: Props & { workspace: Workspace }) {
  const [projects, setProjects] = useState<ChatProject[]>([]);
  const [state, set] = useState<ChatModeState>(() => restoreTabs([]));
  const tools = useChatToolTabs();
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [action, act] = useState<Action>();
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [tool, showTool] = useState<ChatTool | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [catalogVersion, reloadSkills] = useState(0);
  const [sidebar, showSidebar] = useState<"chats" | "files" | null>("chats");
  const documents = useChatFiles(folder, visible && sidebar === "files", tools, setError);
  const [history, setHistory] = useState<Record<string, AiChatSummary[]>>({});
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<string[]>();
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
  const active = state.tabs.find(t => t.key === state.active);
  const project = active?.project;
  const [shown, setShown] = useState<string[]>([]);
  const outputReaders = useRef(new Map<string, () => string>());
  const [companionOpen, setCompanionOpen] = useState(false);
  const current = sessions.current.get(state.active);
  useCompanionSession(current, sessions.current);
  useEffect(() => {
    const changed = () => {
      refresh(n => n+1);
      for (const session of sessions.current.values()) {
        const live = session.useAiChat.getState();
        if (live.phase === "idle" && !live.openingId && !live.rewinding && live.conversation) {
          const current = live.conversation;
          void aiChatLoad(current.id, folder).then(conversation => {
            const latest = session.useAiChat.getState();
            if (latest.conversation === current && latest.phase === "idle" && !latest.openingId && !latest.rewinding)
              session.useAiChat.setState({ conversation });
          }).catch(() => undefined);
        }
      }
    };
    window.addEventListener("companion-chat-changed",changed);
    return () => window.removeEventListener("companion-chat-changed",changed);
  }, [folder]);
  const visibleProjects = JSON.stringify([...new Set(state.tabs.filter(t => shown.includes(t.key)).map(t => t.project))]);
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
  }, [visible, catalogVersion]);

  // Only visited tabs need a store. A single native pump routes completions by turn ID.
  const tabKeys = state.tabs.map(t => t.key).join(",");
  useLayoutEffect(() => {
    let created = false;
    for (const tab of state.tabs) {
      if (sessions.current.has(tab.key) || (tab.key !== state.active && !shown.includes(tab.key))) continue;
      const session = createChatSession(folder, false, documents.openDraft);
      session.useAiChat.setState({ project: tab.project, draft: tab.draft, attachments: tab.attachments });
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
        const id = next.conversation?.id;
        if (draftChanged || (id && id !== prev.conversation?.id)) {
          const editedAt = draftChanged ? Date.now() : undefined;
          set(old => {
            const tab = old.tabs.find(t => t.key === key);
            if (!tab || (!draftChanged && id === tab.id)) return old;
            const updated = { ...tab, id: id ?? tab.id, draft: next.draft, attachments: next.attachments,
              editedAt: editedAt ?? tab.editedAt };
            return { ...old, tabs: old.tabs.map(t => t === tab ? updated : t) };
          });
        }
      }));
    }
    return () => stops.forEach(stop => stop());
  }, [folder, tabKeys, state.active, shown]);

  useEffect(() => {
    setMatches(undefined);
    if (!visible || sidebar !== "chats" || !search) return;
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
  for (const chat of rows) titles[chat.id] = chat.title;

  const { newChat, focusOnReady } = useNewChat(visible && loaded && !action, state.active, () => {
    setQuery("");
    const next = openBlankChat(state, UNFILED, sessions.current);
    tools.showNewChat(next);
    set(next);
    return next.active;
  });

  function begin(next: Action) {
    setName(next.name);
    act(next);
  }

  function close(key: string) {
    if (sessions.current.get(key)?.useAiChat.getState().importing) return setError("Wait for the files to finish importing.");
    if (busy.has(key)) return setError("Stop the reply before closing this tab.");
    set(s => closeChat(s, key));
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

  async function applyFileEdit(tab: ChatModeTab, edit: ChatFileEdit) {
    const chat = sessions.current.get(tab.key)?.useAiChat.getState();
    const conversation = chat?.conversation?.id;
    if (!conversation || !chat.editFiles || chat.phase !== "idle" || !chat.fileEdits.includes(edit) ||
        chat.project !== tab.project || conversation !== tab.id) {
      throw new Error("This proposal is no longer active.");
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

  const ready = active && current && current === sessions.current.get(active.key);

  async function attachChat(id: string) {
    if (!ready || !active || id === active.id || id.startsWith("draft-")) return;
    const store = current.useAiChat;
    store.setState(s => ({ importing: s.importing + 1 }));
    try {
      const item = chatAttachment(await aiChatLoad(id, folder));
      if (sessions.current.get(active.key) !== current) return;
      const chat = store.getState();
      if (!chat.attachments.some(a => a.path.startsWith(`chat:${id}/`))) chat.addAttachment(item);
      document.getElementById(`mode-${active.key}-ai-chat-input`)?.focus();
    } catch (error) {
      store.setState({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      store.setState(s => ({ importing: s.importing - 1 }));
    }
  }

  async function attachTabs(keys: string[], target: string) {
    const session = sessions.current.get(target);
    if (!session) return;
    const store = session.useAiChat;
    store.setState(s => ({ importing: s.importing + 1 }));
    try {
      for (const key of keys) {
        if (key === target) continue;
        const tab = state.tabs.find(t => t.key === key);
        const tool = tools.tabs.find(t => t.id === key);
        const doc = documents.docs.find(d => "file-" + encodeURIComponent(d.name) === key);
        try {
          let item;
          if (doc) {
            item = { path: "files/" + doc.name, folder: false, selection: null };
          } else if (tab?.id) {
            item = chatAttachment(await aiChatLoad(tab.id, folder));
          } else if (tab) {
            item = tabReference(key, "Draft · " + (titles["draft-" + key] || "New chat"),
              sessions.current.get(key)?.useAiChat.getState().draft ?? tab.draft);
          } else if (tool?.kind === "terminal") {
            item = tabReference(key, "Terminal · " + tool.title, outputReaders.current.get(key)?.() ?? "");
          } else if (tool?.kind === "browser") {
            if (!tool.url) throw new Error("Open a page before attaching this browser tab.");
            const page = await browserReference(browserLabel(tool.key), tool.url);
            item = tabReference(key, "Page · " + (tool.title || tool.url), page.url + "\n\n" + page.text);
          } else continue;
          if (sessions.current.get(target) !== session) return;
          store.getState().addAttachment(item);
        } catch (error) {
          store.setState({ error: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally {
      store.setState(s => ({ importing: s.importing - 1 }));
    }
  }

  function insertSkill(command: string) {
    if (!current || !active) return;
    tools.select(null);
    current.useAiChat.setState(s => ({
      draft: s.draft + (s.draft && !/\s$/.test(s.draft) ? " " : "") + "/" + command + " ",
      draftNonce: s.draftNonce + 1,
    }));
    if (window.innerWidth < 1280) showTool(null);
    requestAnimationFrame(() => document.getElementById(`mode-${active.key}-ai-chat-input`)?.focus());
  }

  const skillsOpen = tool === "skills";
  const selected = companionOpen ? null : skillsOpen ? "skills" : sidebar;
  return <main id="chat-managed-workspace" className={visible ? "relative flex min-h-0 flex-1" : "hidden"} inert={!visible}>
    <nav id="chat-left-rail" aria-label="Chat navigation" className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-zinc-800 bg-chrome py-1">
      {([
        ["chats", "Chats", MessagesSquare, "chat-toggle-sidebar", "chat-sidebar"],
        ["files", "Files", Files, "chat-toggle-files", "chat-mode-files"],
        ["skills", "Skills", BookOpen, "chat-tool-skills", "chat-tools"],
      ] as const).map(([panel, title, Icon, id, controls]) =>
        <button id={id} key={panel} title={title} aria-label={title} aria-expanded={selected === panel}
          aria-controls={selected === panel ? controls : undefined} onClick={() => {
            setCompanionOpen(false);
            if (panel === "skills") {
              if (!skillsOpen) reloadSkills(n => n + 1);
              if (tool === "models") void current?.useAiChat.getState().refresh();
              showTool(skillsOpen ? null : "skills");
            } else {
              if (skillsOpen) showTool(null);
              showSidebar(selected === panel ? null : panel);
            }
          }}
          className={cn("rounded-md p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white", selected === panel && "bg-zinc-800 text-sky-300")}>
          <Icon id={panel === "chats" ? "chat-toggle-icon" : `chat-${panel}-icon`} size={18} />
        </button>)}
      <button id="chat-toggle-companion" title="Companion" aria-label="Companion" aria-expanded={companionOpen}
        className={cn("mt-auto rounded-md p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white", companionOpen && "bg-zinc-800 text-sky-300")}
        onClick={() => {
          if (skillsOpen) showTool(null);
          setCompanionOpen(!companionOpen);
        }}>
        <Smartphone id="chat-companion-icon" size={18} />
      </button>
      {visible && <ChatModeSettingsButton />}
    </nav>
    {companionOpen && <aside id="chat-companion" className="flex w-72 max-w-[65%] flex-col border-r border-zinc-800 bg-chrome">
      {current ? <CompanionPanel mode={current} /> : <p id="chat-companion-empty" className="p-3">Open a chat first.</p>}
    </aside>}
    {visible && skillsOpen && <ChatModeRail tool="skills" width={state.toolsWidth ?? CHAT_TOOLS_WIDTH.default}
      resize={toolsWidth => set(s => ({ ...s, toolsWidth }))} show={showTool}
      skills={skills} refresh={() => reloadSkills(n => n + 1)} insert={ready ? insertSkill : undefined} />}
    {!skillsOpen && !companionOpen && sidebar && <>
      {sidebar === "files" ? <ChatModeFiles files={documents} workspace={workspace} width={state.sidebar} visible={visible}
        error={setError} terminal={cwd => tools.openTerminal({ cwd, title: "Terminal" })}
        attach={(path, folder) => {
          if (folder) return setError("Attach individual files. Folders are not shared with chat.");
          if (!ready) return setError("Open a chat before attaching files.");
          current.useAiChat.getState().addAttachment({ path: "files/" + path, folder, selection: null });
          tools.select(null);
        }} /> : <ChatModeSidebar key={folder} visible={visible} history={rows} active={tools.active ? undefined : active} state={state}
        query={query} search={setQuery} matches={matches}
        files={documents.tabs} tools={{ ...tools, close: documents.close }}
        act={begin} newChat={newChat} close={close} attach={ready && !tools.active ? attachChat : undefined}
        openMany={chats => {
          tools.select(null);
          setQuery("");
          set(s => chats.reduce((next, chat) => selectChat(next, chat.project, chat.id), s));
        }}
        select={chat => { tools.select(null); setQuery(""); set(s => selectChat(s, chat.project, chat.id)); }} />}
      <Splitter id="chat-sidebar-resize" orientation="vertical" size={state.sidebar} min={164} max={420}
        label="Resize chat sidebar" onResize={sidebar => set(s => ({ ...s, sidebar }))} />
    </>}
    <ChatModePanes state={state} titles={titles} busy={busy} create={newChat} onShown={setShown}
      blank={() => {
        const tab = blankTab(UNFILED);
        set(s => ({ ...s, tabs: [...s.tabs, tab] }));
        return tab.key;
      }}
      attach={attachTabs}
      reorder={order => { tools.reorder(order); set(s => reorderChatTabs(s, order)); }}
      files={documents.tabs} tools={{ ...tools, close: documents.close }}
      actions={{ canOpenTerminal: loaded, openBrowser: tools.openBrowser, openTerminal: shell => void openTerminal(shell) }}
      activate={active => { tools.select(null); set(s => ({ ...s, active })); }} close={close}
      content={(key, displayed, primary) => {
        const tool = tools.tabs.find(t => t.id === key);
        if (tool) return <ChatModeToolTabs tools={{ ...tools, tabs: [tool], active: key }} visible={visible && displayed}
          outputReaders={outputReaders.current} error={setError} />;
        const doc = documents.docs.find(d => "file-" + encodeURIComponent(d.name) === key);
        if (doc) return <div id={"chat-file-pane-" + key} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {displayed && <ChatModeEditor folder={folder} doc={doc} changed={documents.changed} visible={visible}
            suffix={primary ? "" : "-" + key} close={() => void documents.close(key)} error={setError} />}
          {doc.runner && <ChatModeRunner doc={doc} visible={visible && displayed} changed={documents.changed} error={setError} />}
        </div>;
        const tab = state.tabs.find(t => t.key === key);
        if (!displayed || !tab) return null;
        const session = sessions.current.get(key);
        return <div id={primary ? "chat-column" : "chat-column-" + key} data-chat-column=""
          className="mx-auto flex min-w-0 max-w-4xl flex-1 flex-col px-1 pb-3 sm:px-4"
          data-bubbles={state.appearance?.bubbles}
          style={state.appearance && { maxWidth: state.appearance.width, "--chat-text-size": state.appearance.size + "px",
            "--chat-line-height": state.appearance.spacing } as React.CSSProperties}>
          {!loaded ? <p id="chat-loading" className="m-auto text-sm text-zinc-400">Opening Chat Mode…</p>
            : session && <ChatModeResources.Provider value={{ skills, filesRoot: documents.root, files: files[tab.project] ?? [], imported: () => refresh(n => n + 1) }}>
              <Conversation folder={folder} tab={tab} session={session} focusOnReady={key === state.active ? focusOnReady : undefined}
                visible={visible} settings={() => showTool("models")}
                apply={edit => applyFileEdit(tab, edit)} error={setError} />
            </ChatModeResources.Provider>}
        </div>;
      }} />
    {visible && tool === "models" && <ChatModeRail local tool={tool} width={state.toolsWidth ?? CHAT_TOOLS_WIDTH.default}
      resize={toolsWidth => set(s => ({ ...s, toolsWidth }))} show={next => {
        void current?.useAiChat.getState().refresh();
        showTool(next);
      }} />}
    {action && <div id="chat-modal" className="absolute inset-0 z-20 grid place-items-center bg-black/60">
      <form id="chat-form" className="w-80 rounded-lg border border-zinc-700 bg-zinc-900 p-4 text-sm shadow-xl"
        onKeyDown={e => { if (e.key === "Escape" && !working) act(undefined); }}
        onSubmit={e => { e.preventDefault(); void submit(); }}>
        <label id="chat-action-label" htmlFor="chat-name" className="font-medium">{action.ids ? "Delete selected chats" : labels[action.kind]}</label>
        {action.kind === "delete" ? <p id="chat-delete-confirm" className="mt-3 break-words"> {action.ids ? "Delete " + action.ids.length + " selected chats and their drafts?" : <>Delete &ldquo;{name}&rdquo; and its drafts?</>}</p>
          : <input id="chat-name" autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} className="mt-3 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5" />}
        <div id="chat-form-actions" className="mt-4 flex justify-end gap-3">
          <button id="chat-cancel" autoFocus={action.kind === "delete"} disabled={working} type="button" onClick={() => act(undefined)}>Cancel</button>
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
