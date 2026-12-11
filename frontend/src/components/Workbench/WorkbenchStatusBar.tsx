import { ArrowDown, ArrowUp, Braces, Database, GitBranch, Loader2, Minus, Plus, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { appVersion } from "../../lib/git-client";
import { indexingLabel, useProjectIndex } from "../../lib/stores/project-index";
import { activeTabOf, useEditor } from "../../lib/stores/editor";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { lspKey, useLsp } from "../../lib/stores/lsp";
import { useSettings } from "../../lib/stores/settings";
import { useFontZoom } from "../../lib/zoom";
import type { GitUi, Workspace } from "../../lib/use-git-ui";
import type { AppUpdates } from "../../lib/use-git-ui";
import { TaskStatusItems } from "../Tasks/TaskStatusItems";

type Props = {
  workspace: Workspace;
  ui: GitUi;
  updates: AppUpdates;
  hasProject: boolean;
  allProjects: boolean;
  onFocusAgent: () => void;
};

const ENCODING_LABELS: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-8-bom": "UTF-8 with BOM",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "windows-1252": "Windows 1252",
};

function Group({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="flex h-full items-stretch">
      {children}
    </div>
  );
}

function Item({ id, title, onClick, children, className }: { id: string; title?: string; onClick?: () => void; children: ReactNode; className?: string }) {
  const base = cn("flex h-full shrink-0 items-center gap-1 px-1.5 whitespace-nowrap", className);
  if (!onClick) {
    return (
      <span id={id} title={title} className={base}>
        {children}
      </span>
    );
  }
  return (
    <button id={id} type="button" title={title} onClick={onClick} className={cn(base, "hover:bg-zinc-800 hover:text-zinc-100")}>
      {children}
    </button>
  );
}

function CursorPosition() {
  const cursor = useEditor((state) => state.cursor);
  if (!cursor) return null;
  return (
    <Item id="status-cursor" title="Go to line (Ctrl+G)">
      Ln {cursor.line}, Col {cursor.column}
      {cursor.selected > 0 ? ` (${cursor.selected} selected)` : ""}
    </Item>
  );
}

