import { useEffect, useState } from "react";
import { ArrowLeft, Check, ChevronRight, RefreshCw } from "lucide-react";
import type { PluginPreview, PluginConfig, ManagedPlugin } from "../../../../../types/git";
import { pluginCancel, pluginChange, pluginInstall, pluginPreview } from "../../../lib/git-client";
import { useAgents } from "../../../lib/stores/agents";
import { useLayout } from "../../../lib/stores/layout";
import { useTerminals } from "../../../lib/stores/terminals";
import { usePlugins } from "../../../lib/stores/plugins";
import { pluginCompatibility, pluginEnabled } from "../../../lib/plugins/configuration";
import { useSettings } from "../../../lib/stores/settings";
import { HeadroomProxy, PluginService } from "./PluginServices";
import { PluginManifests } from "./PluginManifests";
import { PluginRetention } from "./PluginRetention";
import { cn } from "../../../lib/cn";

const catalog = [
  ["obra/superpowers", "Superpowers", "Plan, debug and verify changes with guided workflows.", "Skills · Claude · Codex"],
  ["DietrichGebert/ponytail", "Ponytail", "Simplify implementation and reuse existing code.", "Skills · Claude · Codex"],
  ["headroomlabs-ai/headroom", "Headroom", "Compress and retrieve context with MCP tools.", "MCP · uvx"],
  ["HindsightAI/hindsight", "Hindsight", "Connect a project memory bank for retention and recall.", "Memory · MCP"],
  ["thedotmack/claude-mem", "Claude-Mem", "Search observations from an existing memory service.", "Memory · MCP"],
  ["microsoft/FreeHand", "FreeHand", "Launch an independent coding agent in the terminal.", "Runtime · uvx"],
].map(([source,name,description,tags])=>({source,name,description,tags,id:source.toLowerCase()}));

const button = "rounded px-2 py-1 text-xs text-zinc-200 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40";
const input = "w-full min-w-0 rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 focus:border-sky-500";
const primary = cn(button,"bg-sky-700 hover:bg-sky-600 text-white");
const heading = "text-[10px] font-semibold uppercase tracking-wide text-zinc-400";

