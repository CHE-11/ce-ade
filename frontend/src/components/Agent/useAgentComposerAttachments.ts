import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";
import { PROJECT_DROP_EVENT, type ProjectDrop } from "../../lib/agent-context";
import { clipboardMediaFiles, mediaFromFile, mediaFromPath, mediaInfo, pickMediaPaths, releasePreview } from "../../lib/agent-media";
import { chatMentionToken } from "../../lib/agent-mentions";
import { joinPath, projectKey, relativeTo, sameProject } from "../../lib/paths";
import { useAgents } from "../../lib/stores/agents";
import { dragHas, isPathDrag, readPathDrag } from "../../lib/workbench-drag";
import type { ComposerInputHandle } from "./ComposerInput";

export function useAgentComposerAttachments({ rootId, project, target, visible, multiProject, inputRef }: {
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
  const rememberPathsRef = useRef<(paths: string[], loose: boolean) => void | Promise<void>>(() => undefined);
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
          void rememberPathsRef.current(payload.paths, true);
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

  const rememberPaths = async (paths: string[], loose: boolean) => {
    let error: string | null = null;
    const sourceProject = projectRef.current;
    for (const path of paths) {
      const result = await mediaFromPath(sourceProject, path);
      if (useAgents.getState().project !== sourceProject) {
        if ("media" in result) releasePreview(result.media.previewUrl);
        return;
      }
      if ("media" in result) useAgents.getState().addMedia(result.media, target);
      else if (!loose || mediaInfo(path)) error = result.error;
    }
    if (error) useAgents.getState().showNotice(error);
  };
  rememberPathsRef.current = rememberPaths;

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
    void pickMediaPaths().then((paths) => rememberPaths(paths, false));
  };

  const attachDroppedPath = (event: DragEvent) => {
    if (isPathDrag(event.dataTransfer.types)) {
      event.preventDefault();
      const dragged = readPathDrag(event.dataTransfer);
      setPathOver(false);
      if (!dragged?.path) return;
      const sourceProject = dragged.project;
      const crossProject = Boolean(sourceProject && (!project || projectKey(sourceProject) !== projectKey(project)));
      const contextPath = crossProject ? joinPath(sourceProject!, dragged.path) : dragged.path;
      useAgents.getState().addContext({ path: contextPath, startLine: null, endLine: null, text: null, language: "", folder: dragged.folder }, undefined, target);
      if (!dragged.folder && mediaInfo(dragged.path)) {
        const mediaPath = sourceProject ? joinPath(sourceProject, dragged.path) : multiProject ? dragged.path : project ? joinPath(project, dragged.path) : dragged.path;
        void rememberPaths([mediaPath], true);
      }
      return;
    }
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    setPathOver(false);
    const paths = files.map((file) => (file as File & { path?: string }).path?.trim()).filter((path): path is string => Boolean(path));
    if (paths.length > 0) {
      void rememberPaths(paths, true);
      return;
    }
    window.setTimeout(() => {
      if (Date.now() - osDropAt.current < 500) return;
      void attachFiles(files);
    }, 40);
  };

  useEffect(() => {
    const node = document.getElementById(rootId);
    if (!node) return;
    const attach = (event: Event) => {
      const detail = (event as CustomEvent<{ path: string; folder: boolean; project: string }>).detail;
      if (!detail?.path) return;
      const crossProject = Boolean(detail.project && (!project || projectKey(detail.project) !== projectKey(project)));
      const contextPath = crossProject ? joinPath(detail.project, detail.path) : detail.path;
      useAgents.getState().addContext({ path: contextPath, startLine: null, endLine: null, text: null, language: "", folder: detail.folder }, undefined, target);
      if (!detail.folder && mediaInfo(detail.path)) {
        const mediaPath = detail.project ? joinPath(detail.project, detail.path) : multiProject ? detail.path : project ? joinPath(project, detail.path) : detail.path;
        void rememberPathsRef.current([mediaPath], true);
      }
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
        const path = project && !multiProject ? relativeTo(project, detail.path) ?? detail.path : detail.path;
        store.addContext({ ...base, path }, undefined, target);
        if (mediaInfo(detail.path)) void rememberPathsRef.current([detail.path], true);
      } else {
        for (const path of detail.paths) store.addContext({ ...base, path, folder: true }, undefined, target);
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