export function WorkbenchStatusBar({ workspace, ui, updates, hasProject, allProjects, onFocusAgent }: Props) {
  const index = useProjectIndex((state) => state.status);
  const zoom = useFontZoom();
  const [version, setVersion] = useState<string | null>(null);
  const tab = useEditor((state) => activeTabOf(state));
  const doc = useEditor((state) => {
    const active = activeTabOf(state);
    return active?.kind === "file" ? state.docs[active.path] : undefined;
  });
  const project = useEditor((state) => state.project);
  const editorSettings = useSettings((state) => state.editor);
  const runtime = useAgents((state) => state.runtime);
  const activeAgent = useAgents((state) => state.active);
  const agentRunning = useAgents((state) => Boolean(state.states[sessionKey(state.active.agent, state.active.name)]?.running));
  const status = workspace.activeStatus;

  useEffect(() => {
    appVersion()
      .then(setVersion)
      .catch(() => setVersion(null));
  }, []);

  const showDoc = tab?.kind === "file" && doc?.status === "ready";
  const languageServer =
    showDoc && editorSettings.languageServersEnabled
      ? (editorSettings.languageServers.find((server) => server.enabled && server.languages.includes(doc?.language ?? "")) ?? null)
      : null;
  const liveServer = useLsp((state) => (project && languageServer ? state.servers[lspKey(project, languageServer.id)] : undefined));
  const lspProblem = liveServer?.state === "notFound" || liveServer?.state === "crashed" || liveServer?.state === "error";
  const lspTitle = liveServer?.message ? `${languageServer?.label}: ${liveServer.message}` : `${languageServer?.label ?? ""} language server`;

  return (
    <footer
      id="workbench-status-bar"
      style={{ fontSize: "var(--status-bar-text-size)", minHeight: "max(1.5rem, calc(var(--status-bar-text-size) + 0.5rem))" }}
      className="flex min-h-6 shrink-0 items-stretch justify-between border-t border-zinc-800 bg-zinc-950 leading-none text-zinc-400 select-none"
    >
      <div id="status-left" className="flex min-w-0 items-stretch gap-[var(--status-bar-group-gap)] overflow-hidden">
        {!allProjects && (status || !workspace.gitReady) ? (
          <Group id="status-group-git">
            {status ? (
              <Item
                id="status-branch"
                title="Switch or create a branch"
                onClick={workspace.activePath ? () => ui.openBranches(workspace.activePath as string) : undefined}
                className="text-zinc-300"
              >
                <GitBranch id="status-branch-icon" className="size-[1.1em]" />
                <span id="status-branch-name" className="max-w-40 truncate">
                  {status.detached ? `(${status.branch.slice(0, 7)})` : status.branch}
                  {status.dirty ? "*" : ""}
                </span>
              </Item>
            ) : null}
            {status && (status.ahead > 0 || status.behind > 0) ? (
              <Item id="status-sync" title="Pull or push" onClick={status.behind > 0 ? workspace.requestPullActive : workspace.requestPushActive}>
                <ArrowDown id="status-sync-down" className="size-[1em]" />
                <span id="status-sync-behind">{status.behind}</span>
                <ArrowUp id="status-sync-up" className="size-[1em]" />
                <span id="status-sync-ahead">{status.ahead}</span>
              </Item>
            ) : null}
            {!workspace.gitReady ? (
              <Item id="status-git-missing" className="text-amber-300" title="Install Git and make sure git is on PATH">
                <TriangleAlert id="status-git-missing-icon" className="size-[1.1em]" />
                Git missing
              </Item>
            ) : null}
          </Group>
        ) : null}
        {hasProject && !allProjects ? (
          <Group id="status-group-index">
            <Item
              id="status-index"
              title={
                index?.truncated
                  ? "The project has more files than the index limit."
                  : index?.ready
                    ? "Project file index"
                    : "Indexing the project for quick open and @ mentions"
              }
              className={index?.truncated ? "text-amber-300" : undefined}
            >
              {index?.ready ? (
                <Database id="status-index-icon" className="size-[1em]" />
              ) : (
                <Loader2 id="status-index-spinner" className="size-[1em] animate-spin" />
              )}
              <span id="status-index-label">{index?.ready ? `${index.count.toLocaleString()} files` : indexingLabel(index)}</span>
            </Item>
          </Group>
        ) : null}
        {hasProject ? (
          <Group id="status-group-agent">
            <Item
              id="status-agent"
              title={runtime?.ready ? `acpx ${runtime.acpxVersion ?? ""}${runtime.viaNpx ? " (through npx)" : ""}` : (runtime?.message ?? "Checking acpx…")}
              onClick={onFocusAgent}
              className={runtime && !runtime.ready ? "text-amber-300" : agentRunning ? "text-violet-300" : undefined}
            >
              <Sparkles id="status-agent-icon" className={agentRunning ? "size-[1em] agent-pulse" : "size-[1em]"} />
              <span id="status-agent-label">
                {runtime && !runtime.ready ? "acpx not found" : `${activeAgent.agent} · ${activeAgent.name}${agentRunning ? " · working" : ""}`}
              </span>
            </Item>
          </Group>
        ) : null}
      </div>
      {hasProject && !allProjects ? <TaskStatusItems /> : null}
      <div id="status-right" className="flex shrink-0 items-stretch gap-[var(--status-bar-group-gap)]">
        {showDoc ? (
          <Group id="status-group-editor">
            <CursorPosition />
            <Item id="status-indent">{editorSettings.insertSpaces ? `Spaces: ${editorSettings.tabSize}` : `Tab size: ${editorSettings.tabSize}`}</Item>
            <Item id="status-encoding">{ENCODING_LABELS[doc.encoding] ?? doc.encoding}</Item>
            <Item id="status-eol">{doc.eol === "crlf" ? "CRLF" : "LF"}</Item>
            {languageServer ? (
              <Item
                id="status-lsp"
                title={lspTitle}
                onClick={() => useEditor.getState().openSettings("editor")}
                className={lspProblem ? "text-amber-300" : undefined}
              >
                {liveServer?.state === "starting" || liveServer?.progress ? (
                  <Loader2 id="status-lsp-spinner" className="size-[1em] animate-spin" />
                ) : lspProblem ? (
                  <TriangleAlert id="status-lsp-warning" className="size-[1em]" />
                ) : (
                  <Braces id="status-lsp-icon" className="size-[1em]" />
                )}
                <span id="status-lsp-label" className="max-w-48 truncate">
                  {liveServer?.progress ?? (lspProblem ? `${languageServer.label}: ${liveServer?.state === "notFound" ? "not installed" : "stopped"}` : languageServer.label)}
                </span>
              </Item>
            ) : null}
            <Item id="status-language" className="capitalize">
              {doc.language}
            </Item>
          </Group>
        ) : null}
        <Group id="status-group-zoom">
          <span id="status-zoom" className="flex h-full items-center px-1">
            <button
              id="status-zoom-out"
              type="button"
              title="Smaller font (Ctrl+-)"
              aria-label="Smaller font"
              disabled={zoom.atMin}
              onClick={zoom.decrease}
              className="flex size-5 items-center justify-center rounded hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
            >
              <Minus id="status-zoom-out-icon" className="size-[1em]" />
            </button>
            <button
              id="status-zoom-reset"
              type="button"
              title="Reset font size (Ctrl+0)"
              onClick={zoom.reset}
              className="h-5 min-w-10 rounded px-1 tabular-nums hover:bg-zinc-800 hover:text-zinc-100"
            >
              {zoom.zoom}%
            </button>
            <button
              id="status-zoom-in"
              type="button"
              title="Larger font (Ctrl++)"
              aria-label="Larger font"
              disabled={zoom.atMax}
              onClick={zoom.increase}
              className="flex size-5 items-center justify-center rounded hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
            >
              <Plus id="status-zoom-in-icon" className="size-[1em]" />
            </button>
          </span>
        </Group>
        {updates.availableVersion ? (
          <Group id="status-group-version">
            <Item id="status-update" onClick={updates.showPending} className="text-sky-300" title={`Update to v${updates.availableVersion}`}>
              Update to v{updates.availableVersion}
            </Item>
          </Group>
        ) : version ? (
          <Group id="status-group-version">
            <Item id="status-version" className="text-zinc-600" title={`ce-ade ${version}`}>
              v{version}
            </Item>
          </Group>
        ) : null}
      </div>
    </footer>
  );
}
