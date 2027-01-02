import { Combobox } from "../../Combobox";
import { RemoteChanges } from "./RemoteChanges";
import { EditorTabs } from "../../Editor/EditorTabs";
import { draftsOf, hostArchive, hostChatTitle, hostTurnRecord, markHostSeen, selections, useHostProjects, type HostProjects, type OpenChat } from "../ProjectsPanel/host-projects";
import { chatStatus } from "@/lib/agent-activity";
import { useLayout } from "@/lib/stores/layout";
import { useKeybindings } from "@/lib/commands";
import { shortcutBinding, shortcutLabel } from "@/lib/shortcuts";
import { useSettings } from "@/lib/stores/settings";
import type { SessionState } from "@/lib/stores/agents";
import { remoteTranscript } from "@/lib/connect/remote-transcript";
import { hostTurn, useHostOptions, type FirstTurn, type HostSettings as Settings } from "@/lib/connect/host-composer";
import { ChatComputer } from "../../Agent/ChatComputer";
import type { AgentPreset, ThinkingMode } from "../../../../../types/git";
import { AgentChat, HostProviderPicker } from "../../Agent/AgentChat";
import { ComposerQuotas, useQuotas, warnOnSend } from "../../Agent/ComposerQuotas";
import { isComposerSubmit } from "../../Agent/AgentComposer";
import { useComposerMentionItems, type MentionItem } from "../../Agent/AgentComposerSuggestions";
import { mentionFilter, mentionSpans, parseMention, type ParsedMention } from "@/lib/agent-mentions";
import { slashCommands } from "@/lib/agent-slash";
import { useSkills } from "@/lib/stores/skills";
import { readSkillBody } from "@/lib/workbench-client";
import type { MentionHit } from "../../../../../types/workbench";
import { MENTION_LIMIT } from "@/lib/use-mention-search";
import { pickedLibrarySkills, remainingSkills, remoteMentionHits, remotePrompt, type RemoteDraft } from "@/lib/connect/remote-mentions";
import type { ComposerInputHandle } from "../../Agent/ComposerInput";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Files, Folder, FolderTree, GitBranch, MessageSquarePlus, Paperclip, RefreshCw, SquareTerminal, TextSearch, TreePine } from "lucide-react";
import type { ConnectDevice } from "../../../../../types/git";
import { useAgentRuns, useFollowAgentRuns } from "@/lib/connect/runs";
import { useFollowAgentFiles } from "@/lib/connect/agent-files";
import { hostPresetProblem, hostProviders, presetMode } from "@/lib/connect/host-presets";
import { addPictures, clearPictures, movePictures, PICTURE_TYPES, removePicture, usePictures } from "@/lib/connect/pictures";
import { clipboardMediaFiles } from "@/lib/agent-media";
import { fileName } from "@/lib/paths";
import { FastToggle } from "../../FastToggle";
import { WorkspaceFiles, WorkspaceUI, type EditorProps, type FilesHandle, type OpenFiles } from "../../../../../../companion/src/components/WorkspaceFiles";
import type { Catalog, Change, History, HostMode, Live, Session } from "../../../../../../companion/src/lib/daemon";
import { isThinkingLevel, modelIgnore } from "@/lib/agent-models";
import { useConnect } from "@/lib/stores/connect";
import { useComputerLink, useComputers } from "@/lib/connect/computers";
import { monaco, setupMonaco } from "@/lib/monaco/setup";
import { watchEditorSize } from "@/lib/monaco/layout";
import { MONACO_THEME } from "@/lib/monaco/theme";
import { cn } from "@/lib/cn";
import { Button } from "../../Button";

const field = "min-w-0 w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500";
const message = (error: unknown) => error instanceof Error ? error.message : "Could not reach the computer.";
type Listener = (changes: Change[]) => void;

const settings = new Map<string, Settings>();
const showExplorer = () => useLayout.getState().showTool("explorer");
const sid = (id: string) => "daemon-" + id;
const noHits: MentionHit[] = [];

// Never register host files in local documents, language services, task stores
// or the filesystem opener. Even the model URI has no local path.
function RemoteEditor(props: EditorProps) {
  const element = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  const replacing = useRef(false);
  current.current = props;
  const modelRef = useRef<ReturnType<typeof monaco.editor.createModel> | null>(null);
  const editorRef = useRef<ReturnType<typeof monaco.editor.create> | null>(null);
  const { id, host, workspace, path, value, writable } = props;
  useEffect(() => {
    setupMonaco();
    const uri = monaco.Uri.from({
      scheme: "ce-ade-remote", authority: host,
      path: "/" + workspace + "/" + crypto.randomUUID() + "/" + encodeURIComponent(path),
    });
    const model = monaco.editor.createModel(current.current.value, "plaintext", uri);
    modelRef.current = model;
    const editor = monaco.editor.create(element.current!, {
      model, theme: MONACO_THEME, readOnly: !current.current.writable, links: false, contextmenu: false, ariaLabel: "Remote file " + path,
      minimap: { enabled: false }, wordBasedSuggestions: "off", quickSuggestions: false,
      dragAndDrop: false, wordWrap: "on", lineNumbersMinChars: 2, fontSize: 13,
      scrollBeyondLastLine: false, formatOnPaste: false, formatOnType: false,
    });
    editorRef.current = editor;
    const stop = watchEditorSize(editor, element.current!);
    const listener = model.onDidChangeContent(() => {
      if (replacing.current) return;
      const text = model.getValue(undefined, true);
      if (text !== current.current.value) current.current.change(text);
    });
    return () => {
      stop();
      listener.dispose();
      editor.dispose();
      editorRef.current = null;
      model.dispose();
      modelRef.current = null;
    };
  }, [host, workspace, path]);
  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly: !writable });
  }, [writable]);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !props.reveal) return;
    editor.setPosition({ lineNumber: props.reveal.line, column: 1 });
    editor.revealLineInCenter(props.reveal.line);
    editor.focus();
  }, [props.reveal]);
  useEffect(() => {
    const model = modelRef.current;
    if (model && model.getValue(undefined, true) !== value) {
      replacing.current = true;
      try {
        // Monaco stores the BOM outside the editable range. A change to the
        // encoding or line endings requires rebuilding that part of the model.
        const before = model.getValue(undefined, true);
        if (before.startsWith("\uFEFF") !== value.startsWith("\uFEFF") ||
            (value.includes("\n") && (value.includes("\r\n") ? "\r\n" : "\n") !== model.getEOL())) {
          model.setValue(value);
        } else {
          model.pushStackElement();
          model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value.replace(/^\uFEFF/, "") }], () => null);
          model.pushStackElement();
        }
      } finally { replacing.current = false; }
    }
  }, [value]);
  return <div id={id} ref={element} className={props.fill ? "h-full min-h-0 overflow-hidden" : "h-[44vh] min-h-40 overflow-hidden rounded border border-zinc-700"}
    onKeyDownCapture={e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        current.current.save();
      }
    }}/>;
}

