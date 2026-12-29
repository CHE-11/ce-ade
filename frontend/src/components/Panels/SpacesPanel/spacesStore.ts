import { create } from "zustand";
import { persist } from "zustand/middleware";
import { spaces } from "../../../lib/git-client";
import type { SpacesPage } from "../../../../../types/git";

type Profile = { id: string; label: string };
type State = {
  profiles: Profile[];
  selected: string;
  prefix: string;
  page: SpacesPage | null;
  loading: boolean;
  error: string;
  progress: string;
  result: string;
  failures: string[];
};

// The sidebar and editor show the same bucket and ongoing upload. Only the
// keyring references and display labels belong in WebView storage.
export const useSpaces = create<State>()(persist((): State => ({
  profiles: [], selected: "", prefix: "", page: null, loading: false,
  error: "", progress: "", result: "", failures: [],
}), {
  name: "ce-ade.spaces.v1",
  partialize: ({ profiles, selected }) => ({ profiles, selected }),
}));

let request = 0;
export async function browse(selected: string, prefix = "", more = false) {
  const state = useSpaces.getState();
  const same = state.selected === selected && state.prefix === prefix;
  const previous = same ? state.page : null;
  const generation = ++request;
  useSpaces.setState({
    selected, prefix, page: previous, loading: !!selected, error: "",
    ...(!same && { result: "", failures: [] }),
  });
  if (!selected) return;
  try {
    const next = await spaces.list(selected, prefix, more && previous ? previous.nextContinuationToken : null);
    if (request !== generation) return;
    if (more && previous) {
      next.folders = [...previous.folders, ...next.folders];
      next.objects = [...previous.objects, ...next.objects];
    }
    useSpaces.setState({ page: next, loading: false });
  } catch (error) {
    if (request === generation) useSpaces.setState({ error: String(error), loading: false });
  }
}

export async function upload(id: string, prefix: string, paths: string[]) {
  const state = useSpaces.getState();
  if (state.progress || !paths.length || id !== state.selected || prefix !== state.prefix) return;
  const failures: string[] = [];
  useSpaces.setState({ result: "", failures: [] });
  for (const [i, path] of paths.entries()) {
    const name = path.split(/[\\/]/).pop();
    useSpaces.setState({ progress: `Uploading ${i + 1} of ${paths.length} · ${name}` });
    try {
      await spaces.upload(id, prefix, path);
    } catch (error) {
      failures.push(`${name} · ${String(error)}`);
    }
  }
  useSpaces.setState({
    progress: "", failures: [...failures],
    result: `Uploaded ${paths.length - failures.length} of ${paths.length} files.`,
  });
  await browse(id, prefix);
}

export function objectUrl(base: string, key: string) {
  if (key.split("/").some(part => part === "." || part === "..")) {
    throw new Error("Cannot copy a URL containing relative path segments.");
  }
  return base + key.split("/").map(encodeURIComponent).join("/");
}
