import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { fileContext, pathMentionToken, PROJECT_DROP_EVENT, resolveAttachedPath, type ProjectDrop } from "../../lib/agent-context";
import { foldersPresent } from "../../lib/workbench-client";
import { clipboardMediaFiles, mediaFromFile, mediaFromPath, mediaInfo, pickAttachmentPaths, releasePreview } from "../../lib/agent-media";
import { chatMentionToken } from "../../lib/agent-mentions";
import { includeProjects } from "../../lib/chat-projects";
import { useProjects } from "../../lib/stores/projects";
import { sameProject } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { dragHas, isPathDrag, readPathDrag } from "../../lib/workbench-drag";
import type { ComposerInputHandle } from "./ComposerInput";

type DroppedPath = { path: string; folder: boolean; project?: string };

export function useAgentComposerAttachments({ rootId, project, target, visible, multiProject, inputRef, insertPaths }: {
  insertPaths: (tokens: string[]) => ((token: string) => boolean) | undefined;
  rootId: string;
  project: string | null;
  target?: { agent: string; session: string };
  visible: boolean;
  multiProject: boolean;
  inputRef: RefObject<ComposerInputHandle | null>;
}) {
  const [pathOver, setPathOver] = useState(false);
  const osDropAt = useRef(0);
  const projectRef = useRef(project);
  const targetRef = useRef(target);
  targetRef.current = target;
  projectRef.current = project;

  useEffect(() => {
    if (!visible) return;
    let unlisten: (() => void) | null = null;
    let cancel = false;
    const inside = (position: { x: number; y: number }) => {
      const node = document.getElementById(rootId);
      if (!node || node.getClientRects().length === 0) return false;
      const rect = node.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      const x = position.x / scale;
      const y = position.y / scale;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "leave") {
          setPathOver(false);
          return;
        }
        const over = inside(payload.position);
        if (payload.type === "drop") {
          setPathOver(false);
          if (!over) return;
          osDropAt.current = Date.now();
          void diskDropRef.current(payload.paths);
          return;
        }
        setPathOver(over);
      })
      .then((stop) => {
        if (cancel) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [rootId, visible]);

  const rememberPaths = async (paths: string[], mention?: { token: string; wanted: () => boolean }) => {
    let error: string | null = null;
    const sourceProject = projectRef.current;
    for (const path of paths) {
      if (useAgents.getState().project !== sourceProject) return;
      if (!mediaInfo(path)) {
        useAgents.getState().addContext(fileContext(sourceProject, multiProject, path), mention?.wanted, target);
        continue;
      }
      const result = await mediaFromPath(sourceProject, path);
      if (useAgents.getState().project !== sourceProject || (mention && !mention.wanted())) {
        if ("media" in result) releasePreview(result.media.previewUrl);
        return;
      }
      if ("media" in result) useAgents.getState().addMedia({ ...result.media, mentionToken: mention?.token }, target);
      else error = result.error;
    }
    if (error) useAgents.getState().showNotice(error);
  };
  const dropPaths = (items: DroppedPath[], disk = false) => {
    const paths = items.map(({ path, folder, project: source }) => {
      const { contextPath, mediaPath } = resolveAttachedPath(project, multiProject, source, path);
      const label = contextPath || path;
      return { contextPath: label, mediaPath, folder, token: pathMentionToken(label, folder) };
    });
    const present = insertPaths(paths.map(({ token }) => token));
    if (!present && disk) {
      void rememberPaths(items.map(({ path }) => path));
      return;
    }
    for (const { contextPath, mediaPath, folder, token } of paths) {
      const wanted = present && (() => present(token));
      useAgents.getState().addContext({ path: contextPath, startLine: null, endLine: null, text: null, language: "", folder }, wanted, target);
      if (!folder && mediaInfo(mediaPath)) void rememberPaths([mediaPath], wanted ? { token, wanted } : undefined);
    }
    inputRef.current?.focus();
  };
  const dropRef = useRef(dropPaths);
  dropRef.current = dropPaths;
  const diskDrop = async (paths: string[]) => {
    const folders = await foldersPresent(paths).catch(() => []);
    if (!inputRef.current || targetRef.current !== target || projectRef.current !== project) return;
    dropPaths(paths.map((path, i) => ({ path, folder: folders[i] ?? false })), true);
  };
  const diskDropRef = useRef(diskDrop);
  diskDropRef.current = diskDrop;

  const attachFiles = async (files: File[]) => {
    let error: string | null = null;
    const sourceProject = projectRef.current;
    for (const file of files) {
      const result = await mediaFromFile(sourceProject, file);
      if (useAgents.getState().project !== sourceProject) {
        if ("media" in result) releasePreview(result.media.previewUrl);
        return;
      }
      if ("media" in result) useAgents.getState().addMedia(result.media, target);
      else error = result.error;
    }
    if (error) useAgents.getState().showNotice(error);
  };

  const pickMedia = () => {
    void pickAttachmentPaths().then((paths) => rememberPaths(paths));
  };

  const attachDroppedPath = (event: DragEvent) => {
    if (isPathDrag(event.dataTransfer.types)) {
      event.preventDefault();
      const dragged = readPathDrag(event.dataTransfer);
      setPathOver(false);
      if (!dragged?.path) return;
      dropPaths([dragged]);
      return;
    }
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    setPathOver(false);
    const paths = files.map((file) => (file as File & { path?: string }).path?.trim()).filter((path): path is string => Boolean(path));
    window.setTimeout(() => {
      if (Date.now() - osDropAt.current < 500 || targetRef.current !== target || projectRef.current !== project) return;
      if (paths.length > 0) void diskDrop(paths);
      else void attachFiles(files);
    }, 40);
  };

  useEffect(() => {
    const node = document.getElementById(rootId);
    if (!node) return;
    const attach = (event: Event) => {
      const detail = (event as CustomEvent<DroppedPath | DroppedPath[]>).detail;
      const items = Array.isArray(detail) ? detail : [detail];
      if (items.length && items.every(item => item?.path)) dropRef.current(items);
    };
    const attachProjectItem = (event: Event) => {
      const detail = (event as CustomEvent<ProjectDrop>).detail;
      const store = useAgents.getState();
      const base = { startLine: null, endLine: null, text: null, language: "" };
      if (detail.kind === "chat") {
        const { agent, session, title } = detail.chat;
        const local = !detail.closed && project && sameProject(project, detail.chat.project);
        if (local) void store.prepareSession(agent, session);
        store.addContext({
          ...base, path: chatMentionToken(agent, session),
          chat: local ? { agent, session, title } : detail.chat,
        }, undefined, target);
      } else if (detail.kind === "browser") {
        const { url, title } = detail;
        store.addPageContext({ url, title, name: title || url, selector: "html", role: "", text: url, html: "" }, target);
      } else if (detail.kind === "file") {
        dropRef.current([{ path: detail.path, folder: false }]);
      } else {
        const projects = useProjects.getState().projects;
        if (project && target && !multiProject && projects.some(p => p.localPath && sameProject(p.path, project))) {
          includeProjects(project, target.agent, target.session,
            projects.filter(p => detail.paths.some(path => sameProject(path, p.path))));
        } else {
          dropRef.current(detail.paths.map((path) => ({ path, folder: true })));
        }
      }
      inputRef.current?.focus();
    };
    node.addEventListener("ce-ade-attach-path", attach);
    node.addEventListener(PROJECT_DROP_EVENT, attachProjectItem);
    return () => {
      node.removeEventListener("ce-ade-attach-path", attach);
      node.removeEventListener(PROJECT_DROP_EVENT, attachProjectItem);
    };
  }, [rootId, project, multiProject, target, inputRef]);

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!isPathDrag(event.dataTransfer.types) && !dragHas(event.dataTransfer.types, "Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setPathOver(true);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPathOver(false);
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = clipboardMediaFiles(event.clipboardData).filter((file) => mediaInfo(file.name) || file.type.startsWith("image/") || file.type.startsWith("video/"));
    if (files.length === 0) return false;
    event.preventDefault();
    void attachFiles(files);
    return true;
  };

  return { pathOver, onDragOver, onDragLeave, onDrop: attachDroppedPath, onPaste, rememberPaths, pickMedia };
}
