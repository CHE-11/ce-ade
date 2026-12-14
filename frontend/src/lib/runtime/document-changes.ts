import { runWhenIdle } from "../input-gate";

// Keep accumulating until the scheduled read actually starts. Replacing a
// queued idle callback would lose changes received during continuous input.
export function documentChanges(read: (paths: string[] | null) => void) {
  const paths = new Set<string>();
  let overflow = false;
  let timer: number | undefined;
  let cancel: (() => void) | undefined;

  function append(batch: string[] | null) {
    if (!batch) overflow = true;
    if (!overflow && batch) {
      for (const path of batch) {
        paths.add(path);
        if (paths.size > 2048) {
          overflow = true;
          break;
        }
      }
    }
    if (overflow) paths.clear();
    if (timer !== undefined || cancel || (!overflow && !paths.size)) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      cancel = runWhenIdle(() => {
        cancel = undefined;
        const changed = overflow ? null : [...paths];
        overflow = false;
        paths.clear();
        read(changed);
      });
    }, 250);
  }

  function reset() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
    cancel?.();
    cancel = undefined;
    paths.clear();
    overflow = false;
  }
  return { append, reset };
}
