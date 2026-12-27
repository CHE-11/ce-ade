import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { FsChanged } from "../../../../types/workbench";
import { vaultIndexUpdate } from "@/lib/git-client";
import { buildNote, replaceNotes, type VaultNote } from "@/lib/knowledge-index";
import { loadVaultIndex, reloadVaultNotes } from "@/lib/knowledge-vault-io";
import { projectKey } from "@/lib/paths";
import { knowledgeDirty, setKnowledgeWikiNotes, type KnowledgeDocument } from "./KnowledgeModeEditor";

type Options = {
  root: string | null | undefined;
  visible: boolean;
  docs: KnowledgeDocument[];
  /** Folders inside the vault that hold no notes, such as the trash. */
  hidden: () => string[];
  onError: (message: string) => void;
  /** Files changed on disk. Null when there were too many to list. */
  onChanged: (paths: string[] | null) => void;
};

/**
 * The notes of the open vault. Disk changes reload only the files they name, and open drafts are
 * laid over the result in memory, so typing never reads the vault again.
 */
export function useVault({ root, visible, docs, hidden, onError, onChanged }: Options) {
  const [notes, setNotes] = useState<VaultNote[]>([]);
  const [indexing, setIndexing] = useState(false);
  /** Grows when the search index has caught up with a change. */
  const [revision, setRevision] = useState(0);
  const notesRef = useRef(notes);
  const latest = useRef({ root, docs, hidden, onError, onChanged });
  latest.current = { root, docs, hidden, onError, onChanged };
  /** What is on disk. `loaded` is false until the first full read. */
  const disk = useRef<{ root: string; notes: readonly VaultNote[]; loaded: boolean }>({ root: "", notes: [], loaded: false });
  const shown = useRef<{ base: readonly VaultNote[]; drafts: Map<string, string> }>({ base: [], drafts: new Map() });
  /** Paths waiting to be read. "all" reads the whole vault. */
  const waiting = useRef<Set<string> | "all">(new Set());
  const working = useRef<Promise<void> | null>(null);

  function publish() {
    const base = disk.current.notes;
    const open = new Map(latest.current.docs.map(doc => [projectKey(doc.path), doc]));
    const changed: VaultNote[] = [];
    if (open.size) {
      for (const note of base) {
        const doc = open.get(projectKey(note.absolute));
        if (doc && doc.draft !== note.text) changed.push(buildNote(note.path, note.absolute, doc.draft, knowledgeDirty(doc) ? Date.now() : doc.file.mtimeMs));
      }
    }
    const last = shown.current;
    if (last.base === base && last.drafts.size === changed.length && changed.every(note => last.drafts.get(note.path) === note.text)) return;
    shown.current = { base, drafts: new Map(changed.map(note => [note.path, note.text])) };
    const next = changed.length ? replaceNotes(base, changed) : [...base];
    notesRef.current = next;
    setNotes(next);
    setKnowledgeWikiNotes(next);
  }

  async function read(vault: string, paths: string[] | null) {
    const folders = latest.current.hidden();
    const known = disk.current.root === vault ? disk.current.notes : [];
    const some = paths && disk.current.root === vault && disk.current.loaded ? await reloadVaultNotes(vault, known, paths, folders) : null;
    const next = some ?? await loadVaultIndex(vault, {}, known, folders);
    if (projectKey(latest.current.root ?? "") !== projectKey(vault)) return;
    disk.current = { root: vault, notes: next, loaded: true };
    publish();
    // Search says so itself when the index cannot be used.
    void vaultIndexUpdate(vault, some ? paths : null).catch(() => undefined).finally(() => setRevision(count => count + 1));
  }

  async function work() {
    setIndexing(true);
    // `working` is set after this call starts, so it must not finish before then.
    await Promise.resolve();
    try {
      while (waiting.current === "all" || waiting.current.size) {
        const batch = waiting.current;
        waiting.current = new Set();
        const vault = latest.current.root;
        if (vault) await read(vault, batch === "all" ? null : [...batch]);
      }
    } catch (caught) {
      latest.current.onError(String(caught));
    } finally {
      working.current = null;
      setIndexing(false);
    }
  }

  /** Reads the named files again, or the whole vault. Resolves when `notesRef` is up to date. */
  function refresh(paths: readonly string[] | null = null): Promise<void> {
    if (!paths) waiting.current = "all";
    else if (waiting.current !== "all") for (const path of paths) waiting.current.add(path);
    working.current ??= work();
    return working.current;
  }

  useEffect(() => {
    disk.current = { root: "", notes: [], loaded: false };
    publish();
  }, [root]);

  useEffect(() => {
    if (!visible || !root) return;
    let timer = 0;
    let changed: Set<string> | null = new Set();
    const stop = listen<FsChanged>("fs-changed", ({ payload }) => {
      if (payload.project && projectKey(payload.project) !== projectKey(root)) return;
      if (payload.overflow) changed = null;
      else for (const path of payload.paths) changed?.add(path);
      if (changed && !changed.size) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const paths = changed && [...changed];
        changed = new Set();
        void refresh(paths);
        latest.current.onChanged(paths);
      }, 250);
    });
    return () => { window.clearTimeout(timer); void stop.then(unlisten => unlisten()); };
  }, [root, visible]);

  useEffect(() => {
    const timer = window.setTimeout(publish, 300);
    return () => window.clearTimeout(timer);
  }, [docs]);

  return { notes, notesRef, indexing, revision, refresh };
}
