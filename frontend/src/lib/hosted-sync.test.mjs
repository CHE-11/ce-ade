import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import ts from "typescript";

test("remembered enrollment waits for its chat and delivers with the panel closed", async()=>{
  const code=await readFile(new URL("../../../companion/src/components/Hosted.tsx",import.meta.url),"utf8");
  const js=ts.transpileModule(code,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022
  }}).outputText;
  const state=[],effects=[],sent=[],writes=[];
  let i=0,timer,identity="another";
  const react={
    useState(value){const slot=i++;if(!(slot in state)) state[slot]=value;
      return [state[slot],v=>{state[slot]=v;}];},
    useRef(value){const slot=i++;return state[slot]??={current:value};},
    useCallback:fn=>fn,useEffect:fn=>effects.push(fn),
  };
  const api={
    start(events){
      api.events=events;
      events.state({kind:"desktop",me:"office",online:true,peers:[{device:"phone",session:"now"}]},"");
      return ()=>{};
    },
    publish:async(peer,thread,chat)=>{if(chat)writes.push({device:peer.device,thread});},
  };
  const jsx=()=>null;
  const mocks={react,"react/jsx-runtime":{jsx,jsxs:jsx},"../lib/hosted":{connect:async()=>api}};
  const exports={};
  new Function("require","exports","setTimeout","setInterval",js)(name=>mocks[name],exports,fn=>{timer=fn;},()=>0);
  const props={
    sources:{"Agent Chat":()=>({identity,chat:{messages:[]},send:text=>{sent.push(text);return true;}})},
    vault:async()=>JSON.stringify({grant:{identity:"original",label:"Agent Chat",thread:"one",remote:true}}),
    render:()=>null,
  };
  const render=()=>{i=0;effects.length=0;exports.Hosted(props);};
  render();
  effects.forEach(run=>run());
  await new Promise(resolve=>setImmediate(resolve));
  render();
  effects.slice(2).forEach(run=>run());
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes,[]);
  assert.deepEqual(sent,[]);
  assert.equal(await api.events.command("one","blocked","before",()=>true),false);
  identity="original";
  timer();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes,[{device:"phone",thread:"one"}]);
  assert.equal(await api.events.command("one","test","after",()=>true),true);
  assert.deepEqual(sent,["test"]);
});

const source = await readFile(new URL("../components/Panels/CompanionPanel/CompanionPanel.tsx", import.meta.url),"utf8");
const {outputText} = ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.ReactJSX, target:ts.ScriptTarget.ES2022
}});

test("desktop picker separates a fixed selection from future projects and edits the live grant", async () => {
  const projects = ["a","b"].map(id => ({id,name:"Same",path:"folder/"+id,localPath:true}));
  const slots = [], controls = new Map();
  let index, saved;
  function jsx(type, props) {
    if (props.id) controls.set(props.id, props);
    return props;
  }
  const imports = {
    react:{useState(value) {
      const i = index++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], next => { slots[i] = next; }];
    }},
    "react/jsx-runtime":{jsx,jsxs:jsx},
    "@/lib/stores/projects":{useProjects:select => select({projects})},
  };
  const exports = {};
  new Function("require","exports",outputText)(name => imports[name],exports);
  function render() {
    controls.clear();
    index = 0;
    exports.SharingControls({sources:{},grant:saved,save:next => { saved = next; }});
  }
  function change(id, target) {
    controls.get(id).onChange({target});
    render();
  }
  render();
  change("sharing-scope",{value:"selected"});
  assert.equal(controls.get("sharing-apply").disabled,true);
  change("sharing-search",{value:"folder/b"});
  controls.get("sharing-select-all").onClick();
  render();
  change("sharing-create",{checked:true});
  assert.equal(controls.get("sharing-send").checked,true);
  controls.get("sharing-apply").onClick();
  assert.deepEqual(saved.scope,{projects:["b"],ai:false});
  const thread = saved.thread;
  render();
  change("sharing-scope",{value:"all"});
  change("sharing-ai",{checked:true});
  change("sharing-send",{checked:false});
  controls.get("sharing-apply").onClick();
  assert.equal(saved.thread,thread);
  assert.equal(saved.access.create,false);
  assert.deepEqual(saved.scope,{projects:"all",ai:true});
});

function fixture() {
  const sent=[];
  const chat={recordId:"record",queue:[],items:[{kind:"user",text:"hello"},{kind:"tool",text:"private"}]};
  const agents={active:{agent:"agent",name:"chat"},states:{chat},attachments:{},project:"project",
    send:(text,target)=>sent.push([text,target])};
  function session(id) {
    const state={project:id,phase:"idle",draft:"",attachments:[],
      conversation:{project:id,id,title:"example",messages:[{role:"user",text:"hello",attachments:["secret"]}]},
      setDraft:text=>{state.draft=text;},send:()=>sent.push([state.draft,id])};
    return {useAiChat:{getState:()=>state}};
  }
  const sidebar=session("sidebar"), mode=session("unfiled");
  const imports={
    react:{useLayoutEffect:fn=>fn()},
    "react/jsx-runtime":{jsx:(type,props)=>props},
    "@/lib/stores/agents":{useAgents:{getState:()=>agents},sessionKey:(_,name)=>name},
    "@/lib/stores/ai-chat":{defaultChat:sidebar},
    "../../../../../companion/src/components/Hosted":{},
    "@/lib/companion/desktop":{desktopBridge:()=>()=>{}},
  };
  const exports={};
  new Function("require","exports",outputText)(name=>imports[name],exports);
  exports.useCompanionSession(mode);
  return {sent,chat,sidebar,mode,agents,read:exports.companionSources()};
}

test("Agent Chat targets the active record and excludes tools, busy chats and received transcripts",()=>{
  const {read,chat,agents,sent}=fixture();
  const current=read["Agent Chat"];
  const first=current();
  assert.deepEqual(first.chat.messages,[{role:"You",text:"hello"}]);
  first.send("reply");
  assert.deepEqual(sent,[["reply",{agent:"agent",session:"chat"}]]);
  agents.project="another";
  assert.notEqual(current().identity,first.identity);
  chat.running={};
  assert.equal(current().send,undefined);
  chat.synced={};
  assert.equal(current(),undefined);
});

for(const [surface,key] of [["AI Chat","sidebar"],["Chat Mode","mode"]]) {
  test(surface+" targets only its own session and protects drafts and attachments",()=>{
    const f=fixture();
    const read=f.read[surface], state=f[key].useAiChat.getState();
    assert.deepEqual(read().chat.messages,[{role:"user",text:"hello"}]);
    state.draft="unsent";
    assert.equal(read().send,undefined);
    state.draft="";
    state.attachments=["file"];
    assert.equal(read().send,undefined);
    state.attachments=[];
    read().send("continue");
    assert.deepEqual(f.sent,[["continue",state.project]]);
    state.project="other";
    assert.equal(read(),undefined);
  });
}
