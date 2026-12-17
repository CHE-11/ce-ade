import { AppSettings } from "../src/components/Settings/AppSettings";
import { continueTranscript, useAgents } from "../src/lib/stores/agents";
import React from "react";
import { createRoot } from "react-dom/client";

import { transcriptSettings, migrationStatus, appSettings, saveAppSettings, previewAppSettings,  agentTranscripts, chatMaintenance } from "../src/lib/git-client";
import { aiChatList, aiChatSave, aiChatDelete } from "../src/lib/chat-client";
import { invoke } from "@tauri-apps/api/core";

function check(value, message) {
  if (!value) throw Error(message);
}
async function wait(predicate) {
  for(let i=0;i<200;i++) {
    const error = document.getElementById("history-folder-error");
    if(error) throw Error(error.textContent);
    if(predicate()) return;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw Error("Timeout " + predicate + " " + document.body.innerText);
}

export async function start({step,project,id,config,shared,conflicting}) {
  const settings=await appSettings();
  if(step==="offline"){
    check(settings.settingsFolder===config && settings.warning?.includes("Reconnect"),"Missing history source did not warn");
    check(await migrationStatus().then(()=>false,e=>String(e).includes("Reconnect")),"Offline source treated as empty");
    return;
  }
  if (step === "legacy" || step === "migrated") {
    check(settings.settingsFolder===config,"Custom folder lost "+settings.settingsFolder);
    const state=await migrationStatus();
    if(step==="legacy"){
      check(state.token && state.both,"Conflict not detected: "+JSON.stringify(state));
      check(!(await migrationStatus("both",state.token)).message,"Could not preserve both versions");
    }else check(!state.message,"Repeated migration");
    return;
  }
  const identity=await invoke("resolve_project_identity",{path:project});
  check(identity.id===id,"Unexpected identity");
  await invoke("bind_project_identity",{path:project,id,previous:identity.previous});
  if(step==="first" || step==="second") {
    check(settings.settingsFolder.replaceAll("\\","/").endsWith("AppData/Local/ce-ade/config"),"Wrong local default");
    check(!(await migrationStatus()).message,"Unresolved migration");
    check(await previewAppSettings(shared+"-missing").then(()=>false,()=>true),"Missing folder accepted");
    await previewAppSettings(shared);
    check((await appSettings()).settingsFolder===settings.settingsFolder,"Preview changed config");
    await saveAppSettings({...settings,settingsFolder:shared});
  }
  check((await appSettings()).settingsFolder===shared,"Config did not persist");
  check((await transcriptSettings()).path===shared,"Transcript location mismatched");
  if(step==="first"){
    const panel=createRoot(document.body);
    let browse=false, reveal="", reset=false;
    panel.render(<AppSettings folder={shared} defaultFolder={settings.defaultSettingsFolder} exePath="" version="" indexIgnoreFolder={shared}
      onBrowse={()=>{browse=true}} onRevealFolder={path=>{reveal=path}} onClearFolder={()=>{reset=true}} />);
    const byId=id=>document.getElementById(id);
    await wait(()=>byId("app-settings-browse"));
    check(!byId("history-browse") && !byId("config-sync") && !byId("app-config-remote"),"Unexpected storage controls");
    byId("app-settings-browse").focus();
    check(document.activeElement===byId("app-settings-browse"),"Browse cannot receive focus");
    byId("app-settings-browse").click();
    byId("app-settings-reveal-folder").click();
    byId("app-settings-clear").click();
    check(browse && reset && reveal===shared && byId("app-settings-folder-input").value===shared,"Folder controls failed");
    panel.unmount();
    await aiChatSave({id:"",title:"Fixture",project,provider:"vercel",model:"fixture",createdAt:1,updatedAt:1,messages:[],unread:false});
    const exported=await agentTranscripts(project,["codex"]);
    check(exported.length===1,"Missing exported transcript");
    check((await agentTranscripts(project,["codex"])).length===1,"Repeated import duplicated transcript");
  }
  const chats=await aiChatList(project);
  check(chats.length===(step==="deleted"?0:1),"Chat count "+chats.length);
  const items=await agentTranscripts(project);
  check(items.length===1 && items[0].archived && items[0].messages.length===525,"Archive or length changed");
  check(!JSON.stringify(items).includes("hidden"),"Hidden content exported");
  if(step==="restart"){
    const preview=await chatMaintenance(30);
    check(preview.expired===1 && preview.legacy.includes("X:/unlinked/legacy"),"Legacy chat was not found");
    check(await chatMaintenance(30,"stale").then(()=>false,()=>true),"Accepted stale deletion approval");
    check((await chatMaintenance(30)).expired===1,"Preview deleted data");
    await chatMaintenance(30,preview.review);
  }
  check((await chatMaintenance(30)).expired===0,"Recent chat selected for cleanup");
  if(step==="second") {
    useAgents.setState({project});
    check(!continueTranscript(project+"-other",items[0]),"Wrong project could continue");
    const name=continueTranscript(project,items[0]);
    check(name && name!=="first","Reused old provider session");
    const key="codex:"+name;
    await wait(()=>useAgents.getState().states[key]?.recordId==="new-fixture");
    const draft=useAgents.getState().composerDraft;
    check(draft?.key===key && draft.text.includes("reply 524") && draft.text.includes(items[0].id),"Wrong continuation draft");
    await aiChatDelete(chats[0].id);
    const reset=await saveAppSettings({...await appSettings(),settingsFolder:""});
    check(reset.settingsFolder===settings.defaultSettingsFolder,"Reset failed");
  }
}

