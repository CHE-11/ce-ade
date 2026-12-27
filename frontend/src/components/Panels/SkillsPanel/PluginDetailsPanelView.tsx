import { Combobox } from "@/components/Combobox";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { PluginPreview, PluginConfig, ManagedPlugin } from "../../../../../types/git";
import { pluginChange, pluginInstall, pluginPreview } from "../../../lib/git-client";
import { useAgents } from "../../../lib/stores/agents";
import { usePlugins } from "../../../lib/stores/plugins";
import { pluginCompatibility, pluginEnabled, pluginSkillLabel } from "../../../lib/plugins/configuration";
import { useSettings } from "../../../lib/stores/settings";
import { HeadroomProxy, PluginService } from "./PluginServices";
import { PluginStatus, previewFolder } from "./PluginListPanelView";
import { PluginManifests } from "./PluginManifests";
import { PluginRetention } from "./PluginRetention";
import { cn } from "../../../lib/cn";

const button = "rounded px-2 py-1 text-xs text-zinc-200 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40";
const input = "w-full min-w-0 rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 focus:border-sky-500";
const primary = cn(button,"bg-sky-700 hover:bg-sky-600 text-white");
const heading = "text-[10px] font-semibold uppercase tracking-wide text-zinc-400";

function Configuration({item,project,prefix}:{prefix:string;item:ManagedPlugin;project:string|null}) {
  const {run}=usePlugins();
  const {config,current,previous}=item;
  const {id}=current.info;
  const active=useAgents(s=>s.active.agent);
  const runtime=useAgents(s=>s.runtime);
  const custom=useSettings(s=>s.agents.customAgents);
  const manualServers=useSettings(s=>s.agents.mcpServers);
  const otherPlugins=usePlugins(s=>s.items);
  const [alias,setAlias]=useState(config.serverName);
  const serverName="plugin-"+(alias||id.replace(/[/.]/g,"-"));
  const collision=manualServers.some(s=>s.name.toLowerCase()===serverName.toLowerCase()) ||
    otherPlugins.some(p=>p.current.info.id!==id&&p.config.mcp&&("plugin-"+(p.config.serverName||p.current.info.id.replace(/[/.]/g,"-"))).toLowerCase()===serverName.toLowerCase());
  const [target,setTarget]=useState("");
  const agent=target.trim()||active;
  const candidates=Array.from(new Set([active,...runtime?.builtinAgents??[],...custom.map(a=>a.name),"aichat"]));
  const [url,setUrl]=useState(project?config.endpoints[project]??"":"");
  const [remove,setRemove]=useState(false);
  const save=(patch:Partial<PluginConfig>)=>run("Saving",()=>pluginChange(id,"save",{...config,...patch}));
  const scopes=[["agent:"+agent,"Agent"],...(project?[["project:"+project,"Project"],["both:"+agent+":"+project,"Project + agent"]]:[])];
  const enabled=pluginEnabled(config,project??"",agent);
  const [copied,setCopied]=useState(false);
  const claude=id==="thedotmack/claude-mem";
  const [memory,setMemory]=useState(config.memory[project??""]??{port:claude?37777:8888,bank:"",capture:false,recall:false,tools:false,files:false});
  const headroom=id==="headroomlabs-ai/headroom";
  return <div id={prefix+"plugins-config"} className="space-y-2">
    <details id={prefix+"plugins-scope-list"}><summary id={prefix+"plugins-scope-title"}>Overrides ({Object.keys(config.overrides).length})</summary>
      {Object.entries(config.overrides).map(([scope,on],i)=><p id={prefix+"plugins-rule-"+i} key={scope} className="break-all text-zinc-400">{scope} · {on?"On":"Off"}</p>)}
    </details>
    <h3 id={prefix+"plugins-enabled-title"} className={heading}>Availability</h3>
    <label id={prefix+"plugins-global-label"} className="flex gap-2"><input id={prefix+"plugins-global"} type="checkbox" checked={config.enabled} onChange={e=>save({enabled:e.target.checked})}/>Enable by default</label>
    <datalist id={prefix+"plugins-agents-list"}>{candidates.map((name,i)=><option id={prefix+"plugins-agent-"+i} key={name} value={name}/>)}</datalist>
    <input id={prefix+"plugins-agent"} list={prefix+"plugins-agents-list"} className={input} aria-label="Agent ID" placeholder={active} value={target} onChange={e=>setTarget(e.target.value)}/>
    <p id={prefix+"plugins-effective"} className="break-all text-zinc-400">{agent} · {enabled?"Enabled":"Disabled"} · {project??"All projects"}</p>
    <p id={prefix+"plugins-compatibility"} className="text-zinc-400">{pluginCompatibility(agent, !!runtime?.ready, runtime?.builtinAgents ?? [], custom.map(a=>a.name), item.current.selected.length>0)}</p>
    {(headroom||claude||id==="hindsightai/hindsight")&&<PluginService prefix={prefix} id={id} port={headroom?8787:memory.port}/>}
    {scopes.map(([key,label],i)=><label id={prefix+"plugins-scope-"+i} key={key} className="flex items-center justify-between gap-1">{label}
      <Combobox id={prefix+"plugins-choice-"+i} value={String(config.overrides[key]??"")} onValueChange={picked =>{
        const overrides={...config.overrides};
        if(picked==="") delete overrides[key]; else overrides[key]=picked==="true";
        void save({overrides});
      }}><option id={prefix+"plugins-inherit-"+i} value="">Inherit</option><option id={prefix+"plugins-on-"+i} value="true">Enabled</option><option id={prefix+"plugins-off-"+i} value="false">Disabled</option></Combobox>
    </label>)}
    {!!current.selected.length && <>
      <label id={prefix+"plugins-manual-label"} className="flex gap-2"><input id={prefix+"plugins-manual"} type="checkbox" checked={config.manual} onChange={e=>save({manual:e.target.checked})}/>Only when invoked</label>
      {current.selected.some(path => (id==="obra/superpowers" && path.endsWith("/using-superpowers")) ||
        (id==="dietrichgebert/ponytail" && path.endsWith("/ponytail"))) &&
        <label id={prefix+"plugins-start-label"} className="block">Workflow guidance · {project?"Current project":"Open a project to opt in"}
          <Combobox id={prefix+"plugins-start"} className="w-full" disabled={!project} value={project?config.guidance?.[project]??"off":"off"}
            onValueChange={picked =>{
              if(!project)return;
              const guidance={...config.guidance};
              const choice=picked;
              if(choice==="first"||choice==="every") guidance[project]=choice;
              else delete guidance[project];
              void save({guidance});
            }}>
            <option id={prefix+"plugins-start-off"} value="off">Manual or discovered</option>
            <option id={prefix+"plugins-start-first"} value="first">First agent prompt only</option>
            <option id={prefix+"plugins-start-every"} value="every">Every prompt</option>
          </Combobox>
        </label>}
      <details id={prefix+"plugins-commands"}><summary id={prefix+"plugins-commands-title"}>Skill commands ({current.selected.length})</summary>
        {current.selected.map((s,i)=><p id={prefix+"plugins-slash-"+i} className="select-text break-all font-mono" key={s}>/{id}:{pluginSkillLabel(id,s)}</p>)}
      </details>
    </>}
    {project&&(claude||id==="hindsightai/hindsight")&&<details id={prefix+"plugins-memory"}>
      <summary id={prefix+"plugins-memory-title"}>Local memory · Current project</summary>
      <div id={prefix+"plugins-memory-fields"} className="space-y-2 py-2">
        <label id={prefix+"plugins-port-label"}>Local service port<input id={prefix+"plugins-port"} className={input} type="number" min="1024" max="65535" value={memory.port} onChange={e=>setMemory({...memory,port:Number(e.target.value)})}/></label>
        <label id={prefix+"plugins-bank-label"}>Shared bank (optional)<input id={prefix+"plugins-bank"} className={input} placeholder="Isolated by project" value={memory.bank} onChange={e=>setMemory({...memory,bank:e.target.value})}/></label>
        <p id={prefix+"plugins-memory-info"}>Uses the first enabled provider for each action. Recall may send prompts to the service. Stored data stays there after uninstall.</p>
        <label id={prefix+"plugins-recall-label"} className="flex gap-2"><input id={prefix+"plugins-recall"} type="checkbox" checked={memory.recall} onChange={e=>setMemory({...memory,recall:e.target.checked})}/>Recall before agent prompts</label>
        <label id={prefix+"plugins-capture-label"} className="flex gap-2"><input id={prefix+"plugins-capture"} type="checkbox" checked={memory.capture} onChange={e=>setMemory({...memory,capture:e.target.checked})}/>Save prompts and answers after successful turns</label>
        <label id={prefix+"plugins-tools-label"} className="flex gap-2"><input id={prefix+"plugins-tools"} type="checkbox" checked={memory.tools} onChange={e=>setMemory({...memory,tools:e.target.checked})}/>Save tool output text, including any sensitive content</label>
        <label id={prefix+"plugins-files-label"} className="flex gap-2"><input id={prefix+"plugins-files"} type="checkbox" checked={memory.files} onChange={e=>setMemory({...memory,files:e.target.checked})}/>Save attached file selections</label>
        <button id={prefix+"plugins-save-memory"} className={button} disabled={!Number.isInteger(memory.port)||memory.port<1024||memory.port>65535||!/^[a-zA-Z0-9_-]*$/.test(memory.bank)} onClick={()=>save({memory:{...config.memory,[project]:memory}})}>Save memory settings</button>
        {!claude && config.memory[project]?.port === memory.port && config.memory[project]?.bank === memory.bank &&
          <PluginRetention prefix={prefix} project={project} key={JSON.stringify([project,memory.port,memory.bank])}/>}
      </div>
    </details>}
    {headroom&&project&&<HeadroomProxy prefix={prefix} project={project} enabled={config.compress.includes(project)} change={on=>save({compress:on?[...config.compress,project]:config.compress.filter(p=>p!==project)})}/>}
    <>
      <h3 id={prefix+"plugins-mcp-title"} className={heading}>MCP · New sessions</h3>
      <label id={prefix+"plugins-alias-label"} className="block break-all">Server name · {serverName}
        <input id={prefix+"plugins-alias"} className={input} placeholder="Optional alias" maxLength={48} value={alias} onChange={e=>setAlias(e.target.value)}/>
      </label>
      {collision&&<p id={prefix+"plugins-conflict"} className="text-amber-300">This name is in use. Choose a different alias. Project servers take precedence.</p>}
      <button id={prefix+"plugins-save-alias"} className={button} disabled={collision||alias===config.serverName||!/^[a-zA-Z0-9_-]*$/.test(alias)} onClick={()=>save({serverName:alias})}>Save alias</button>
      <p id={prefix+"plugins-mcp-note"} className="text-zinc-400">{headroom?"Uses uvx to download and run headroom-ai[mcp] 0.46.0.":"Connect a trusted HTTP MCP endpoint for this project. Use a dedicated memory bank. No credentials in URLs."}</p>
      {!headroom && project && <input id={prefix+"plugins-endpoint"} className={input} placeholder="https://host/mcp" aria-label="Project MCP URL" value={url} onChange={e=>setUrl(e.target.value)}/>}
      {!headroom && !project && <p id={prefix+"plugins-no-project"}>Open a project to configure a server.</p>}
      {!headroom && project && <button id={prefix+"plugins-save-url"} className={button} onClick={()=>{
        const endpoints={...config.endpoints};
        if(url.trim()) endpoints[project]=url.trim(); else delete endpoints[project];
        void save({endpoints});
      }}>Save endpoint</button>}
      <label id={prefix+"plugins-mcp-label"} className="flex gap-2"><input id={prefix+"plugins-mcp"} type="checkbox" checked={config.mcp} disabled={!config.mcp&&!headroom&&(!project||!config.endpoints[project])} onChange={e=>save({mcp:e.target.checked})}/>Enable MCP for configured projects</label>
    </>
    <div id={prefix+"plugins-maintenance"} className="flex flex-wrap gap-1">
      <button id={prefix+"plugins-diagnostics"} className={button} onClick={()=>run("Copying diagnostics", async()=>{
        await navigator.clipboard.writeText(JSON.stringify({id,revision:current.info.revision,installed:current.installed,enabled,
          skills:current.selected.length,mcp:config.mcp,endpointConfigured:!!project&&!!config.endpoints[project],
          memoryConfigured:!!project&&!!config.memory[project],rollbackAvailable:!!previous},null,2));
        setCopied(true);
      })}>{copied?"Copied":"Copy diagnostics"}</button>
      {previous&&<button id={prefix+"plugins-rollback"} className={button} onClick={()=>run("Rolling back",()=>pluginChange(id,"rollback"))}>Restore {previous.info.revision.slice(0,7)}</button>}
      <button id={prefix+"plugins-remove"} className={cn(button,"text-red-300")} onClick={()=>remove?run("Removing",()=>pluginChange(id,"remove")):setRemove(true)}>{remove?"Confirm uninstall":"Uninstall"}</button>
      {remove&&<button id={prefix+"plugins-cancel-remove"} className={button} onClick={()=>setRemove(false)}>Cancel</button>}
    </div>
  </div>;
}

