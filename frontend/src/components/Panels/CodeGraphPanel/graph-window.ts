// Use the same offsets for painting, restoring scroll and keyboard focus.
export function windowRange(offsets: number[], top: number, height: number) {
  const count = offsets.length - 1;
  if (count <= 60) return [0, count];
  function at(y: number) {
    let start = 0, end = count;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (offsets[mid + 1] <= y) start = mid + 1;
      else end = mid;
    }
    return start;
  }
  return [Math.max(0, at(top) - 5), Math.min(count, at(top + height) + 6)];
}

export function pageCache<T>(limit: number) {
  const entries = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>, valid: (value: T) => boolean) => {
    const pending = entries.get(key);
    if (pending) return pending;
    const forget = () => {
      if (entries.get(key) === result) entries.delete(key);
    };
    const result = read().then(value => {
      if (!valid(value)) forget();
      return value;
    }, error => {
      forget();
      throw error;
    });
    if (entries.size >= limit) entries.delete(entries.keys().next().value!);
    entries.set(key, result);
    return result;
  };
}
