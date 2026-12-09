import { useEffect, useState } from "react";
import { fileName } from "../../lib/paths";
import { messageOf } from "../../lib/tree";
import { readBinaryFile } from "../../lib/workbench-client";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function ImagePreview({ project, path, mtimeMs }: { project: string; path: string; mtimeMs: number }) {
  const [source, setSource] = useState<string | null>(null);
  const [size, setSize] = useState(0);
  const [dimensions, setDimensions] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<"fit" | "actual">("fit");

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setDimensions(null);
    void readBinaryFile(project, path)
      .then((file) => {
        if (cancelled) return;
        setSource(`data:${file.mime};base64,${file.base64}`);
        setSize(file.size);
      })
      .catch((caught) => {
        if (!cancelled) setError(messageOf(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [project, path, mtimeMs]);

  return (
    <div id="image-preview" className="flex min-h-0 flex-1 flex-col">
      <div id="image-preview-canvas" className="checkerboard flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        {error ? (
          <p id="image-preview-error" className="text-sm text-red-300">
            {error}
          </p>
        ) : source ? (
          <img
            id="image-preview-image"
            src={source}
            alt={fileName(path)}
            onClick={() => setZoom((current) => (current === "fit" ? "actual" : "fit"))}
            onLoad={(event) => setDimensions(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)}
            className={zoom === "fit" ? "max-h-full max-w-full cursor-zoom-in object-contain" : "max-w-none cursor-zoom-out"}
          />
        ) : (
          <p id="image-preview-loading" className="text-sm text-zinc-500">
            Loading image…
          </p>
        )}
      </div>
      <div id="image-preview-footer" className="flex h-7 shrink-0 items-center gap-3 border-t border-zinc-800 px-3 text-[11px] text-zinc-500">
        <span id="image-preview-name">{fileName(path)}</span>
        {dimensions ? <span id="image-preview-dimensions">{dimensions}</span> : null}
        {size ? <span id="image-preview-size">{formatSize(size)}</span> : null}
        <span id="image-preview-zoom" className="ml-auto">
          {zoom === "fit" ? "Fit to window. Click for actual size." : "Actual size. Click to fit."}
        </span>
      </div>
    </div>
  );
}
