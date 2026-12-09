import { Columns2, FileText, Rows2 } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { diffDocumentPath } from "../../lib/editor-actions";
import { cn } from "../../lib/cn";
import { useEditor, type Group } from "../../lib/stores/editor";
import { readState, writeState } from "../../lib/workspace-state";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import { Breadcrumbs } from "./Breadcrumbs";
import { CodeEditor } from "./CodeEditor";
import { DiffEditorTab } from "./DiffEditorTab";
import { BinaryNotice, DiskChangedBar } from "./DocumentNotices";
import { EditorTabs } from "./EditorTabs";
import { GraphTabView, PullRequestsTabView, StashTabView } from "./GitTabs";
import { ImagePreview } from "./ImagePreview";

type Shared = {
  project: string;
  projectName: string;
  workspace: Workspace;
  ui: GitUi;
  repos: string[];
  gitToken: string;
  onReveal: (path: string) => void;
};

type GroupProps = Shared & {
  group: Group;
  focused: boolean;
  sideBySide: boolean;
  onToggleSideBySide: () => void;
};

const actionClass = "flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";

function EditorGroup({ group, focused, project, projectName, workspace, ui, repos, gitToken, onReveal, sideBySide, onToggleSideBySide }: GroupProps) {
  const tab = useEditor((state) => (group.active ? state.tabs[group.active] : undefined));
  const doc = useEditor((state) => (tab?.kind === "file" ? state.docs[tab.path] : undefined));

  let body: ReactNode = null;
  if (!tab) {
    body = (
      <div id={`editor-group-empty-${group.id}`} className="flex flex-1 items-center justify-center text-xs text-zinc-600">
        Open a file from the explorer or press Ctrl+P.
      </div>
    );
  } else if (tab.kind === "file") {
    const status = doc?.status;
    body = (
      <>
        <Breadcrumbs groupId={group.id} projectName={projectName} path={tab.path} onReveal={onReveal} />
        {doc ? <DiskChangedBar project={project} path={tab.path} doc={doc} /> : null}
        {status === "image" ? (
          <ImagePreview project={project} path={tab.path} mtimeMs={doc?.mtimeMs ?? 0} />
        ) : status === "binary" || status === "tooLarge" || status === "error" ? (
          <BinaryNotice path={tab.path} doc={doc!} onOpenExternal={() => void workspace.openChange(project, tab.path, "default")} />
        ) : (
          <CodeEditor project={project} groupId={group.id} tab={tab} focused={focused} repos={repos} gitToken={gitToken} />
        )}
      </>
    );
  } else if (tab.kind === "diff") {
    const documentPath = diffDocumentPath(tab, project);
    body = (
      <>
        <Breadcrumbs
          groupId={group.id}
          projectName={projectName}
          path={documentPath ?? tab.path}
          onReveal={onReveal}
          actions={
            <>
              <button id={`diff-layout-${group.id}`} type="button" onClick={onToggleSideBySide} className={actionClass} title="Switch diff layout">
                {sideBySide ? <Rows2 id={`diff-layout-icon-${group.id}`} size={12} /> : <Columns2 id={`diff-layout-icon-${group.id}`} size={12} />}
                {sideBySide ? "Inline" : "Side by side"}
              </button>
              {documentPath !== null && tab.status !== "deleted" ? (
                <button
                  id={`diff-open-file-${group.id}`}
                  type="button"
                  onClick={() => useEditor.getState().openFile(documentPath, { group: group.id })}
                  className={actionClass}
                  title="Open the working file"
                >
                  <FileText id={`diff-open-file-icon-${group.id}`} size={12} />
                  Open file
                </button>
              ) : null}
            </>
          }
        />
        <DiffEditorTab project={project} tab={tab} sideBySide={sideBySide} gitToken={gitToken} />
      </>
    );
  } else if (tab.kind === "graph") {
    body = <GraphTabView tab={tab} workspace={workspace} />;
  } else if (tab.kind === "prs") {
    body = <PullRequestsTabView tab={tab} workspace={workspace} ui={ui} />;
  } else {
    body = <StashTabView tab={tab} workspace={workspace} />;
  }

  return (
    <section
      id={`editor-group-${group.id}`}
      aria-label="Editor group"
      className={cn("editor-group flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900", focused && "editor-group-focused")}
      onMouseDownCapture={() => {
        if (!focused) useEditor.getState().focusGroup(group.id);
      }}
    >
      <EditorTabs group={group} focused={focused} project={project} onReveal={onReveal} />
      <div id={`editor-group-body-${group.id}`} className="flex min-h-0 flex-1 flex-col">
        {body}
      </div>
    </section>
  );
}

type AreaProps = Shared & { welcome: ReactNode };

/** One or two editor groups side by side. With no open tabs the welcome view fills the area. */
export function EditorArea(props: AreaProps) {
  const groups = useEditor((state) => state.groups);
  const activeGroup = useEditor((state) => state.activeGroup);
  const [split, setSplit] = useState(() => readState("editorSplit", 0.5));
  const [sideBySide, setSideBySide] = useState(() => readState("diffSideBySide", true));
  const containerRef = useRef<HTMLDivElement>(null);
  const empty = groups.every((group) => group.tabs.length === 0);

  if (empty) {
    return (
      <div id="editor-area" className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900">
        {props.welcome}
      </div>
    );
  }

  const toggleSideBySide = () => {
    setSideBySide((current) => {
      writeState("diffSideBySide", !current);
      return !current;
    });
  };

  const startResize = (event: ReactPointerEvent) => {
    const container = containerRef.current;
    if (!container) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    const move = (moveEvent: PointerEvent) => {
      const ratio = Math.min(0.85, Math.max(0.15, (moveEvent.clientX - rect.left) / rect.width));
      setSplit(ratio);
    };
    const up = (upEvent: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const ratio = Math.min(0.85, Math.max(0.15, (upEvent.clientX - rect.left) / rect.width));
      writeState("editorSplit", ratio);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div id="editor-area" ref={containerRef} className="flex min-h-0 min-w-0 flex-1 bg-zinc-900">
      {groups.map((group, index) => (
        <div
          id={`editor-group-slot-${group.id}`}
          key={group.id}
          className="flex min-h-0 min-w-0"
          style={groups.length > 1 ? { flexBasis: `${(index === 0 ? split : 1 - split) * 100}%`, flexGrow: 0, flexShrink: 1 } : { flex: 1 }}
        >
          {index > 0 ? (
            <div
              id="editor-group-splitter"
              role="separator"
              aria-orientation="vertical"
              onPointerDown={startResize}
              onDoubleClick={() => {
                setSplit(0.5);
                writeState("editorSplit", 0.5);
              }}
              className="splitter splitter-vertical"
            />
          ) : null}
          <EditorGroup
            {...props}
            group={group}
            focused={group.id === activeGroup}
            sideBySide={sideBySide}
            onToggleSideBySide={toggleSideBySide}
          />
        </div>
      ))}
    </div>
  );
}
