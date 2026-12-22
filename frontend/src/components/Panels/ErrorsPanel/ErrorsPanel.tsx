import { useEditor } from "../../../lib/stores/editor";
import { useFileErrors } from "../../../lib/monaco/errors";

export function ErrorsPanel({ project }: { project: string | null }) {
  const files = Object.values(useFileErrors()).filter(file => file.project === project);
  return (
    <div id="bottom-panel-errors" className="min-h-0 flex-1 overflow-auto py-1 text-xs">
      {!files.some(file => file.errors.length) && <p id="errors-empty" className="px-4 py-2 text-zinc-400">No errors reported in loaded files.</p>}
      {files.map(({ path, errors }, fileIndex) => (
        <section id={"errors-file-" + fileIndex} key={path}>
          <h3 id={"errors-title-" + fileIndex} className="px-3 py-1 font-medium text-zinc-300">{path} ({errors.length})</h3>
          {errors.map((marker, index) => (
            <button id={`error-${fileIndex}-${index}`} key={index} type="button"
              className="flex w-full items-baseline gap-2 px-5 py-1 text-left hover:bg-zinc-800"
              onClick={() => useEditor.getState().openFile(path, {
                line: marker.startLineNumber, column: marker.startColumn,
                endColumn: marker.startLineNumber === marker.endLineNumber ? marker.endColumn : undefined,
              })}>
              <span id={`error-${fileIndex}-${index}-location`} className="shrink-0 text-red-400">{marker.startLineNumber}:{marker.startColumn}</span>
              <span id={`error-${fileIndex}-${index}-message`} className="whitespace-pre-wrap text-zinc-200">{marker.message}</span>
              <span id={`error-${fileIndex}-${index}-source`} className="text-zinc-500">{marker.source} {typeof marker.code === "object" ? marker.code.value : marker.code}</span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}