const desktop = { Button, Editor: RemoteEditor, mobile: false };

/** Projects, chats and files of a paired computer. This computer's own daemon holds the connection. */
export function RemoteWorkspace({ computer, wide, visible, covered }: { computer: ConnectDevice; wide: boolean; visible: boolean; covered: boolean }) {
  const { status, session, recovery } = useComputerLink(computer.id, true);
  const [error, setError] = useState("");
  return <WorkspaceUI.Provider value={{ ...desktop, wide }}>
    <section id="daemon-panel" aria-label={computer.name} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!session?.online && <p id="daemon-status" role="status" className="px-3 py-1 text-xs text-amber-400">
        {computer.name} · {status}
      </p>}
      {error && <p id="daemon-error" role="alert" className="text-red-400">{error}</p>}
      {session && recovery.map(({ operation, action, status }) => {
        const waiting = status === "pending" || status === "checking";
        const unknown = status === "interrupted" || status === "missing" || status === "unavailable";
        return <div id={"daemon-recovery-" + operation} key={operation} className="grid min-w-0 gap-1 border-y border-zinc-700 py-2">
          <p id={"daemon-outcome-" + operation} role="status" className="break-words">
            Earlier {action} request · {status}{unknown && ". Check the workspace before trying again."}
          </p>
          <div id={"daemon-recovery-actions-" + operation} className="flex flex-wrap gap-1">
            {(waiting || unknown) && <Button id={"daemon-recheck-" + operation} size="xs"
              disabled={!session.online} onClick={() => void session.client.reconcile()}>Check again</Button>}
            {!waiting && <Button id={"daemon-ack-" + operation} size="xs" variant="ghost"
              onClick={() => setError(session.client.acknowledge(operation) ? "" : "Could not save this. Check the storage of this computer.")}>
              {unknown ? "I checked the workspace" : "Dismiss"}
            </Button>}
          </div>
        </div>;
      })}
      {session && <Chats visible={visible} covered={covered} host={computer.id} name={computer.name} session={session} drafts={draftsOf(computer.id)} wide={wide}/>}
    </section>
  </WorkspaceUI.Provider>;
}

