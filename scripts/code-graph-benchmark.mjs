import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const rust = "desktop/src-tauri/src/", ui = "desktop/frontend/src/";
const client = ui+"lib/workbench-client.ts", index = rust+"index.rs", lib = rust+"lib.rs";
const agents = rust+"agents.rs", workbench = ui+"pages/Workbench.page.tsx";

// Independent answer keys. Search never receives the expected file names or line numbers.
export const tasks = [
  ["definition", "Where is indexProject implemented and what does it invoke?",
    ["function indexProject"], [[client,"function indexProject"],[client,'invoke<IndexStatus>("index_project"']]],
  ["ipc", "Trace index_project from React through registration to Rust.",
    ["indexProject(", "index_project"], [[workbench,"indexProject(root)"],[client,'"index_project"'],
    [lib,"async fn index_project"],[lib,"index_project,"],[lib,"index::index_project("],[index,"pub fn index_project"]]],
  ["callers", "Find all callers of apply_watcher_changes, including test sites.",
    ["apply_watcher_changes("], [[rust+"watcher.rs","crate::index::apply_watcher_changes"],
    [index,"super::apply_watcher_changes",3]]],
  ["types", "Which source files define or consume IndexStatus?",
    ["IndexStatus"], [index,lib,"desktop/types/workbench.ts",client,workbench,ui+"lib/stores/project-index.ts",
    ui+"components/StatusBar/WorkbenchStatusBar.tsx",ui+"components/Panels/ExplorerPanel/ExplorerPanel.tsx"]
    .map(path=>[path,"IndexStatus"])],
  ["permissions", "Identify the Rust agent permission module and direct dependents.",
    ["agent_permissions", "fn auto_decision"], [[rust+"agent_permissions.rs","fn auto_decision"],
    [lib,"mod agent_permissions"],...[agents,"tasks.rs","agents/protection.rs","codemode/mod.rs","codemode/journal.rs"]
    .map(path=>[path===agents?path:rust+path,"agent_permissions::"])]],
  ["mcp", "How does mcp_args combine, filter and write agent servers?",
    ["fn mcp_args"], ["fn mcp_args","merge_servers(","task_bridge::server","browser::agent_server",
    "agent_questions::agent_server","computer::agent_server","codemode::register","retain(mcp_endpoint_open)",
    "write_mcp_config(&path"].map(s=>[agents,s])],
  ["tests", "Locate the seven index traversal, cancellation, watcher and ignore tests.",
    ["fn cancelled_index_walk","fn invalidation_","fn non_structural_","fn the_walk_","fn project_index_"],
    ["cancelled_index_walk_returns_no_files","invalidation_cancels_an_inflight_index",
    "non_structural_and_ignored_directory_events_do_not_invalidate_index","the_walk_honors_gitignore",
    "the_walk_honors_global_index_ignore_rules","project_index_rules_extend_and_override_application_rules",
    "project_index_ignore_combines_legacy_and_current_rules"].map(s=>[index,"fn "+s])]
];

export function stats(values) {
  if (!values.length || !values.every(x=>Number.isFinite(x) && x>=0)) throw Error("Invalid samples");
  const v = [...values].sort((a,b)=>a-b), n=v.length;
  return {n, median:(v[Math.floor((n-1)/2)]+v[Math.floor(n/2)])/2, p95:v[Math.ceil(.95*n)-1]};
}

function inventory() {
  const args = ["--files","--no-config","--ignore-file",".ce-ade/ignore/.agentignore",
    "--ignore-file",".ce-ade/ignore/.indexignore","-g","*.{rs,ts,tsx,js,jsx,mts,cts,mjs,cjs}",
    "desktop/frontend/src","desktop/types","desktop/src-tauri/src"];
  return execFileSync("rg",args,{cwd:root,encoding:"utf8"}).trim().split(/\r?\n/)
    .map(path=>path.replaceAll("\\","/")).sort();
}

function source(path) {
  const file = realpathSync(resolve(root,path));
  if (!file.startsWith(root+sep)) throw Error("Path outside benchmark root");
  return readFileSync(file,"utf8").split(/\r?\n/);
}

