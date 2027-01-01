import { filePath, isAbsolutePath, projectKey, relativeTo, sameProject } from "./paths";

type LocalProject = { id: string; name: string; path: string; localPath: boolean };
type DroppedFile = { path: string; relativePath?: string; project?: string };

export function projectFileReference(path: string) {
  const match = /^project:([^/]+)\/(.+)$/s.exec(path);
  return match ? { id: match[1], relative: match[2] } : null;
}

export function fileReferenceLabel(path: string, projects: readonly LocalProject[]) {
  const reference = projectFileReference(path);
  if (!reference) return path;
  return `${projects.find(project => project.id === reference.id)?.name ?? "Project file"} · ${reference.relative}`;
}

function fileInside(root: string, path: string) {
  const relative = projectKey(path).startsWith(projectKey(root) + "/") && relativeTo(root, path);
  return relative && relative.split("/").every(part => part && part !== "." && part !== "..") ? relative : null;
}

/** Keep references tied to the source project, not the active project when the chat is sent. */
export function droppedFileReference(detail: DroppedFile, shared: string | undefined, projects: readonly LocalProject[]) {
  const source = detail.project;
  const path = isAbsolutePath(detail.path) ? detail.path : source ? filePath(source, detail.relativePath ?? detail.path) : null;
  if (!path) return null;
  const sharedPath = shared && fileInside(shared, path);
  if (sharedPath) return `files/${sharedPath}`;

  // An absolute tab or OS drop has no source root. Use the most specific registered project.
  let match: { project: LocalProject; relative: string } | undefined;
  for (const project of projects) {
    if (!project.localPath || !project.path || (match && project.path.length <= match.project.path.length)) continue;
    const relative = fileInside(project.path, path);
    if (relative) match = { project, relative };
  }
  // A root path is not a file even when nested inside another project.
  if (!match || projects.some(project => project.localPath && sameProject(project.path, path))) return null;
  return `project:${match.project.id}/${match.relative}`;
}