interface Props {
  sid: (id: string) => string;
  preview: PluginPreview;
  project: string | null;
  onBack: () => void;
  onPreview: (preview: PluginPreview) => void;
  onInstalled: (id: string) => void;
}

/** Review, install, update and configure one plugin. Mount with a key for the plugin and revision. */
export function PluginDetailsPanelView({sid,preview,project,onBack,onPreview,onInstalled}:Props) {
  const prefix=sid("");
  const {items,run,busy}=usePlugins();
  const installed=items.find(p=>p.current.info.id===preview.id);
  const local = preview.source.startsWith("local:");
  const needsFolder = preview.source === "local:";
  const review = () => run("Inspecting plugin", async () => {
    const next = local ? await previewFolder() : await pluginPreview(preview.source);
    if (!next) return;
    if (next.id !== preview.id) throw new Error("Select the original plugin folder or add this one from the plugin list.");
    onPreview(next);
  });
  const [selected,setSelected]=useState<string[]>(()=>installed
    ? installed.current.selected.filter(s=>preview.skills.includes(s))
    : preview.skills.filter(s=>s.startsWith("skills/")||!s).slice(0,40));
  const changes=installed?preview.detected.filter(path=>!installed.current.info.detected.includes(path)):[];
  return <section id={prefix+"plugins-panel"} aria-labelledby={prefix+"plugins-detail-title"} className="flex min-h-0 flex-1 flex-col text-xs text-zinc-300">
    <header id={prefix+"plugins-detail-header"} className="flex h-8 shrink-0 items-center gap-1 pr-3 pl-2">
      <button id={prefix+"plugins-back"} type="button" autoFocus aria-label="Back to skills and plugins" title="Back to skills and plugins" disabled={!!busy} onClick={onBack} className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:outline-sky-500 disabled:opacity-40"><ArrowLeft id={prefix+"plugins-back-icon"} size={14}/></button>
      <h2 id={prefix+"plugins-detail-title"} className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Plugin</h2>
    </header>
    <PluginStatus sid={sid}/>
    <fieldset id={prefix+"plugins-body"} disabled={!!busy} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-3 pb-5">
      <h3 id={prefix+"plugins-detail-name"} className="break-all text-sm font-semibold text-white">{preview.id}</h3>
      <p id={prefix+"plugins-detail-source"} className="select-text break-all text-zinc-400">{preview.id} @ {preview.revision.slice(0,10)}</p>
      <div id={prefix+"plugins-support"} className="space-y-1 rounded border border-zinc-800 p-2 text-zinc-400">
        <p id={prefix+"plugins-agents"}>Agent chat · {preview.skills.length?"Skills and mentions":"No portable skills detected"}</p>
        <p id={prefix+"plugins-ai"}>AI Chat · {preview.skills.length?"Skills only":"Unsupported"}</p>
        <p id={prefix+"plugins-requires"}>{local ? "Local copy · no MCP endpoint needed for skills" : preview.id==="headroomlabs-ai/headroom"?"MCP clients · requires uvx · optional proxy":preview.id==="thedotmack/claude-mem"||preview.id==="hindsightai/hindsight"?"Memory · managed or existing local service":"MCP · requires an HTTP endpoint"}</p>
        {installed&&<p id={prefix+"plugins-installed-at"}>Installed {new Date(installed.current.installed*1000).toLocaleDateString()} · {installed.current.info.revision.slice(0,10)}</p>}
      </div>
      {installed&&<Configuration prefix={prefix} key={JSON.stringify([preview.id,project,installed.current.directory])} item={installed} project={project}/>}
      <h4 id={prefix+"plugins-install-title"} className={heading}>{installed?"Update or repair":"Installation preview"}</h4>
      {installed && <button id={prefix+"plugins-review-update"} className={button} onClick={review}>
        {local ? "Choose folder to review changes" : "Review latest revision"}
      </button>}
      {local && !needsFolder && <p id={prefix+"plugins-local-path"} className="select-text break-all text-zinc-400">
        {preview.source.slice("local:".length)}
      </p>}
      {installed && local && !needsFolder && <p id={prefix+"plugins-local-review"} className="text-amber-300">
        Applying this folder replaces the installed selection for {preview.id} and resets its settings.
      </p>}
      <p id={prefix+"plugins-permissions"}>Stores selected files in ce-ade. Enabled skills add instructions to prompts. Native hooks and repository scripts are not run.</p>
      <PluginManifests prefix={prefix} preview={preview} previous={installed?.current.info} select={setSelected}/>
      {!!changes.length&&<p id={prefix+"plugins-added"} className="break-all text-amber-300">New declarations for review · {changes.join(", ")}</p>}
      {!!preview.detected.length&&<details id={prefix+"plugins-formats"}><summary id={prefix+"plugins-format-title"}>Detected files · review only</summary><pre id={prefix+"plugins-files"} className="whitespace-pre-wrap break-all">{preview.detected.join("\n")}</pre></details>}
      {preview.skills.map((s,i)=><label id={prefix+"plugins-skill-label-"+i} key={s} className="flex items-start gap-2 break-all"><input id={prefix+"plugins-skill-"+i} type="checkbox" disabled={needsFolder} checked={selected.includes(s)} onChange={e=>setSelected(e.target.checked?[...selected,s]:selected.filter(x=>x!==s))}/>{s||"Root skill"}</label>)}
      {local && !needsFolder && (selected.length === 0 || selected.length > 40) && (
        <p id={prefix+"plugins-local-selection"} role="status" className="text-amber-300">Choose between 1 and 40 skills to install.</p>
      )}
      {!local&&!selected.length&&<p id={prefix+"plugins-setup"} className="text-amber-300">No skills selected. This adds a configuration entry only. {preview.id==="headroomlabs-ai/headroom"?"Enable uvx MCP after installation.":"Supply an existing MCP endpoint after installation."}</p>}
      {!needsFolder && <button id={prefix+"plugins-install"} className={primary} disabled={local && (!selected.length || selected.length > 40)} onClick={()=>run("Installing",async()=>{
        const list=await pluginInstall(preview,selected);
        onInstalled(preview.id);
        const saved = list.find(item => item.current.info.id === preview.id);
        if (local && saved) onPreview(saved.current.info);
        return list;
      })}>{installed?"Apply reviewed version":"Install disabled"}</button>}
      <details id={prefix+"plugins-readme"}><summary id={prefix+"plugins-readme-title"}>{local ? "Plugin README" : "Repository README"}</summary><pre id={prefix+"plugins-readme-text"} className="select-text whitespace-pre-wrap break-words text-zinc-400">{preview.readme||"README unavailable"}</pre></details>
    </fieldset>
  </section>;
}
