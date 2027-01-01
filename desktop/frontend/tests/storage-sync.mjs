import { tmpdir } from "node:os";
// Use the same hidden Tauri harness as project-relink, with two isolated homes.
import { build } from "vite";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { run, windowsHarness } from "../../../scripts/native-test-harness.mjs";

const output = await build({
  configFile: false,
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    write: false, minify: false,
    lib: { entry: fileURLToPath(new URL("storage-sync.jsx", import.meta.url)), name: "StorageFixture", formats: ["iife"] },
  },
});
const code = output[0].output.find(item => item.type === "chunk").code;
const exe = windowsHarness();
const home = () => mkdtempSync(join(tmpdir(), "storage-profile-"));
const a = home(), b = home(), conflicting = home();
const shared = mkdtempSync(join(tmpdir(),"storage-chats-"));
const id = "1f4209ca-a0da-4936-8cb4-9be5f35a535d";
function stage(profile, step) {
  console.log("Storage", step);
  const project = join(profile, "work");
  const config = join(profile, "config");
  for (const dir of [config, join(project, ".ce-ade"), join(profile, ".acpx", "sessions")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, ".ce-ade", "ade.json"), JSON.stringify({ project_id: id }));
  if (step === "first") {
    const messages = Array.from({length: 525}, (_,i) => ({Agent:{content:[{Text:"reply "+i},{Thought:"hidden"}]}}));
    writeFileSync(join(profile, ".acpx", "sessions", "test1.json"), JSON.stringify({
      acpx_record_id:"test1",agent_command:"codex-acp",cwd:project,name:"first",closed:true,title:"Archived",messages,
    }));
  }
  const input = { shared, conflicting, project, id, config, step };
  const finish = 'const finish = error => window.__TAURI_INTERNALS__.invoke("relink_finished", {error});';
  writeFileSync(join(profile,"stage.js"), finish+"try {"+code+"\nStorageFixture.start("+JSON.stringify(input)+").then(()=>finish(''),e=>finish(String(e.stack||e)));}catch(e){finish(String(e.stack||e))}");
  run(exe, ["--ignored","--exact","project_relink_test::native_storage","--nocapture"], false, {
    ...process.env, USERPROFILE:profile,HOME:profile,TMP:profile,TEMP:profile,
  });
}
stage(a,"first");
assert.deepEqual(readdirSync(shared).sort(),["ai-chat","ce-ade.css","ce-ade.json","skills-and-plugins"]);
const chats = join(shared,"ai-chat","conversations");
const existing = JSON.parse(readFileSync(join(chats,readdirSync(chats)[0]),"utf8"));
const expired={...existing,id:"aaaaaaaaaaaaaaaa",project:"X:/unlinked/legacy",updatedAt:10};
writeFileSync(join(chats,expired.id+".json"),JSON.stringify(expired));
stage(a,"restart");
assert.equal(JSON.parse(readFileSync(join(chats,existing.id+".json"),"utf8")).title, existing.title);
const record = join(a,".acpx","sessions","test1.json");
const before = readFileSync(record,"utf8");
stage(b,"second");
stage(a,"deleted");
assert.equal(readFileSync(record,"utf8"),before);
assert.equal(readdirSync(join(b,".acpx","sessions")).length,0);
assert.equal(readdirSync(join(shared,"ai-chat","agents",id)).length,1);
const legacy=home();
const root=join(legacy,"config");
const old=join(legacy,"separate");
const local=join(legacy,"AppData","Local","ce-ade-dev");
const write=(file,data)=>{
  mkdirSync(join(file,".."),{recursive:true});
  writeFileSync(file,JSON.stringify(data));
};
write(join(legacy,"settings.json"),{settingsFolder:root,conversationFolder:old});
write(join(root,"ce-ade.json"),{fontZoom:110});
stage(legacy,"offline");
assert.equal(JSON.parse(readFileSync(join(legacy,"settings.json"),"utf8")).conversationFolder,old);
const filename=existing.id+".json";
write(join(root,"ai-chat","conversations",filename),existing);
write(join(old,"ai-chat","conversations",filename),{...existing,title:"Other machine"});
write(join(old,"agents",id,"fixture.json"),{version:1,projectId:id,id:"fixture",agent:"codex",archived:false,title:"Saved",messages:[]});
write(join(local,"local","plugins","packages","123","fixture.json"),{ok:true});
write(join(local,"local","plugins","registry.json"),[{current:{info:{id:"fixture/test",revision:"1",source:"fixture/test",skills:[],detected:[],readme:""},installed:1,directory:"123",selected:[]},config:{enabled:true,endpoints:{"private-project":"https://example.org"}}}]);
write(join(root,"temp","plans","fixture.json"),{ok:true});
write(join(root,"state","workspace-state.json"),{installed:true});
write(join(root,"state-dev","workspace-state.json"),{dev:true});
stage(legacy,"legacy");
stage(legacy,"migrated");
assert.equal(readdirSync(join(root,"ai-chat","conversations")).length,2);
assert.equal(readdirSync(join(old,"ai-chat","conversations")).length,1);
assert.equal(readdirSync(join(root,"ai-chat","agents",id)).length,1);
assert.equal(readdirSync(join(root,"skills-and-plugins","plugins","packages")).length,1);
assert.ok(!readFileSync(join(root,"skills-and-plugins","plugins","registry.json"),"utf8").includes("private-project"));
assert.ok(readFileSync(join(local,"state","workspace-state.json"),"utf8").includes("installed"));
assert.ok(readFileSync(join(local,"state-dev","workspace-state.json"),"utf8").includes("dev"));
assert.ok(readFileSync(join(local,"temp","plans","fixture.json"),"utf8").includes("ok"));
console.log("Storage profiles passed");

