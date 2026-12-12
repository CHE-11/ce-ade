import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fileName } from "../../lib/paths";
import { messageOf } from "../../lib/tree";
import { readBinaryFile, statPath } from "../../lib/workbench-client";

type Props = {
  id: string;
  project: string;
  path: string;
  /** Bumps when the file changes on disk so the preview reads it again. */
  mtimeMs: number;
  onOpenExternal: () => void;
};

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** PDF header can sit after a short preamble. */
function looksLikePdf(bytes: Uint8Array) {
  const limit = Math.min(bytes.length, 1024);
  for (let index = 0; index <= limit - 4; index += 1) {
    if (bytes[index] === 0x25 && bytes[index + 1] === 0x50 && bytes[index + 2] === 0x44 && bytes[index + 3] === 0x46) return true;
  }
  return false;
}

/** Renders a PDF with the webview's built-in viewer. */
export function PdfPreview({ id, project, path, mtimeMs, onOpenExternal }: Props) {
  const baseline = useRef<number | null>(null);
  const urlRef = useRef<string | null>(null);
  const shown = useRef("");
  const pathRef = useRef(path);
  const [generation, setGeneration] = useState(0);
  const [source, setSource] = useState<string | null>(null);
  const [size, setSize] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pathRef.current !== path) {
      pathRef.current = path;
      baseline.current = null;
      return;
    }
    if (baseline.current === null || mtimeMs === 0 || mtimeMs === baseline.current) return;
    baseline.current = mtimeMs;
    setGeneration((value) => value + 1);
  }, [path, mtimeMs]);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    const fileKey = `${project}\u0000${path}`;
    if (shown.current !== fileKey) {
      shown.current = fileKey;
      setSource(null);
      setSize(0);
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    }
    setError(null);
    void readBinaryFile(project, path)
      .then(async (file) => {
        if (cancelled) return;
        const bytes = decodeBase64(file.base64);
        if (!looksLikePdf(bytes)) {
          if (urlRef.current) {
            URL.revokeObjectURL(urlRef.current);
            urlRef.current = null;
          }
          setSource(null);
          setSize(file.size);
          setError("This file is not a PDF.");
          return;
        }
        const blob = new File([bytes], fileName(path), { type: "application/pdf" });
        objectUrl = URL.createObjectURL(blob);
        const stat = await statPath(project, path).catch(() => null);
        if (cancelled) return;
        if (stat?.exists) baseline.current = stat.mtimeMs;
        const previous = urlRef.current;
        urlRef.current = objectUrl;
        objectUrl = null;
        if (previous) URL.revokeObjectURL(previous);
        setSource(`${urlRef.current}#zoom=page-width`);
        setSize(file.size);
      })
      .catch((caught) => {
        if (cancelled) return;
        if (urlRef.current) {
          URL.revokeObjectURL(urlRef.current);
          urlRef.current = null;
        }
        setSource(null);
        setError(messageOf(caught));
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [project, path, generation]);

  useEffect(() => {
    return () => {
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };
  }, []);

  return (
    <div id={id} className="flex min-h-0 flex-1 flex-col">
      <div id={`${id}-stage`} aria-busy={!source && !error ? true : undefined} className="relative min-h-0 flex-1 bg-zinc-950">
        {error ? (
          <p id={`${id}-error`} className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-red-300">
            {error}
          </p>
        ) : null}
        {!source && !error ? (
          <p id={`${id}-loading`} className="absolute inset-0 flex items-center justify-center text-sm text-zinc-500">
            Loading PDF…
          </p>
        ) : null}
        {source ? (
          <iframe
            id={`${id}-frame`}
            title={fileName(path)}
            src={source}
            className="absolute inset-0 h-full w-full border-0 bg-white"
          />
        ) : null}
      </div>
      <div id={`${id}-footer`} className="flex h-7 shrink-0 items-center gap-3 border-t border-zinc-800 px-3 text-[11px] text-zinc-500">
        <span id={`${id}-name`} className="min-w-0 truncate">
          {fileName(path)}
        </span>
        {size ? (
          <span id={`${id}-size`} className="shrink-0">
            {formatSize(size)}
          </span>
        ) : null}
        <button
          id={`${id}-open`}
          type="button"
          title="Open in the default PDF app"
          onClick={onOpenExternal}
          className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <ExternalLink id={`${id}-open-icon`} size={12} />
          Open
        </button>
      </div>
    </div>
  );
}
