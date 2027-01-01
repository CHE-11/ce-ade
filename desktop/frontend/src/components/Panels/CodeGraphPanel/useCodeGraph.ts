import {useEffect,useState} from "react";
import {listen} from "@tauri-apps/api/event";
import {codeGraphStatus, graphPanel} from "@/lib/git-client";
import type { CodeGraphStatus,GraphRequest,GraphReply } from "../../../../../types/git";

export function useStatus(project:string,revision:number){
 const [status,set]=useState<CodeGraphStatus>();
 const [error,fail]=useState(false);
 useEffect(()=>{
 let live=true,seq=0,timer:number|undefined;
 async function read(){
 if(!live)return;
 window.clearTimeout(timer);
 const id=++seq;
 try{const s=await codeGraphStatus(project);
 if(live&&id===seq){set(s);fail(false);
 if(["waiting","indexing","updating"].includes(s.state))timer=window.setTimeout(read,500);}
 }catch{if(live&&id===seq){set(undefined);fail(true)}}
 }
 const off=listen("code-graph-status",read);
 void off.then(read,read);
 return ()=>{live=false;window.clearTimeout(timer);void off.then(f=>f(),()=>{})}
 },[project,revision]);
 return {status,error};
}

export function useQuery(project:string,request:GraphRequest|null,version:string){
 const token=JSON.stringify([project,request,version]);
 const [result,set]=useState<{token:string;value:GraphReply}>();
 useEffect(()=>{
 if(!request)return;
 const activity = request.op === "activity";
 let live = true;
 let reading = false;
 let timer: number | undefined;

 function schedule(delay: number) {
   window.clearTimeout(timer);
   if (live && !reading && !(activity && document.hidden)) {
     timer = window.setTimeout(run, delay);
   }
 }
 const run = async () => {
   if (!live || reading || (activity && document.hidden)) return;
   reading = true;
   try {
     const value = await graphPanel(project, request);
     if (live) set({token, value});
   } catch {
     if (live) set({token, value: {unavailable: true}});
   } finally {
     reading = false;
     // Schedule from completion so a slow read cannot overwrite a newer result.
     if (activity && live) schedule(2500);
   }
 };
 const onVisibility = () => schedule(0);
 if (activity) document.addEventListener("visibilitychange", onVisibility);
 schedule(request.op === "search" ? 160 : 0);
 return () => {
   live = false;
   window.clearTimeout(timer);
   if (activity) document.removeEventListener("visibilitychange", onVisibility);
 };
 },[token]);
 return result?.token===token?result.value:undefined;
}
