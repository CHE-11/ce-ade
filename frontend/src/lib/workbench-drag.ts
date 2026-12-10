export const TOOL_MIME = "application/x-ce-ade-tool";
export const QUEUE_MIME = "application/x-ce-ade-queue";
export const PATH_MIME = "application/x-ce-ade-path";
export const TAB_MIME = "application/x-ce-ade-tab";

const PATH_DRAG_PREFIX = "ce-ade-path:";

let pathDrag: { path: string; folder: boolean } | null = null;

/** A real media type. A colon is not a legal character, and the browser drops the format. */
export function toolMime(tool: string) {
  return `application/x-ce-ade-tool-${tool}`;
}

export function dragHas(types: Iterable<string> & { includes?: (value: string) => boolean; contains?: (value: string) => boolean }, mime: string) {
  if (!types) return false;
  if (typeof types.includes === "function" && types.includes(mime)) return true;
  if (typeof types.contains === "function" && types.contains(mime)) return true;
  for (const type of types) {
    if (type === mime) return true;
  }
  return false;
}

/** Explorer row drag. `copyMove` so a text field can accept it; a move-only drag is cancelled there. */
export function writePathDrag(data: DataTransfer, path: string, folder: boolean) {
  pathDrag = { path, folder };
  data.setData(PATH_MIME, path);
  data.setData("text/plain", `${PATH_DRAG_PREFIX}${folder ? "1" : "0"}:${path}`);
  data.effectAllowed = "copyMove";
}

export function endPathDrag() {
  pathDrag = null;
}

export function isPathDrag(types?: Iterable<string> & { includes?: (value: string) => boolean; contains?: (value: string) => boolean } | null) {
  if (pathDrag) return true;
  return types ? dragHas(types, PATH_MIME) : false;
}

export function readPathDrag(data: DataTransfer | null) {
  if (data) {
    try {
      const plain = data.getData("text/plain");
      if (plain.startsWith(PATH_DRAG_PREFIX)) {
        const body = plain.slice(PATH_DRAG_PREFIX.length);
        const folder = body.startsWith("1:");
        const path = body.slice(2);
        if (path) return { path, folder };
      }
      const custom = data.getData(PATH_MIME);
      if (custom) return { path: custom, folder: pathDrag?.path === custom && pathDrag.folder };
    } catch {
      // getData throws outside dragstart and drop.
    }
  }
  return pathDrag;
}