function launch(project:string,login:boolean) {
  useTerminals.getState().add(project,project,{title:"FreeHand",command:(/windows/i.test(navigator.userAgent)?"wsl.exe --exec ":"")+"uvx --python 3.12 --from freehand-ai freehand"+(login?" login":"")});
  const layout=useLayout.getState();
  if(!layout.bottomOpen || layout.bottomCollapsed || layout.bottomTab!=="terminal") layout.toggleBottom("terminal");
}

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
  const free=id==="microsoft/freehand";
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
      <select id={prefix+"plugins-choice-"+i} className="rounded bg-zinc-800 p-1" value={String(config.overrides[key]??"")} onChange={e=>{
        const overrides={...config.overrides};
        if(e.target.value==="") delete overrides[key]; else overrides[key]=e.target.value==="true";
        void save({overrides});
      }}><option id={prefix+"plugins-inherit-"+i} value="">Inherit</option><option id={prefix+"plugins-on-"+i} value="true">Enabled</option><option id={prefix+"plugins-off-"+i} value="false">Disabled</option></select>
    </label>)}
    {!!current.selected.length && <>
      <label id={prefix+"plugins-manual-label"} className="flex gap-2"><input id={prefix+"plugins-manual"} type="checkbox" checked={config.manual} onChange={e=>save({manual:e.target.checked})}/>Only when invoked</label>
      {current.selected.some(path => (id==="obra/superpowers" && path.endsWith("/using-superpowers")) ||
        (id==="dietrichgebert/ponytail" && path.endsWith("/ponytail"))) &&
        <label id={prefix+"plugins-start-label"} className="block">Workflow guidance · {project?"Current project":"Open a project to opt in"}
          <select id={prefix+"plugins-start"} className={input} disabled={!project} value={project?config.guidance?.[project]??"off":"off"}
            onChange={e=>{
              if(!project)return;
              const guidance={...config.guidance};
              const choice=e.target.value;
              if(choice==="first"||choice==="every") guidance[project]=choice;
              else delete guidance[project];
              void save({guidance});
            }}>
            <option id={prefix+"plugins-start-off"} value="off">Manual or discovered</option>
            <option id={prefix+"plugins-start-first"} value="first">First agent prompt only</option>
            <option id={prefix+"plugins-start-every"} value="every">Every prompt</option>
          </select>
        </label>}
      <details id={prefix+"plugins-commands"}><summary id={prefix+"plugins-commands-title"}>Skill commands ({current.selected.length})</summary>
        {current.selected.map((s,i)=><p id={prefix+"plugins-slash-"+i} className="select-text break-all font-mono" key={s}>/{id}:{s.split("/").pop()||id.split("/")[1]}</p>)}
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
    {free ? <>
      <p id={prefix+"plugins-freehand-info"}>Requires uvx and Bash, inside WSL on Windows. Runs with your terminal permissions outside chat approval controls. First launch downloads FreeHand from PyPI.</p>
      <button id={prefix+"plugins-login"} className={button} disabled={!project||!enabled} onClick={()=>project&&launch(project,true)}>Log in</button>
      <button id={prefix+"plugins-launch"} className={primary} disabled={!project||!enabled} onClick={()=>project&&launch(project,false)}>Launch FreeHand</button>
    </> : <>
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
    </>}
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

export function PluginsPanel({project,instance}:{instance?:string;project:string|null}) {
  const prefix=instance?instance+"-":"";
  const {items,run,busy,error}=usePlugins();
  const activeAgent=useAgents(state=>state.active.agent);
  const [onlyActive,setOnlyActive]=useState(false);
  const [tab,setTab]=useState("Discover");
  const [query,setQuery]=useState("");
  const [preview,setPreview]=useState<PluginPreview>();
  const [selected,setSelected]=useState<string[]>([]);
  const [updates,setUpdates]=useState<Record<string,PluginPreview>>({});
  useEffect(()=>{void run("Loading");},[run]);
  const installed=items.find(p=>p.current.info.id===preview?.id);
  const featured=catalog.find(p=>p.id===preview?.id);
  const show=(info:PluginPreview)=>{
    setPreview(info);
    const saved=items.find(p=>p.current.info.id===info.id);
    setSelected(saved?saved.current.selected.filter(s=>info.skills.includes(s)):info.skills.filter(s=>s.startsWith("skills/")||!s).slice(0,40));
  };
  const changes=installed&&preview?preview.detected.filter(path=>!installed.current.info.detected.includes(path)):[];
  const inspect=(source:string)=>run("Inspecting GitHub",async()=>show(await pluginPreview(source)));
  const entries=[...catalog,...items.filter(p=>!catalog.some(c=>c.id===p.current.info.id)).map(({current:{info}})=>({id:info.id,source:info.source,name:info.id,description:"Imported from GitHub",tags:"Custom"}))];
  const visible=entries.filter(e=>(!onlyActive||items.some(p=>p.current.info.id===e.id&&pluginEnabled(p.config,project??"",activeAgent)))&&(tab==="Discover"||items.some(p=>p.current.info.id===e.id))&&(tab!=="Updates"||updates[e.id])&&Object.values(e).join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <section id={prefix+"plugins-panel"} className="flex min-h-0 flex-1 flex-col text-xs text-zinc-300">
    <header id={prefix+"plugins-header"} className="flex h-9 shrink-0 items-center gap-2 px-3">
      {preview&&<button id={prefix+"plugins-back"} aria-label="Back to plugins" disabled={!!busy} onClick={()=>setPreview(undefined)}><ArrowLeft size={15}/></button>}
      <h2 id={prefix+"plugins-title"} className={cn(heading,"flex-1")}>Plugins</h2>
      <button id={prefix+"plugins-refresh"} title="Refresh installed plugins" aria-label="Refresh installed plugins" disabled={!!busy} onClick={()=>run("Loading")}><RefreshCw size={13}/></button>
    </header>
    {busy&&<p id={prefix+"plugins-progress"} role="status" className="px-3 py-2 text-sky-300">{busy}…</p>}
    {busy==="Installing"&&<button id={prefix+"plugins-cancel-download"} className={button} onClick={()=>void pluginCancel()}>Cancel download</button>}
    {error&&<p id={prefix+"plugins-error"} role="alert" className="break-words px-3 py-2 text-red-300">{error}</p>}
    <fieldset id={prefix+"plugins-body"} disabled={!!busy} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-3 pb-5">
      {!preview ? <>
        <form id={prefix+"plugins-search"} className="flex gap-1" onSubmit={e=>{e.preventDefault();if(query.includes("/"))void inspect(query.trim());}}>
          <input id={prefix+"plugins-query"} className={input} value={query} aria-label="Search plugins or paste GitHub URL" placeholder="Search or paste GitHub URL" onChange={e=>setQuery(e.target.value)}/>
          {query.includes("/")&&<button id={prefix+"plugins-inspect"} className={primary}>Inspect</button>}
        </form>
        <div id={prefix+"plugins-tabs"} className="flex flex-wrap gap-1">{["Discover","Installed","Updates"].map(t=><button id={prefix+"plugins-tab-"+t} key={t} aria-pressed={t===tab} className={cn("rounded px-2 py-1",t===tab?"bg-zinc-800 text-sky-300":"text-zinc-400")} onClick={()=>{setTab(t);setQuery("");setOnlyActive(false);}}>{t}</button>)}</div>
        {tab==="Installed"&&<label id={prefix+"plugins-filter-label"} className="flex gap-2"><input id={prefix+"plugins-filter"} type="checkbox" checked={onlyActive} onChange={e=>setOnlyActive(e.target.checked)}/>Enabled for {activeAgent}</label>}
        {tab==="Updates"&&<button id={prefix+"plugins-check"} className={button} onClick={()=>run("Checking updates",async()=>{
          const found:Record<string,PluginPreview>={};
          for(const {current} of items){const next=await pluginPreview(current.info.source);if(next.revision!==current.info.revision)found[next.id]=next;}
          setUpdates(found);
        })}>Check for updates</button>}
        {!visible.length&&<p id={prefix+"plugins-empty"} className="text-zinc-400">{tab==="Updates"?"No updates listed.":tab==="Installed"?"No matching installations.":"No matches. Enter owner/repo to inspect GitHub."}</p>}
        {visible.map(({name,id,source,description,tags},i)=>{
          const local=items.find(p=>p.current.info.id===id);
          return <button id={prefix+"plugins-card-"+i} key={id} className="block w-full space-y-1 border-b border-zinc-800 pb-3 text-left hover:text-white" onClick={()=>local?show(updates[id]??local.current.info):inspect(source)}>
            <span id={prefix+"plugins-name-"+i} className="flex items-center gap-1 font-semibold text-zinc-100">{local&&<Check size={13} className="text-sky-400"/>}{name}<ChevronRight size={13} className="ml-auto"/></span>
            <span id={prefix+"plugins-source-"+i} className="block break-all text-[11px] text-zinc-500">{id}</span>
            <span id={prefix+"plugins-summary-"+i} className="block">{description}</span>
            <span id={prefix+"plugins-tags-"+i} className="block text-[11px] text-sky-300">{tags} {local&&(local.config.enabled?"· Enabled by default":"· Off by default")}</span>
          </button>;
        })}
      </> : <>
        <h3 id={prefix+"plugins-detail-name"} className="break-all text-sm font-semibold text-white">{featured?.name??preview.id}</h3>
        <p id={prefix+"plugins-detail-source"} className="select-text break-all text-zinc-400">{preview.id} @ {preview.revision.slice(0,10)}</p>
        <div id={prefix+"plugins-support"} className="space-y-1 rounded border border-zinc-800 p-2 text-zinc-400">
          <p id={prefix+"plugins-agents"}>Agent chat · {preview.skills.length?"Skills and mentions":"No portable skills detected"}</p>
          <p id={prefix+"plugins-ai"}>AI Chat · {preview.skills.length?"Skills only":"Unsupported"}</p>
          <p id={prefix+"plugins-requires"}>{preview.id==="microsoft/freehand"?"Terminal only · requires uvx and Bash":preview.id==="headroomlabs-ai/headroom"?"MCP clients · requires uvx · optional proxy":preview.id==="thedotmack/claude-mem"||preview.id==="hindsightai/hindsight"?"Memory · managed or existing local service":"MCP · requires an HTTP endpoint"}</p>
          {installed&&<p id={prefix+"plugins-installed-at"}>Installed {new Date(installed.current.installed*1000).toLocaleDateString()} · {installed.current.info.revision.slice(0,10)}</p>}
        </div>
        {installed&&<Configuration prefix={prefix} key={JSON.stringify([preview.id,project,installed.current.directory])} item={installed} project={project}/>}
        <h4 id={prefix+"plugins-install-title"} className={heading}>{installed?"Update or repair":"Installation preview"}</h4>
        {installed&&<button id={prefix+"plugins-review-update"} className={button} onClick={()=>inspect(installed.current.info.source)}>Review latest revision</button>}
        <p id={prefix+"plugins-permissions"}>Stores selected files in ce-ade. Enabled skills add instructions to prompts. Native hooks and repository scripts are not run.</p>
        <PluginManifests prefix={prefix} preview={preview} previous={installed?.current.info} select={setSelected}/>
        {!!changes.length&&<p id={prefix+"plugins-added"} className="break-all text-amber-300">New declarations for review · {changes.join(", ")}</p>}
        {!!preview.detected.length&&<details id={prefix+"plugins-formats"}><summary id={prefix+"plugins-format-title"}>Detected files · review only</summary><pre id={prefix+"plugins-files"} className="whitespace-pre-wrap break-all">{preview.detected.join("\n")}</pre></details>}
        {preview.skills.map((s,i)=><label id={prefix+"plugins-skill-label-"+i} key={s} className="flex items-start gap-2 break-all"><input id={prefix+"plugins-skill-"+i} type="checkbox" checked={selected.includes(s)} onChange={e=>setSelected(e.target.checked?[...selected,s]:selected.filter(x=>x!==s))}/>{s||"Root skill"}</label>)}
        {!selected.length&&<p id={prefix+"plugins-setup"} className="text-amber-300">No skills selected. This adds a configuration entry only. {preview.id==="microsoft/freehand"?"Launch with uvx after enabling.":preview.id==="headroomlabs-ai/headroom"?"Enable uvx MCP after installation.":"Supply an existing MCP endpoint after installation."}</p>}
        <button id={prefix+"plugins-install"} className={primary} onClick={()=>run("Installing",async()=>{
          const list=await pluginInstall(preview,selected);
          setUpdates(old=>{const next={...old};delete next[preview.id];return next;});
          return list;
        })}>{installed?"Apply reviewed version":"Install disabled"}</button>
        <details id={prefix+"plugins-readme"}><summary id={prefix+"plugins-readme-title"}>Repository README</summary><pre id={prefix+"plugins-readme-text"} className="select-text whitespace-pre-wrap break-words text-zinc-400">{preview.readme||"README unavailable"}</pre></details>
      </>}
    </fieldset>
  </section>;
}
