import { useEffect, useMemo, useState } from "react";
import { requestDiff, type DiffResults } from "./diff-jobs";

export function useDiff<K extends keyof DiffResults>(kind: K, left: string, right: string, enabled: boolean) {
  const token = useMemo(() => ({}), [kind, left, right, enabled]);
  const [done, setDone] = useState<{ token: object; result: DiffResults[K] | null }>();
  useEffect(() => {
    if (!enabled) {
      setDone(undefined);
      return;
    }
    return requestDiff(kind, left, right, result => setDone({ token, result }),
      () => setDone({ token, result: null }));
  }, [kind, left, right, enabled, token]);
  return { result: done?.token === token ? done.result : null, failed: done?.token === token && done.result === null };
}
