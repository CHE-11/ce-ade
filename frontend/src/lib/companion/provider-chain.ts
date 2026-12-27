import { readState, writeState } from "../workspace-state";

export async function identity(...parts: unknown[]) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}

const chainKey = (id: string) => "companion-provider-chain:" + id;

// Older switches stored a list on the root. A desktop queue may know only
// the current segment, so follow links from the end of that list too.
export function chain(id: string): string[] {
  const seen = new Set([id]);
  const result: string[] = [];
  for (;;) {
    const ids = readState<unknown>(chainKey(result.at(-1) ?? id), []);
    if (!Array.isArray(ids) || !ids.length || !ids.every(i => typeof i === "string")) return result;
    for (const next of ids) {
      if (seen.has(next)) return result;
      seen.add(next);
      result.push(next);
    }
  }
}

export function linkProvider(source: string, destination: string) {
  writeState(chainKey(source), [destination]);
}
