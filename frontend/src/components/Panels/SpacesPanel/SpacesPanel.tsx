import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, confirm } from "@tauri-apps/plugin-dialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ArrowUp, CloudUpload, File, Folder, Link, Plus, RefreshCw, Unplug } from "lucide-react";
import { Button } from "../../Button";
import { spaces } from "../../../lib/git-client";
import { filePath } from "../../../lib/paths";
import type { AgentDragItem } from "../../../lib/path-drag";
import { browse, objectUrl, upload, useSpaces } from "./spacesStore";

const input = "h-8 w-full min-w-0 rounded-md border border-zinc-700 bg-chrome px-2 text-xs text-zinc-100 focus:border-sky-500";
const icon = "grid size-7 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40";

function ConnectionForm({ cancel }: { cancel?: () => void }) {
  const id = "spaces-form-" + useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const get = (name: string) => String(data.get(name) ?? "").trim();
    const bucket = get("bucket");
    const endpoint = get("endpoint");
    setPending(true);
    setError("");
    try {
      const label = get("label") || bucket + " · " + new URL(endpoint).host;
      const key = await spaces.connect({
        bucket, endpoint, region: get("region"), pathStyle: data.has("pathStyle"),
        cdn: get("cdn"), accessKey: get("accessKey"), secretKey: get("secretKey"),
      });
      useSpaces.setState(state => ({ profiles: [...state.profiles, { id: key, label }] }));
      if (!useSpaces.getState().progress) void browse(key);
      cancel?.();
    } catch (reason) {
      setError(String(reason));
      setPending(false);
    }
  }
  return <form id={id} onSubmit={save} className="min-h-0 flex-1 overflow-auto px-3 pb-4" autoComplete="off">
    <fieldset className="mx-auto grid max-w-md min-w-0 gap-3" disabled={pending}>
      <legend className="pb-1 text-sm font-medium">Connect a bucket</legend>
      <p className="text-zinc-400">Use the S3 service endpoint without the bucket name. For AWS, use https://s3.us-east-1.amazonaws.com or your regional endpoint.</p>
      {[
        ["label", "Connection name (optional)", "Production assets"],
        ["endpoint", "Endpoint", "https://nyc3.digitaloceanspaces.com"],
        ["region", "Region", "nyc3"],
        ["bucket", "Bucket", "my-assets"],
        ["accessKey", "Access key ID", ""],
        ["secretKey", "Secret access key", ""],
        ["cdn", "CDN base URL (optional)", "https://assets.example.com"],
      ].map(([name, title, placeholder]) =>
        <label key={name} className="grid min-w-0 gap-1 text-zinc-300">{title}
          <input id={id + name} name={name} className={input} placeholder={placeholder}
            type={name.endsWith("Key") ? "password" : name === "endpoint" || name === "cdn" ? "url" : "text"}
            required={name !== "label" && name !== "cdn"} spellCheck={false} autoComplete="off" />
        </label>)}
      <label className="flex items-center gap-2"><input name="pathStyle" type="checkbox" />Use path-style addressing</label>
      <p className="text-zinc-400">Keys are saved in your OS credential manager. Copied URLs keep existing access rules.</p>
      {error && <p role="alert" className="text-red-400">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button id={id + "save"} variant="primary" size="sm" type="submit">{pending ? "Connecting…" : "Connect"}</Button>
        {cancel && <Button id={id + "cancel"} size="sm" onClick={cancel}>Cancel</Button>}
      </div>
    </fieldset>
  </form>;
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  const power = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** power).toFixed(1) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][power];
}