export function investigate([id,,terms,key], files, read=source, graph=null) {
  const start=performance.now();
  let bytes=0, reads=0, scanned=0;
  const pages=new Map(), evidence=new Map();
  // A graph site already identifies a line. Fetch nearby context, merging
  // overlapping reads. The MCP investigation needs the full function body.
  const ranges=new Map();
  if(graph) {
    const authorized=new Set(files);
    for(const reply of graph) {
      bytes+=Buffer.byteLength(JSON.stringify(reply));
      for(const {path,line,site} of reply.items) {
        if(!authorized.has(path)||!Number.isSafeInteger(line)||line<1) throw Error("Invalid graph location");
        // A single site answers occurrence questions. Tracing behavior still
        // requires reading surrounding source, even when the site is present.
        if(typeof site==="string" && !["definition","ipc","mcp"].includes(id)) {
          if(!evidence.has(path)) evidence.set(path,new Map());
          evidence.get(path).set(line,site);
          continue;
        }
        if(!ranges.has(path)) ranges.set(path,[]);
        ranges.get(path).push([Math.max(0,line-4),line+(id==="mcp"?80:5)]);
      }
    }
  }
  for(const [path,windows] of ranges) {
    let current;
    for(const [start,end] of windows.sort((a,b)=>a[0]-b[0])) {
      if(current && start<=current[1]+4) current[1]=Math.max(current[1],end);
      else {
        current=[start,end];
        pages.set(path+":"+start,[path,current]);
      }
    }
  }
  for (const term of graph?[]:terms) {
    const hits=[];
    for (const path of files) {
      const lines=read(path);
      scanned++;
      lines.forEach((line,i)=>{
        if (!line.includes(term)) return;
        hits.push([path,i+1,line]);
        const page=Math.floor(i/80);
        pages.set(path+":"+page,[path,page]);
        if (id==="mcp") pages.set(path+":"+(page+1),[path,page+1]);
      });
    }
    bytes+=Buffer.byteLength(JSON.stringify(hits));
  }
  for (const [path,page] of pages.values()) {
    const [start,end]=Array.isArray(page)?page:[page*80,page*80+80];
    const lines=read(path).slice(start,end);
    reads++;
    bytes+=Buffer.byteLength(lines.join("\n"));
    if (!evidence.has(path)) evidence.set(path,new Map());
    lines.forEach((line,i)=>evidence.get(path).set(start+i+1,line));
  }
  const localMs=performance.now()-start;
  const answers=key.map(([path,needle,count])=>{
    const locations=[...evidence.get(path)??[]].filter(([,line])=>line.includes(needle)).map(([n])=>n);
    return {path,needle,locations,found:count===undefined?locations.length>0:locations.length===count};
  });
  return {id,searchCalls:graph?0:terms.length,graphCalls:graph?.length??0,fileReads:reads,scanned,bytes,estimatedTokens:Math.ceil(bytes/4),
    localMs,inferenceMs:null,answers,complete:answers.every(a=>a.found)};
}

function measure(run) {
  const cpu=process.cpuUsage(), start=performance.now();
  const value=run();
  const elapsedMs=performance.now()-start, used=process.cpuUsage(cpu);
  return {value,elapsedMs,cpuMs:(used.user+used.system)/1000,rssBytes:process.memoryUsage.rss()};
}

export function benchmark(n=10) {
  const files=inventory(), digest=createHash("sha256");
  for(const path of files) digest.update(JSON.stringify([path,source(path)]));
  const report={kind:"scripted source discovery",node:process.version,platform:process.platform,
    digest:digest.digest("hex"),files:files.length,answers:{},runs:{}};
  for(const cache of ["freshInventory","reusedInventory"]) {
    const rows=[];
    for(let i=0;i<n;i++) {
      const setup=measure(()=>cache==="freshInventory"?inventory():files);
      if(JSON.stringify(setup.value)!==JSON.stringify(files)) throw Error("Inventory changed");
      const run=measure(()=>tasks.map(task=>investigate(task,setup.value)));
      const row={inventoryMs:setup.elapsedMs,cpuMs:run.cpuMs+setup.cpuMs,rssBytes:run.rssBytes,
        elapsedMs:run.elapsedMs,searchCalls:0,fileReads:0,bytes:0,estimatedTokens:0};
      for(const {id,answers,complete,localMs,...metrics} of run.value) {
        if(!complete) throw Error("Missing evidence for "+id+": "+JSON.stringify(answers.filter(a=>!a.found)));
        report.answers[id]={...metrics,answers};
        row[id+"Ms"]=localMs;
        for(const k of ["searchCalls","fileReads","bytes","estimatedTokens"]) row[k]+=metrics[k];
      }
      rows.push(row);
    }
    report.runs[cache]=Object.fromEntries(Object.keys(rows[0]).map(k=>[k,stats(rows.map(r=>r[k]))]));
  }
  const after=createHash("sha256");
  for(const path of inventory()) after.update(JSON.stringify([path,source(path)]));
  if(after.digest("hex")!==report.digest) throw Error("Source changed during sampling");
  return report;
}

function snapshot() {
  const files=inventory(), hash=createHash("sha256");
  for(const path of files) hash.update(JSON.stringify([path,source(path)]));
  return {files,digest:hash.digest("hex")};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv[2]==="--inventory") console.log(JSON.stringify(snapshot()));
  else if(process.argv[2]==="--graph") {
    const {digest,replies}=JSON.parse(readFileSync(0,"utf8"));
    const current=snapshot();
    if(current.digest!==digest) throw Error("Graph source changed");
    const results=tasks.map(task=>{
      const control=investigate(task,current.files);
      const graph=investigate(task,current.files,source,replies[task[0]]);
      if(!control.complete) throw Error("Incomplete control "+task[0]);
      const compact=({complete,searchCalls,graphCalls,fileReads,bytes,localMs,answers})=>
        ({complete,searchCalls,graphCalls,fileReads,bytes,localMs,missing:answers.filter(a=>!a.found).map(a=>a.needle)});
      return {id:task[0],control:compact(control),graph:compact(graph)};
    });
    if(snapshot().digest!==digest) throw Error("Source changed");
    console.log(JSON.stringify({digest,results}));
  } else console.log(JSON.stringify(benchmark(),null,2));
}