function Chats({ host, name, session, drafts, wide, visible, covered }: {
  visible: boolean; covered: boolean; host: string; name: string; session: Session; drafts: Map<string, RemoteDraft>; wide: boolean;
}) {
  const { client, online } = session;
  const { catalog, loading, offset, page: setOffset, refresh, error: catalogError, worktrees } = useComputers(state => state[host]);
  const pending = useHostProjects(state => state.pending?.host === host ? state.pending : undefined);
  const firstVisit = useRef(!selections.has(host));
  const [tabs, setTabs] = useState<OpenChat[]>(selections.get(host)?.tabs ?? []);
  const [selected, setSelected] = useState(selections.get(host)?.chat ?? "");
  const [workspace, setWorkspace] = useState(selections.get(host)?.workspace ?? "");
  const [view, setView] = useState<"chats" | "files" | "changes">("chats");
  const [reviewId, setReviewId] = useState<string>();
  const [explorerProject, setExplorerProject] = useState<string>();
  const closeProjectsExplorer = useCallback(() => setExplorerProject(undefined), []);
  const [visited, setVisited] = useState<string[]>([]);
  const [commitDrafts] = useState(() => new Map<string, string>());
  const archiving = useHostProjects(state => state.archiving.has(JSON.stringify([host, selected])));
  const seen = useHostProjects(state => state.seen);
  const listed = catalog?.chats.find(row => row.id === selected);
  // Catalog pages change as turns finish. Only use stable workspace IDs
  // for chats that are no longer on this page.
  const openTabs = tabs.filter(tab => !catalog || catalog.workspaces?.some(space => space.id === tab.workspace));
  const current = listed ?? openTabs.find(tab => tab.id === selected);
  useEffect(() => {
    if (!listed?.workspace) return;
    const { id, title, provider, workspace } = listed;
    setTabs(previous => {
      const old = previous.find(tab => tab.id === id);
      if (old?.title === title && old.provider === provider && old.workspace === workspace) return previous;
      const next = { id, title, provider, workspace };
      return old ? previous.map(tab => tab === old ? next : tab) : [...previous, next];
    });
  }, [listed]);
  const active = current?.workspace
    ? catalog?.workspaces?.find(item => item.id === current.workspace)
    : listed && catalog?.workspaces?.[listed.project];
  const displayed = selected ? active?.id : workspace;
  const project = catalog?.workspaces
    ? !selected && !displayed && catalog.workspaces.length ? 0 : catalog.workspaces.findIndex(s => s.id === displayed)
    : Number(workspace || 0);
  const space = catalog?.workspaces?.[project];
  // A picker review must not retarget the chat, its open files or its terminal.
  const reviewSpace = view === "changes" && reviewId ? catalog?.workspaces?.find(item => item.id === reviewId) : space;
  function browse(next: typeof view) {
    if (next === "changes") setReviewId(undefined);
    if (space && (next === "files" || next === "changes")) setVisited(old => old.includes(space.id) ? old : [...old, space.id]);
    setView(next);
  }
  // Open files belong to a worktree. Its editor may still have to appear before it can open one.
  const handles = useRef(new Map<string, FilesHandle>());
  const waiting = useRef(new Map<string, (handle: FilesHandle) => void>());
  const [openFiles, setOpenFiles] = useState<Record<string, OpenFiles>>({});
  const shell = useMemo(() => ({
    ready(id: string, handle: FilesHandle | null) {
      if (!handle) { handles.current.delete(id); return; }
      handles.current.set(id, handle);
      waiting.current.get(id)?.(handle);
      waiting.current.delete(id);
    },
    report: (id: string, files: OpenFiles) => setOpenFiles(old => ({ ...old, [id]: files })),
  }), []);
  const explorer = !!catalog?.explorer;
  const opened = space && explorer ? openFiles[space.id] : undefined;
  const openCount = opened?.tabs.length ?? 0;
  const before = useRef({ id: "", count: 0 });
  useEffect(() => {
    // Closing the last file leads back to the chat.
    const { id, count } = before.current;
    if (view === "files" && id === space?.id && count && !openCount) setView("chats");
    before.current = { id: space?.id ?? "", count: openCount };
  }, [openCount, space?.id, view]);
  function withFiles(run: (handle: FilesHandle) => void) {
    if (!space) return;
    browse("files");
    const handle = handles.current.get(space.id);
    if (handle) run(handle);
    else waiting.current.set(space.id, run);
  }
  const attach = useRef<(path: string) => void>(undefined);

  const [provider, setProvider] = useState(selections.get(host)?.provider ?? "");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    selections.set(host, { tabs, chat: selected, workspace, provider });
  }, [host, tabs, selected, workspace, provider]);

  const preferred = useSettings(state => state.agents.defaultAgent);
  const enabledAgents = useSettings(state => state.agents.enabledAgents);
  const agentOrder = useSettings(state => state.agents.agentOrder);
  const rules = useSettings(state => state.agents.modelIgnore);
  const providers = useMemo(() => catalog ? hostProviders(catalog, enabledAgents, agentOrder)
    .filter(name => !modelIgnore(rules, name)("")) : [], [catalog, enabledAgents, agentOrder, rules]);
  const agent = [provider, preferred, ...catalog?.providers ?? []].find(name => providers.includes(name) && catalog?.providers.includes(name)) ?? "";
  async function create(next = agent, source?: string, target = space?.id, chosen?: Settings, first?: FirstTurn) {
    const index = catalog?.workspaces?.findIndex(item => item.id === target) ?? -1;
    if (creating || !online || index < 0 || !target || !next || !providers.includes(next) || !catalog?.providers.includes(next)) {
      if (first) setError("The selected project or provider is unavailable. Press Alt+Left to return to your draft.");
      return;
    }
    setError("");
    setCreating(true);
    try {
      const { chat } = await client.call("create", { project: index, workspace: target, provider: next, source });
      if (!mounted.current) return;
      if (first) {
        // Move the draft only after creation succeeds. A failed send can then be retried in this same chat.
        settings.set(JSON.stringify([host, chat]), first.settings);
        drafts.set(chat, { text: first.text, skills: [] });
        first.onCreated();
        try {
          if (useComputers.getState()[host]?.session !== session) throw Error("The computer disconnected.");
          await client.call("send", hostTurn(chat, first.text, first.settings, !!catalog.modes));
          drafts.delete(chat);
        } catch (e) { setError(message(e) + " Check the chat before resending your draft."); }
        if (!mounted.current) return;
      }
      if (source) {
        const previous = settings.get(JSON.stringify([host, source]));
        if (chosen) settings.set(JSON.stringify([host, chat]), chosen);
        else if (previous) settings.set(JSON.stringify([host, chat]), { mode: previous.mode, model: "", thinking: null });
        movePictures(JSON.stringify([host, source]), JSON.stringify([host, chat]));
        const pending = drafts.get(source);
        if (pending) {
          drafts.set(chat, pending);
          drafts.delete(source);
        }
      }
      setProvider(next);
      setView("chats");
      setSelected(chat);
      setOffset(0);
      refresh();
    } catch (e) { setError(message(e) + (first ? " Press Alt+Left to return to your draft." : "")); }
    finally { setCreating(false); }
  }
  const files = catalog?.files === "read" || catalog?.files === "write";
  const execution = catalog?.execution;
  const canRun = !!(execution?.terminal || execution?.tasks.length);
  useFollowAgentRuns(host, session, space?.id, visible && canRun);
  const tool = !files || (view === "changes" ? !reviewSpace?.git : !space) ? "chats" : view;
  const split = wide && !!selected && tool === "files";
  const showChat = split || tool === "chats";
  useLayoutEffect(() => {
    if (online && visible && !covered && showChat && !pending && listed) markHostSeen(host, listed);
  }, [host, listed, online, visible, covered, showChat, pending]);
  const fileView = (tool === "files" || tool === "changes") && files;
  const activeId = space?.id;
  const mainWorkspace = catalog?.workspaces?.[space?.main ?? -1]?.id;
  const projectsExplorerOpen = files && explorer && !!explorerProject && explorerProject === mainWorkspace;
  useEffect(() => {
    if (activeId && fileView) setVisited(old => old.includes(activeId) ? old : [...old, activeId]);
  }, [activeId, fileView]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (document.querySelector("[aria-modal=true]") || !document.getElementById("projects-host-view")?.getClientRects().length) return;
      if (event.isComposing || event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "p" && files && activeId) {
        event.preventDefault();
        if (explorer) {
          showExplorer();
          requestAnimationFrame(() => {
            const field = document.getElementById("explorer-search-input");
            if (field) field.focus();
            else document.getElementById("explorer-search-toggle")?.click();
          });
          return;
        }
        browse("files");
        requestAnimationFrame(() => {
          const root = document.getElementById("workspace-" + activeId);
          root?.querySelector<HTMLButtonElement>('button[id$="-browse"]')?.click();
          requestAnimationFrame(() => root?.querySelector<HTMLInputElement>('input[id$="-query"]')?.focus());
        });
      } else if (key === "1" || key === "2") {
        event.preventDefault();
        if (key === "2") setView("chats");
        requestAnimationFrame(() => document.getElementById(key === "1" ? "projects-host" : selected ? "daemon-agent-input" : "daemon-new")?.focus());
      }
    }
    document.addEventListener("keydown", shortcut, true);
    return () => document.removeEventListener("keydown", shortcut, true);
  }, [activeId, selected, files, explorer]);
  function open(row: OpenChat) {
    if (creating) return;
    setSelected(row.id);
    setProvider(row.provider);
    setView("chats");
  }
  function close(id: string) {
    const remaining = openTabs.filter(tab => tab.id !== id);
    setTabs(previous => previous.filter(tab => tab.id !== id));
    if (id !== selected) return;
    if (active) setWorkspace(active.id);
    const neighbor = remaining.at(-1);
    if (neighbor && !creating) open(neighbor);
    else setSelected("");
  }
  function activate(id: string, showFiles = false) {
    if (creating) return;
    const sameProject = id === mainWorkspace;
    if (!sameProject) {
      setWorkspace(id);
      const last = [...openTabs].reverse().find(tab => catalog?.workspaces?.some(item =>
        item.id === tab.workspace && catalog.workspaces?.[item.main]?.id === id));
      setSelected(last?.id ?? "");
      if (last) setProvider(last.provider);
      setOffset(0);
    }
    if (showFiles && explorer) {
      setExplorerProject(current => current === id && sameProject ? undefined : id);
      if (!sameProject) setView("chats");
      return;
    }
    setView(showFiles && !(fileView && sameProject) ? "files" : "chats");
  }

  const canCreate = !!agent && online && !creating;
  const folder = catalog?.projects[space?.main ?? -1];
  const place = (folder ? fileName(folder) : "Files") + (space?.managed ? " / " + space.name : "");
  const activeFile = tool === "files" && opened?.path || "";
  const fileTab = (path: string) => "file:" + space?.id + ":" + path;
  useFollowAgentFiles({
    host, session, workspace: files && explorer ? space?.id : undefined, git: !!space?.git, computer: name, title: place,
    writable: space?.writable ?? false, active: opened?.path || undefined,
    closeProjectsExplorer: projectsExplorerOpen ? closeProjectsExplorer : undefined,
    reason: catalog?.access === "chat" ? "This device's access only allows reading" : "Changing the project folder needs Full control",
    unavailable: !catalog ? undefined : !files ? "This device's access does not include files. Change it on " + name + "."
      : !explorer ? "Update ce-ade on " + name + " to browse its files here." : undefined,
    open: (path, options) => withFiles(handle => handle.open(path, options)),
    attach: selected ? path => { if (!split) setView("chats"); requestAnimationFrame(() => attach.current?.(path)); } : undefined,
    checkClosed(path) {
      if (space && handles.current.get(space.id)?.dirty(path)) throw Error("Save or discard your edits to " + path + " first.");
    },
    moved: (from, to) => { if (space) handles.current.get(space.id)?.moved(from, to); },
    removed: path => { if (space) handles.current.get(space.id)?.removed(path); },
  });
  function closeTab(id: string) {
    const file = opened?.tabs.find(tab => fileTab(tab.path) === id);
    if (file) withFiles(handle => handle.close(file.path));
    else if (!creating) close(id);
  }
  function activateTab(id: string) {
    const file = opened?.tabs.find(tab => fileTab(tab.path) === id);
    if (file) { withFiles(handle => handle.select(file.path)); return; }
    const tab = openTabs.find(row => row.id === id);
    if (tab) open(tab);
  }
  const bindings = useSettings(state => state.keybindings);
  useKeybindings([
    { id: "toggle-terminal", label: "Toggle terminal", group: "Terminal", global: true,
      keybinding: shortcutBinding("toggle-terminal", bindings), run: () => useLayout.getState().toggleTool("terminal") },
    { id: "toggle-bottom", label: "Toggle bottom panel", group: "View", global: true,
      keybinding: shortcutBinding("toggle-bottom", bindings), run: () => useLayout.getState().toggleBottom() },
    { id: "show-tasks", label: "Show Tasks", group: "View", global: true,
      keybinding: shortcutBinding("show-tasks", bindings), run: () => useLayout.getState().toggleTool("tasks") },
    { id: "new-terminal", label: "New terminal", group: "Terminal", global: true,
      keybinding: shortcutBinding("new-terminal", bindings), disabled: !execution?.terminal || !online || !space,
      run: () => useAgentRuns.getState().current?.launch() },
    { id: "agent-new-chat", label: "New agent chat", group: "Agent", global: true,
      keybinding: shortcutBinding("agent-new-chat", bindings), disabled: !space || !canCreate,
      run: () => void create() },
    { id: "close-tab", label: "Close tab", group: "File", global: true,
      keybinding: shortcutBinding("close-tab", bindings), disabled: !activeFile && (!selected || creating),
      run: () => closeTab(activeFile ? fileTab(activeFile) : selected) },
  ], visible);

  useLayoutEffect(() => {
    const source: HostProjects = {
      host, catalog, selected, tabs: tabs.map(tab => tab.id), workspace: space?.id,
      files, canActivate: online && !creating, canCreate, browsing: explorer ? projectsExplorerOpen : fileView, loading, offset, page: setOffset, refresh, activate, open,
      review(id) {
        if (creating || !online || !files || !catalog?.workspaces?.some(item => item.id === id && item.git)) {
          setError("Worktree unavailable. Refresh the shared projects and select it again.");
          refresh();
          return;
        }
        setError("");
        setReviewId(id);
        setView("changes");
      },
      start: (id, provider, first) => void create(provider, undefined, id, undefined, first),
      archive: creating ? undefined : hostArchive(host, session, catalog), closeArchived: close,
    };
    useHostProjects.setState({ source });
    if (!catalog) return;
    const first = firstVisit.current;
    firstVisit.current = false;
    if (pending) {
      if (pending !== useHostProjects.getState().pending) return;
      useHostProjects.setState({ pending: undefined });
      if (online && pending.session === session && useConnect.getState().remote === host) pending.run(source);
    } else if (first && catalog.chats[0]) {
      open(catalog.chats[0]);
    }
  }, [host, catalog, selected, tabs, space, files, fileView, projectsExplorerOpen, loading, offset, creating, agent, online, client, pending]);
  useLayoutEffect(() => () => useHostProjects.setState({ source: undefined }), []);

  const access = !agent ? "Install an agent CLI on that computer to start a chat."
    : space?.git && !space.managed ? "A new chat works in its own worktree there."
    : space?.managed ? "Edits stay in this worktree."
    : space?.writable ? "This folder has no Git repository. Agents change it directly, and some don't ask first."
    : "This folder has no Git repository, so agents can only read it. Full control lets them change it.";
  const directories = catalog?.workspaces?.filter(item => item.main === space?.main) ?? [];
  const chatEntries = openTabs.map(tab => {
    const row = catalog?.chats.find(chat => chat.id === tab.id);
    const title = hostChatTitle(row?.title ?? tab.title);
    const available = catalog?.workspaces?.find(space => space.id === tab.workspace);
    return {
      tab: { id: tab.id, kind: "agent" as const, agent: tab.provider, session: tab.id },
      title, tooltip: [title, available?.name].filter(Boolean).join(" · "),
      hasApproval: !!row?.requests.some(item => item.kind === "permission"),
      hasQuestion: !!row?.requests.some(item => item.kind === "question"),
      status: row ? chatStatus(hostTurnRecord(host, row, seen), undefined, false) : null,
    };
  });
  const entries = [...chatEntries, ...(opened?.tabs ?? []).map(({ path, dirty, preview }) => ({
    tab: { id: fileTab(path), kind: "file" as const, path, preview }, title: fileName(path), tooltip: path + " · " + name,
    hasApproval: false, hasQuestion: false, status: null, mark: dirty ? "dirty" as const : undefined,
  }))];
  const controls = [
    { id: "files", label: explorer ? "Search in files" : "Files", icon: explorer ? TextSearch : Files, enabled: files },
    { id: "changes", label: "Changes", icon: GitBranch, enabled: files && reviewSpace?.git },
  ] as const;
  const unavailable = (provider: string) => catalog?.providers.includes(provider) ? undefined
    : "Not installed on " + name + ". Install its CLI there, then refresh.";
  const button = "flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 aria-pressed:bg-zinc-800 aria-pressed:text-sky-400 focus-visible:ring-1 focus-visible:ring-sky-400 disabled:opacity-40";
  return <ComposerQuotas providers={visible && showChat ? providers : []} remote={{ session, catalog }}>
    <EditorTabs entries={entries} selected={activeFile ? fileTab(activeFile) : selected} close={closeTab} activate={activateTab}
      actions={<>
        {space && files && explorer && <button id="daemon-explorer-tab" type="button" aria-label="Show files in Explorer"
          title="Show files in Explorer · Ctrl+P to find a file" className={button} onClick={showExplorer}>
          <FolderTree id="daemon-explorer-icon" size={14}/>
        </button>}
        {controls.map(({ id, label, icon: Icon, enabled }) => enabled && (space || id === "changes") &&
          <button id={"daemon-" + id + "-tab"} key={id} type="button" aria-label={label}
            title={label} aria-pressed={tool === id && !(id === "files" && activeFile)}
            className={cn(button, wide && id === "changes" && "w-auto gap-1 px-1.5 text-xs")} onClick={() => {
              if (id === "files" && explorer && (tool !== "files" || activeFile)) withFiles(handle => handle.select(""));
              else browse(tool === id ? "chats" : id);
            }}>
            <Icon id={"daemon-" + id + "-icon"} size={14}/>{wide && id === "changes" && label}
          </button>)}
        {space && canRun && <button id="daemon-runs-tab" type="button" aria-label="Show Agent terminal"
          title={["Show Agent terminal", shortcutLabel("toggle-terminal", bindings)].filter(Boolean).join(" · ")}
          className={button} onClick={() => useLayout.getState().showTool(execution?.terminal ? "terminal" : "tasks")}>
          <SquareTerminal id="daemon-runs-icon" size={14}/>
        </button>}
        <button id="daemon-new" type="button" aria-label="New agent chat" title={["New agent chat", shortcutLabel("agent-new-chat", bindings), agent, access].filter(Boolean).join(" · ")}
          disabled={!space || !canCreate} onClick={() => void create()} className={button}>
          <MessageSquarePlus id="daemon-new-icon" size={14}/>
        </button>
        {catalog && <HostProviderPicker newChat agent={agent} providers={providers} unavailable={unavailable} disabled={creating} onChange={setProvider}/>}
      </>}/>
    {(catalogError || error) && <p id="daemon-catalog-error" role="alert" className="px-3 py-1 text-xs text-red-400">
      {catalogError || error}
      {!catalogError && <Button id="daemon-dismiss-error" size="xs" variant="ghost" onClick={() => setError("")}>Dismiss</Button>}
    </p>}
    {creating && <p id="daemon-creating" role="status" className="px-3 py-1 text-xs text-zinc-400">Creating chat…</p>}
    <div id="daemon-workspace" className={split ? "grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(20rem,44%)] grid-rows-[minmax(0,1fr)]" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
      {tool === "changes" && reviewSpace && <RemoteChanges key={reviewSpace.id} space={reviewSpace} session={session} computer={name}
        project={fileName(catalog?.projects[reviewSpace.main] ?? "")} summary={worktrees?.find(row => row.id === reviewSpace.id)}
        git={catalog?.git} drafts={commitDrafts} visible={visible && !covered}/>}
      {visited.filter(id => files && catalog?.workspaces?.some(row => row.id === id)).map(id => <div id={"workspace-" + id} key={id} hidden={tool !== "files" || space?.id !== id}
        className={cn("min-h-0 min-w-0 flex-1 overflow-auto text-xs", activeFile ? "px-2 pb-1" : "p-2")}>
        <WorkspaceFiles shell={explorer ? shell : undefined} host={host} session={session} workspace={id}
          conditional={catalog?.refreshFile}
          outline={catalog?.outline} language={catalog?.language}
          writable={catalog?.workspaces?.find(row => row.id === id)?.writable ?? (catalog?.files === "write")}
          review={false} visible={space?.id === id && tool === "files"} changes={false}/>
      </div>)}
      {selected && catalog && <div id="daemon-selected" inert={archiving} className={cn("min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        showChat ? "flex" : "hidden", split && "col-start-2 row-start-1 border-l border-zinc-800")}>
      <ChatSession key={selected} host={host} computer={name} attach={attach} providers={providers} unavailable={unavailable} session={session} chat={selected} drafts={drafts} workspace={files ? active?.id : undefined}
      catalog={catalog} agent={current?.provider ?? agent} creating={creating}
      switchProvider={(next, chosen) => create(next, selected, space?.id, chosen)} ready={!!current && !!active}
      modes={!!catalog?.modes} build={!!(catalog?.edit && active && (active.managed || (!active.git && active.writable)))}
      directory={active?.managed ? active.name : "Project directory"} managed={!!active?.managed} branch={active?.branch ?? undefined} access={access}
      path={catalog.projects[project]} showFiles={files && active ? () => explorer ? showExplorer() : browse(fileView ? "chats" : "files") : undefined}/></div>}
      {!selected && tool === "chats" && catalog && <div id="daemon-start-hint" className="m-auto flex max-w-full flex-col items-center gap-2 p-4 text-center text-xs text-zinc-400">
        {space && directories.length > 1 && <Combobox id="daemon-project" value={space.id} aria-label="Project directory" className="max-w-full"
          onValueChange={id => { setWorkspace(id); setOffset(0); }}>
          {directories.map(item => <option id={"daemon-workspace-" + item.id} key={item.id} value={item.id}>
            {catalog.projects[item.main]?.split(/[\\/]/).at(-1) + (item.managed ? " / " + item.name : "")}
          </option>)}
        </Combobox>}
        {space && <p id="daemon-access" className="max-w-sm">{access}</p>}
        {space && agent && <Button id="daemon-start" size="sm" disabled={!online || creating} onClick={() => void create()}>
          <MessageSquarePlus id="daemon-start-icon" size={14}/>New agent chat
        </Button>}
        <Button id="daemon-show-projects" size="xs" variant="ghost" onClick={() => useLayout.getState().showTool("projects")}>Show projects</Button>
      </div>}
    </div>
  </ComposerQuotas>;
}

function ChatSession({ host, computer, attach, providers, unavailable, branch, session, chat, directory, managed, access, path, showFiles, drafts, modes, build, workspace, catalog, agent, switchProvider, ready, creating }: {
  computer: string; attach: RefObject<((path: string) => void) | undefined>; branch?: string;
  providers: string[]; unavailable: (provider: string) => string | undefined;
  directory: string; managed: boolean; access: string; path?: string; showFiles?: () => void;
  host: string; agent: string; catalog: Catalog; ready: boolean; creating: boolean;
  switchProvider: (next: string, chosen?: Settings) => void;
  workspace?: string;
  modes: boolean; build: boolean;
  session: Session; chat: string; drafts: Map<string, RemoteDraft>;
}) {
  const { client, listeners, online } = session;
  const [history, setHistory] = useState<History>();
  const [live, setLive] = useState<Live>();
  const [currentDraft, setDraft] = useState<RemoteDraft>(() => drafts.get(chat) ?? { text: "", skills: [] });
  const draft = currentDraft.text;
  const key = JSON.stringify([host, chat]);
  const [mode, setMode] = useState<HostMode>(settings.get(key)?.mode ?? "agent");
  const [model, setModel] = useState(settings.get(key)?.model ?? "");
  const [thinking, setThinking] = useState<ThinkingMode | null>(settings.get(key)?.thinking ?? null);
  const [fast, setFast] = useState(settings.get(key)?.fast ?? false);
  const pictures = usePictures(state => state[key]);
  const picker = useRef<HTMLInputElement>(null);
  const chatSettings = useSettings(state => state.chat);
  const { installed, probeModels, probe, canProbe, quotes, defaultModel, offered, options, invalid, canFast } =
    useHostOptions(host, session, catalog, agent, { mode, model, thinking }, ready, build);
  const quotas = useQuotas();
  useEffect(() => {
    settings.set(key, { mode, model, thinking, fast });
  }, [key, mode, model, thinking, fast]);
  const [error, setError] = useState("");
  // Goes away as soon as reading works again, for example after a reconnect.
  const [unread, setUnread] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const input = useRef<ComposerInputHandle>(null);
  const skills = useSkills(state => state.skills);
  const commands = useMemo(() => slashCommands(skills.filter(skill => skill.scope === "library")), [skills]);
  const [mention, setMention] = useState<ParsedMention & { end: number }>();
  const request = useMemo(() => mention && !mention.filter && workspace && online
    ? { client, workspace, query: mention.query } : null, [client, mention, online, workspace]);
  const [result, setResult] = useState<{ request: typeof request; hits: MentionHit[]; error?: string }>();
  const current = request && result?.request === request ? result : undefined;
  const searching = !!request && !current;
  // Don't offer the first library skill as the default for a bare @ while waiting for the Agent.
  const choices = useComposerMentionItems(searching && !mention?.query ? null : mention ?? null, commands, current?.hits ?? noHits);
  // Keep the user's highlighted row when a slower file search adds results above it.
  const [choiceKey, setChoiceKey] = useState<string>();
  const choice = Math.max(0, choices.findIndex(item => item.key === choiceKey));
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void remoteMentionHits(request.client, request.workspace, request.query, MENTION_LIMIT).then(hits => {
        if (active) setResult({ request, hits });
      }).catch(() => {
        if (active) setResult({ request, hits: noHits, error: "Could not load remote files. Edit the search to try again." });
      });
    }, request.query ? 200 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [request]);
  function write(text: string, picked: string[] = []) {
    const selected = picked.length ? [...currentDraft.skills, ...pickedLibrarySkills(commands, picked)] : currentDraft.skills;
    const next = { text, skills: selected.length ? remainingSkills(selected, mentionSpans(text)) : [] };
    drafts.set(chat, next);
    setDraft(next);
  }
  function openMention(next: ParsedMention, end: number) {
    setChoiceKey(undefined);
    setMention({ ...next, end });
  }
  function updateMention(value: string, end: number) {
    const next = parseMention(value.slice(0, end));
    if (!next || (next.filter && next.filter !== "skill") || next.query.length > 128 || input.current?.ownsMention(next.start, end)) {
      setMention(undefined);
      return;
    }
    if (mention?.start === next.start && mention.end === end && mention.query === next.query && mention.filter === next.filter) return;
    openMention(next, end);
  }
  function insert(item: MentionItem, descendFolder = false) {
    if (!mention) return;
    const { start, end } = mention;
    const tokens = item.kind === "skillFolder" ? item.tokens : item.kind === "skill" ? ["@skill:" + item.command.id] : [];
    let replacement = tokens.join(" ") + " ";
    let next: ParsedMention | undefined;
    if (item.kind === "filter") {
      replacement = "@" + item.filter.aliases[0] + ":";
      next = { start, query: "", filter: item.filter.id };
    } else if (item.kind === "path") {
      // Completed file references stay quoted and host-relative.
      const path = item.hit.path + (item.hit.folder ? "/" : "");
      replacement = "@" + (descendFolder ? path : JSON.stringify(path) + " ");
      if (descendFolder) next = { start, query: path, filter: null };
    }
    const prefix = draft.slice(0, start) + replacement;
    input.current?.placeCaret(prefix.length);
    write(prefix + draft.slice(end), tokens);
    if (next) openMention(next, prefix.length);
    else setMention(undefined);
  }
  useEffect(() => { input.current?.focus(); }, []);
  const mentionFile = useRef<(path: string) => void>(undefined);
  mentionFile.current = path => {
    setMention(undefined);
    const next = draft + (draft && !/\s$/.test(draft) ? " " : "") + "@" + JSON.stringify(path) + " ";
    write(next);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.placeCaret(next.length);
    });
  };
  useEffect(() => {
    attach.current = path => mentionFile.current?.(path);
    // A file dragged from the Explorer arrives here. Files of this computer do not exist over there.
    const box = document.getElementById(sid("agent-composer"));
    const drop = (event: Event) => {
      const { project, relativePath } = (event as CustomEvent<{ project?: string; relativePath?: string }>).detail ?? {};
      if (relativePath && workspace && project === "ce-ade-agent:" + host + "/" + workspace) mentionFile.current?.(relativePath);
    };
    box?.addEventListener("ce-ade-attach-path", drop);
    return () => {
      attach.current = undefined;
      box?.removeEventListener("ce-ade-attach-path", drop);
    };
  }, [attach, host, workspace]);
  function addImages(files: File[]) {
    setError(files.length ? addPictures(key, client, files) : "");
  }

  // Coalesce notifications while a read is in flight. A slow link must still
  // make progress, and a reconnect must start from the server's saved turn.
  useEffect(() => {
    if (!online) return;
    let current = true, reading = false, dirty = true, readHistory = true;
    let turn: string | null = null, offset = 0;
    async function drain() {
      if (reading || !current) return;
      reading = true;
      try {
        while (current && dirty) {
          dirty = false;
          if (readHistory) {
            readHistory = false;
            const page = await client.call("read", { chat });
            if (!current) return;
            // Queue updates leave the current response and earlier pages intact.
            setHistory(old => old?.turn && old.turn === page.turn ? { ...old, queue: page.queue } : page);
            if (!turn || turn !== page.turn) {
              turn = page.turn;
              offset = 0;
              setLive(old => old?.turn === turn ? old : undefined);
            }
          }
          if (!turn) continue;
          const part = await client.call("live", { chat, turn, offset });
          if (!current) return;
          if (!part) { dirty = readHistory = true; continue; }
          const append = offset > 0;
          setLive(old => append && old?.turn === part.turn ? { ...part, prompt: old.prompt, ruleCount: old.ruleCount,
            skillCount: old.skillCount, text: old.text + part.text } : part);
          offset = part.offset;
          dirty ||= part.more;
        }
        if (current) setUnread("");
      } catch (e) { if (current) setUnread(message(e)); }
      finally { reading = false; }
    }
    const listener: Listener = changes => {
      const update = changes.find(item => item.reset || item.changed === chat);
      if (!update) return;
      dirty = true;
      readHistory ||= update.history || !turn;
      void drain();
    };
    listeners.add(listener);
    void drain();
    return () => { current = false; listeners.delete(listener); };
  }, [client, chat, listeners, online, revision]);

  async function perform(action: () => Promise<unknown>) {
    if (busy || !online) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  const running = history?.turn;
  const queue = history?.queue;
  const queueing = !!running && !!queue;
  const full = (queue?.length ?? 0) >= 20;
  const uploading = !!pictures?.some(picture => !picture.upload);
  const canSubmit = !uploading && ready && !creating && !invalid && online && !busy && !!history && !!draft.trim() &&
    (queueing ? !full : !running && !queue?.length);
  function submit() {
    if (!canSubmit) return;
    warnOnSend(quotas, agent, model || defaultModel || "");
    setMention(undefined);
    const sent = pictures ?? [];
    void perform(async () => {
      const text = await remotePrompt(currentDraft, readSkillBody);
      if (drafts.get(chat) !== currentDraft) throw Error("Draft changed. Review the message and send it again.");
      await client.call("send", { ...hostTurn(chat, text, { mode, model, thinking, fast: fast && canFast }, modes),
        ...(queueing && { queue: true }),
        ...(sent.length && { images: sent.map(picture => picture.upload!) }) });
      clearPictures(key, sent);
      if (mode === "build") setMode("agent");
      if (drafts.get(chat) === currentDraft) {
        drafts.delete(chat);
        setDraft({ text: "", skills: [] });
      }
      refresh(n => n + 1);
      input.current?.focus();
    });
  }
  function older() {
    if (!history?.before) return;
    void perform(async () => {
      const page = await client.call("read", { chat, before: history.before });
      setHistory(old => old?.before === history.before ? { ...old, history: [...page.history, ...old.history], before: page.before } : old);
    });
  }

  const items = useMemo(() => remoteTranscript(history, live), [history, live]);
  const startedAt = useMemo(() => Date.now(), [running]);
  // There is no Controller project or local provider session associated with these messages.
  const remote: SessionState = {
    key, agent, name: chat, recordId: chat, items, historyLoaded: !!history, readingHistory: !history, readingOlder: busy,
    running: running ? { turnId: running, startedAt, prompt: live?.prompt ?? "", context: [], cancelling: false, workMode: mode } : null,
    model, thinking, workMode: mode, changed: {}, error: null, mode: null, fast: null, queue: [],
    computerUse: false, allowAllApprovals: false,
  };
  const stop = () => running && void perform(() => client.call("cancel", { chat, turn: running }));
  const focus = () => input.current?.focusAtLastCaret();
  const ctrlEnter = chatSettings.sendKey === "ctrl-enter";
  const changing = !ready || !history || !!running || !!queue?.length || busy || creating || !online;
  function pickPreset(preset: AgentPreset) {
    const chosen = { mode: presetMode(preset, mode), model: preset.model, thinking: preset.thinking, fast: false };
    if (preset.provider !== agent) return switchProvider(preset.provider, chosen);
    setMode(chosen.mode);
    setModel(chosen.model);
    setThinking(chosen.thinking);
    setFast(false);
    focus();
  }
  return <AgentChat remote={remote} providers={providers} unavailable={unavailable} switchProvider={switchProvider}
    presets={{ disabled: !ready || creating || busy, pick: pickPreset,
      problemOf: preset => hostPresetProblem(preset, catalog, computer) ??
        (preset.provider !== agent && (!catalog.continueChat || changing) ? "Wait for this turn to finish to change the provider." : null) }}
    providerDisabled={!catalog.continueChat || changing}
    earlier={history?.before && online ? older : undefined}
    notices={<div id="daemon-conversation" className="grid min-w-0 gap-1 px-2 text-xs empty:hidden">
      {(error || unread) && <div id="daemon-chat-error" role="alert" className="text-red-400">{error || unread} <Button id="daemon-reload" size="xs" disabled={!online} onClick={() => { setError(""); refresh(n => n + 1); }}>Reload</Button></div>}
      {ready && invalid && <p id="daemon-invalid" role="alert">{installed
        ? "Choose an available model, thinking level and mode to send."
        : "This provider is unavailable on the Agent. Choose another provider."}</p>}
      {installed && probe?.error && <p id="daemon-model-error" role="status" className="text-amber-400">{probe.error}</p>}
    </div>}
    composer={{
      sid, daemonVersion: catalog.daemonVersion,
      projects: <div id={sid("agent-projects")} className="flex min-w-0 items-center justify-end gap-2 px-2 pb-2 text-xs">
        <ChatComputer id={sid("agent-computer")} host={host}/>
        {!managed && <span id="daemon-access" title={access} className="min-w-0 flex-1 truncate text-[11px] text-zinc-400">{access}</span>}
        <button id="daemon-chat-directory" type="button" title={[showFiles && "Show files", path, branch && "Branch " + branch, access].filter(Boolean).join("\n")}
          disabled={!showFiles} onClick={showFiles}
          className="ml-auto flex h-6 min-w-0 max-w-[55%] items-center gap-1 rounded px-1 text-zinc-200 enabled:hover:bg-zinc-800 focus-visible:outline-sky-500">
          {managed ? <TreePine id="daemon-directory-icon" size={14} className="shrink-0 text-sky-400"/>
            : <Folder id="daemon-directory-icon" size={14} className="shrink-0"/>}
          <span id="daemon-directory-label" className="truncate">{directory}</span>
        </button>
      </div>,
      row: {
        running: !!running, sendDisabled: !canSubmit, submitHint: ctrlEnter ? "Ctrl+Enter" : "Enter",
        send: submit, stop, stopDisabled: !online || busy, stopTitle: queue?.length ? "Stop and clear queue" : "Stop (Esc)",
      },
      input: {
        id: sid("agent-input"), ref: input, value: draft, disabled: creating, spellCheck: chatSettings.spellCheck,
        placeholder: queueing ? "Queue a follow-up" : mode === "build" ? "Describe which parts of the plan to build…" : "Ask " + agent + " (@ for mentions)",
        onPaste: event => {
          const files = clipboardMediaFiles(event.clipboardData);
          if (!files.length || !catalog.images) return false;
          event.preventDefault();
          addImages(files);
          return true;
        }, onBlur: () => setMention(undefined), onCaret: end => updateMention(draft, end),
        onValue: (value, end) => {
          write(value);
          updateMention(value, end);
        },
        onKeyDown: e => {
          if (e.nativeEvent.isComposing) return;
          if (mention && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setMention(undefined); return; }
          if (searching && !choices.length && !e.shiftKey && e.key === "Enter") { e.preventDefault(); return; }
          if (mention && choices.length && !e.shiftKey) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setChoiceKey(choices[(choice + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length].key);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insert(choices[choice]); return; }
          }
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) setMention(undefined);
          if (e.key === "Escape" && running) { e.preventDefault(); stop(); return; }
          if (e.key === "Tab" && e.shiftKey && modes) {
            e.preventDefault();
            setMode(options[(options.findIndex(item => item.id === mode) + 1) % options.length].id as HostMode);
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (isComposerSubmit(e, ctrlEnter)) submit();
            else input.current?.insertText("\n");
          }
        },
      },
      attachments: pictures?.length ? {
        project: null,
        media: pictures.map(({ id, name, preview, upload, error }) => ({
          id, name, kind: "image", previewUrl: preview, uploading: !upload && !error, error,
        })),
        onRemoveMedia: id => {
          const picture = pictures.find(item => item.id === id);
          if (picture) removePicture(key, client, picture);
          focus();
        },
      } : undefined,
      mentions: mention && (choices.length > 0 || mention.filter || searching || current?.error) ? {
        id: "daemon-mentions", optionId: index => "daemon-mention-" + index,
        items: choices, selected: choice, filter: mention.filter ? mentionFilter(mention.filter) : null,
        indexing: searching ? "Searching remote files…" : null, error: current?.error,
        onPick: insert, onHover: index => setChoiceKey(choices[index].key),
      } : undefined,
      selectors: {
        agent, model, catalog: quotes, modelsLoading: !!probe?.loading,
        modelTitle: "Models on the selected computer · " + agent + (defaultModel ? " · Default " + defaultModel : ""),
        setModel: value => { setModel(value); setThinking(null); setFast(false); focus(); },
        allowThinking: !!thinking || offered.some(isThinkingLevel), offered, thinkingValue: thinking, thinkingOverride: thinking,
        setThinking: value => { setThinking(value); focus(); },
        workMode: mode, setWorkMode: value => setMode(value as HostMode), options,
        closeMenu: focus, disabled: !ready || creating || busy,
      },
      tools: <>
        {canFast && <FastToggle id="daemon-agent-fast" active={fast} disabled={!ready || busy} onChange={value => { setFast(value); focus(); }}/>}
        {catalog.images && <>
          <input id="daemon-picture-input" ref={picker} type="file" multiple hidden accept={PICTURE_TYPES} tabIndex={-1} aria-label="Images to attach"
            onChange={event => { addImages([...event.target.files ?? []]); event.target.value = ""; focus(); }}/>
          <button id="daemon-agent-attach-media" type="button" aria-label="Attach images" title="Attach images" disabled={!online || creating}
            onClick={() => picker.current?.click()}
            className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-sky-400 disabled:opacity-40">
            <Paperclip id="daemon-agent-attach-icon" size={13}/>
          </button>
        </>}
        {catalog.refreshModels && <Button id="daemon-model-refresh" size="xs" variant="ghost" disabled={!canProbe || probe?.loading}
        onClick={() => probeModels?.(agent, true)} aria-label="Refresh models" title="Refresh models on the selected computer">
          <RefreshCw id="daemon-model-refresh-icon" size={13} className={cn(probe?.loading && "motion-safe:animate-spin")}/>
        </Button>}</>,
    }}>
    <div id="daemon-replies" className="max-h-[40%] shrink-0 overflow-auto px-2 text-xs">
      {running ? <span id="daemon-activity" role="status" className="truncate text-zinc-400">{live?.requests.length ? "Waiting for you" : live?.tool}</span>
        : history?.outcome && history.outcome.status !== "done" && <p id="daemon-outcome" role="status" className="text-zinc-400">
          {history.outcome.message || (history.outcome.status === "cancelled" ? "Stopped" : "Turn ended · " + history.outcome.status)}
        </p>}
    {live?.requests.map((decision, index) => {
      const args = { chat, turn: live.turn, request: decision.id };
      const id = "daemon-decision-" + index;
      if (decision.kind === "permission") return <div key={decision.id} id={id} className="grid min-w-0 gap-2">
        <p id={id + "-title"} className="font-medium">{decision.title}</p>
        {decision.preview && <pre id={id + "-preview"} className="max-h-36 overflow-auto whitespace-pre-wrap text-xs">{decision.preview}</pre>}
        {!decision.canAllow && <p id={id + "-elsewhere"} className="text-zinc-400">Approve this action on that computer.</p>}
        <div id={id + "-choices"} className="flex gap-2">{(["once", "deny"] as const).map(choice =>
          <Button key={choice} id={id + "-" + choice} size="sm" disabled={busy || !online || (choice === "once" && !decision.canAllow)}
            onClick={() => perform(() => client.call("permission", { ...args, choice }))}>{choice === "once" ? "Allow once" : "Deny"}</Button>)}</div>
      </div>;
      return <form key={decision.id} id={id} className="grid min-w-0 gap-2" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const answers = decision.questions.map((_, i) => data.getAll(String(i)).filter(Boolean).join(", ") || null);
        void perform(() => client.call("question", { ...args, answers }));
      }}>
        {decision.questions.map((q, i) => <fieldset id={id + "-question-" + i} key={i} className="grid min-w-0 gap-1">
          <legend id={id + "-text-" + i} className="mb-1 font-medium">{q.question}</legend>
          {q.options?.map((option, j) => <label id={id + "-option-" + i + "-" + j} key={j} className="flex items-start gap-2">
            <input id={id + "-input-" + i + "-" + j} name={String(i)} type={q.multiSelect ? "checkbox" : "radio"} value={option} className="mt-0.5"/>{option}
          </label>)}
          <input id={id + "-answer-" + i} name={String(i)} aria-label={"Answer to " + q.question} placeholder="Your answer" className={field}/>
        </fieldset>)}
        <Button id={id + "-submit"} size="sm" type="submit" disabled={busy || !online}>Send answers</Button>
      </form>;
    })}
    {!!queue?.length && <details id="daemon-queue" open={queue[0].failed}>
      <summary id="daemon-queue-title" className="cursor-pointer py-2 font-medium">
        {queue.length} queued {queue.length === 1 ? "message" : "messages"}{full && " · Queue full"}
      </summary>
      <ol id="daemon-queue-list" className="max-h-40 overflow-y-auto">
        {queue.map(({ turn, text, failed }) => <li id={"daemon-queued-" + turn} key={turn} className="flex items-center gap-2 py-1">
          <div id={"daemon-queued-text-" + turn} className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {failed && <p id={"daemon-queued-error-" + turn} role="alert">Delivery uncertain. Check the chat, then remove this message to continue.</p>}
            {text}
          </div>
          <Button id={"daemon-remove-" + turn} size="sm" aria-label={"Remove queued message: " + text}
            disabled={busy || !online} onClick={() => perform(async () => {
              await client.call("cancel", { chat, turn, queued: true });
              refresh(n => n + 1);
            })}>Remove</Button>
        </li>)}
      </ol>
    </details>}
    </div>
  </AgentChat>;
}