export function SpacesPanel() {
  const id = "spaces-panel-" + useId();
  const { profiles, selected, prefix, page, loading, error, progress, result, failures } = useSpaces();
  const [adding, setAdding] = useState(false);
  const [drag, setDrag] = useState(false);
  const [notice, setNotice] = useState("");
  const area = useRef<HTMLDivElement>(null);
  const form = adding || !profiles.length;
  const busy = !!progress;
  const ready = !!page && !form && !busy && !loading;

  useEffect(() => {
    const state = useSpaces.getState();
    if (state.selected && !state.page && !state.loading) void browse(state.selected, state.prefix);
  }, []);
  useEffect(() => { setNotice(""); }, [prefix, selected, progress]);
  useEffect(() => {
    setDrag(false);
    if (!ready) return;
    let disposed = false;
    const node = area.current;
    const onFiles = (event: Event) => {
      const items = (event as CustomEvent<AgentDragItem[]>).detail;
      if (items.some(item => item.folder)) {
        setNotice("Select files only. Folder uploads are not supported.");
        return;
      }
      void upload(selected, prefix, items.map(item => filePath(item.project, item.path)));
    };
    node?.addEventListener("ce-ade-spaces-drop", onFiles);
    const stop = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      const target = payload.type === "leave" ? null : document.elementFromPoint(
        payload.position.x / window.devicePixelRatio, payload.position.y / window.devicePixelRatio);
      const inside = !!target && !!area.current?.contains(target);
      setDrag(inside && payload.type !== "drop");
      if (inside && payload.type === "drop") void upload(selected, prefix, payload.paths);
    });
    return () => {
      disposed = true;
      node?.removeEventListener("ce-ade-spaces-drop", onFiles);
      void stop.then(unlisten => unlisten());
    };
  }, [ready, selected, prefix]);

  async function choose() {
    try {
      const paths = await open({ multiple: true, directory: false });
      if (paths) await upload(selected, prefix, paths);
    } catch (reason) { setNotice(String(reason)); }
  }
  async function forget() {
    try {
      if (!await confirm("Forget this connection and its saved keys? Files in the bucket will stay intact.", { title: "Spaces" })) return;
      if (useSpaces.getState().progress || useSpaces.getState().selected !== selected) return;
      await spaces.forget(selected);
      const remaining = useSpaces.getState().profiles.filter(profile => profile.id !== selected);
      useSpaces.setState({ profiles: remaining });
      void browse(remaining[0]?.id ?? "");
    } catch (reason) { setNotice(String(reason)); }
  }
  async function copy(key: string) {
    if (!page) return;
    try {
      await writeText(objectUrl(page.base, key));
      setNotice("Copied URL for " + key);
    } catch (reason) { setNotice(String(reason)); }
  }
  const empty = page && !page.folders.length && !page.objects.length;
  return <section id={id} data-spaces-panel className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-chrome text-xs text-zinc-200 [overflow-wrap:anywhere] [&_button:focus-visible]:outline-2 [&_button:focus-visible]:-outline-offset-2 [&_button:focus-visible]:outline-sky-500">
    <header className="flex h-10 shrink-0 items-center gap-1 px-3">
      <h2 className="mr-auto text-sm font-medium">Spaces</h2>
      {!form && <>
        <button id={id+"refresh"} className={icon} disabled={loading || busy} title="Refresh" aria-label="Refresh" onClick={() => void browse(selected, prefix)}><RefreshCw size={15} /></button>
        <button id={id+"add"} className={icon} disabled={busy} title="Connect a bucket" aria-label="Connect a bucket" onClick={() => setAdding(true)}><Plus size={16} /></button>
      </>}
    </header>
    {form ? <ConnectionForm cancel={profiles.length ? () => setAdding(false) : undefined} /> : <>
      <div className="flex items-center gap-1 px-3 pb-2">
        <select id={id+"bucket"} aria-label="Connection" className={input} value={selected} disabled={busy} onChange={e => void browse(e.target.value)}>
          {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
        </select>
        <button className={icon} disabled={busy} title="Forget connection" aria-label="Forget connection" onClick={forget}><Unplug size={14} /></button>
      </div>
      <div ref={area} data-spaces-drop={ready ? "" : undefined} className={"flex min-h-0 flex-1 flex-col " + (drag ? "bg-sky-500/10 outline-2 -outline-offset-2 outline-sky-500" : "")}>
        {page && <div className="flex items-center gap-1 px-2 pb-1">
          <button className={icon} disabled={!prefix || busy} aria-label="Parent folder" title="Parent folder" onClick={() => void browse(selected, prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1))}><ArrowUp size={14} /></button>
          <span className="truncate font-medium" title={page.name + "/" + prefix}>{page.name}/{prefix}</span>
        </div>}
        {page && <button id={id+"upload"} disabled={!ready} onClick={choose} className="mx-3 mb-2 flex shrink-0 flex-wrap items-center justify-center gap-2 rounded-md border border-dashed border-zinc-600 px-2 py-3 text-zinc-300 hover:border-sky-500 hover:bg-zinc-800 disabled:opacity-60">
          <CloudUpload size={16} />{drag ? "Drop to upload here" : "Drop files or choose files"}
        </button>}
        <div className="max-h-32 overflow-auto px-3 text-zinc-400" role="status">
          {loading && <p>Loading objects…</p>}
          {error && <p className="text-red-400">{error} <Button id={id+"retry"} variant="link" size="xs" onClick={() => void browse(selected, prefix)}>Retry</Button></p>}
          {progress || result}
          {failures.map((failure, i) => <p key={i} className="text-red-400">{failure}</p>)}
          {notice && <p>{notice}</p>}
        </div>
        {page && <div key={selected+prefix} className="min-h-0 flex-1 overflow-auto border-t border-zinc-800 py-1">
          {empty && !loading && <p className="px-3 py-4 text-zinc-400">No objects in this folder.</p>}
          {page.folders.map(folder => <button key={folder.prefix} disabled={busy} title={folder.prefix}
            className="flex h-8 w-full items-center gap-2 px-3 text-left hover:bg-zinc-800 disabled:opacity-50"
            onClick={() => void browse(selected, folder.prefix)}>
            <Folder size={15} className="shrink-0 text-sky-400" /><span className="truncate">{folder.prefix.slice(prefix.length)}</span>
          </button>)}
          {page.objects.map(({ key, size: bytes, lastModified }) => {
            const modified = new Date(lastModified).toLocaleString();
            return <div key={key} className="flex h-8 items-center gap-2 pr-2 pl-3 hover:bg-zinc-800 focus-within:bg-zinc-800">
              <File size={14} className="shrink-0 text-zinc-400" />
              <span className="min-w-0 flex-1 truncate" title={key + " · " + modified}>{key.slice(prefix.length)}</span>
              <span className="hidden text-zinc-400 @lg:block">{modified}</span>
              <span className="shrink-0 text-zinc-400 tabular-nums">{size(bytes)}</span>
              <button className={icon} title={"Copy URL · " + key} aria-label={"Copy URL for " + key} onClick={() => void copy(key)}><Link size={14} /></button>
            </div>;
          })}
          {page.nextContinuationToken && <Button id={id+"more"} size="sm" variant="ghost" disabled={busy || loading} className="w-full" onClick={() => void browse(selected, prefix, true)}>Load more</Button>}
        </div>}
      </div>
    </>}
  </section>;
}
