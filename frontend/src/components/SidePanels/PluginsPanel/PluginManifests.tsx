import type { PluginPreview } from "../../../../../types/git";

interface Props {
  prefix: string;
  preview: PluginPreview;
  previous?: PluginPreview;
  select: (skills: string[]) => void;
}

export function PluginManifests({prefix,preview,previous,select}:Props) {
  return <div id={prefix+"plugins-manifests"} className="space-y-2">
    {preview.manifests.map((entry,index)=>{
      const id=prefix+"plugins-manifest-"+index;
      const prior=previous?.manifests.find(old=>old.path===entry.path);
      const added=[...entry.capabilities,...entry.requirements,...entry.events??[]].filter(value=>
        !prior?.capabilities.includes(value)&&!prior?.requirements.includes(value)&&!prior?.events?.includes(value));
      const skills=preview.skills.filter(path=>path===entry.root||path.startsWith(entry.root+"/"));
      return <section id={id} key={entry.path} className="space-y-1 break-words rounded border border-zinc-800 p-2">
        <h4 id={id+"-name"} className="font-medium">{entry.platform} · {entry.name||preview.id} {entry.version}</h4>
        <p id={id+"-path"} className="break-all text-zinc-500">{entry.path}</p>
        {entry.error&&<p id={id+"-error"} className="text-amber-300">{entry.error}</p>}
        <p id={id+"-details"}>{[...entry.capabilities,...entry.requirements].join(" · ")}</p>
        {entry.capabilities.includes("hooks") && <div id={id+"-hooks"} className="space-y-1 text-zinc-400">
          <p id={id+"-policy"}>Repository scripts are blocked. Only built-in actions can run with your settings.</p>
          {entry.events?.map((event,i)=>{
            const workflow = ["obra/superpowers","dietrichgebert/ponytail"].includes(preview.id);
            const memory = ["thedotmack/claude-mem","hindsightai/hindsight"].includes(preview.id);
            const action = workflow && ["SessionStart","UserPromptSubmit"].includes(event) ? "Optional workflow guidance"
              : memory && ["SessionStart","UserPromptSubmit"].includes(event) ? "Optional recall before prompts"
              : memory && event==="PostToolUse" ? "Optional tool capture after successful turns"
              : memory && event==="Stop" ? "Optional completed-turn capture" : "Unsupported";
            return <p id={id+"-event-"+i} key={event}>{event} · {action}</p>;
          })}
        </div>}
        {previous&&added.length>0&&<p id={id+"-added"} className="text-amber-300">New declarations · {added.join(", ")}</p>}
        {entry.root&&skills.length>0&&<button id={id+"-select"} className="text-sky-300" onClick={()=>select(skills.slice(0,40))}>Select only these skills ({Math.min(40,skills.length)})</button>}
      </section>;
    })}
    {preview.manifests.length===32&&<p id={prefix+"plugins-manifest-limit"}>Showing up to 32 manifests. Use a GitHub subfolder link to narrow the selection.</p>}
  </div>;
}
