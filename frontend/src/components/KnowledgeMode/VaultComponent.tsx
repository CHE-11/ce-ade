import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { listDirectory } from "@/lib/git-client";
import { VAULT_DIR } from "@/lib/knowledge-vault";
import { readVaultText } from "@/lib/knowledge-vault-io";
import { VaultFiles } from "./VaultFiles";

const folder = VAULT_DIR + "/components";
const maxFrameHeight = 1600;

export async function listVaultComponents(root: string) {
  const entries = await listDirectory(root, folder);
  return entries.filter(entry => entry.kind === "file" && /^[A-Z]\w*\.(mdx|jsx|tsx)$/.test(entry.name));
}

async function loadComponents(root: string) {
  const [compiler, { default: runtime }, names] = await Promise.all([
    import("@/lib/knowledge-mdx"), import("virtual:knowledge-runtime"), listVaultComponents(root),
  ]);
  const files = new Map(await Promise.all(names.map(async ({ name }) =>
    [name, await readVaultText(root, folder + "/" + name)] as const)));
  return { root, files, compiler, runtime };
}

type Library = Awaited<ReturnType<typeof loadComponents>>;
type Preview = { markdown: string; tags: { name: string; document?: string; error?: string }[]; error?: string };

function frameDocument(runtime: string, data: unknown) {
  // Only the bundled renderer is executable markup. Vault input is JSON, even
  // when a JSX string contains a closing script tag.
  const payload = JSON.stringify(data).replaceAll("<", "\\u003c");
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">
<style>
/* Keep the old viewport from scrolling while the parent applies a new height. */
:root{color-scheme:light dark;overflow:hidden}
body{margin:0;color:CanvasText;font:14px/1.5 system-ui;overflow-wrap:anywhere}
#content{display:flow-root;max-height:${maxFrameHeight}px;overflow:auto}
button,input{font:inherit}[role=alert]{color:orange}
</style>
<div id="content"></div><script id="modules" type="application/json">${payload}</script>
<script>${runtime.replace(/<\/script/gi, "<\\/script")}</script>`;
}

export function useVaultComponents(path: string, source: string, draft: string): Preview {
  const { root, revision } = useContext(VaultFiles);
  const enabled = !!root && /\.mdx$/i.test(path) && /<[A-Z]|^import\s/m.test(source);
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setError("");
    void loadComponents(root).then(next => {
      if (current) setLibrary(next);
    }).catch(reason => {
      if (current) setError(String(reason));
    });
    return () => { current = false; };
  }, [root, revision, enabled]);
  return useMemo<Preview>(() => {
    if (!enabled || library?.root !== root || error) return { markdown: source, tags: [], error: enabled ? error : "" };
    try {
      const { markdown, tags } = library.compiler.componentTags(source, draft);
      return { markdown, tags: tags.map(tag => {
        try {
          const data = library.compiler.compileComponent(tag, library.files);
          return { name: tag.name, document: frameDocument(library.runtime, data) };
        } catch (reason) {
          return { name: tag.name, error: String(reason) };
        }
      }) };
    } catch (reason) {
      return { markdown: source, tags: [], error: String(reason) };
    }
  }, [enabled, library, root, source, draft, error]);
}

export function VaultComponent({ id, tag }: { id: string; tag: Preview["tags"][number] }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    function resize(event: MessageEvent) {
      const node = frame.current;
      if (!node || event.source !== node.contentWindow || event.data?.type !== "knowledge-component-height") return;
      const height = event.data.height;
      if (Number.isFinite(height)) node.style.height = Math.min(maxFrameHeight, Math.max(24, height)) + "px";
    }
    window.addEventListener("message", resize);
    return () => window.removeEventListener("message", resize);
  }, []);
  if (tag.error) return <span id={id} role="alert" className="text-sm text-amber-400">{tag.error}</span>;
  return (
    <iframe
      id={id}
      ref={frame}
      title={tag.name}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="block h-16 w-full border-0"
      srcDoc={tag.document}
    />
  );
}
