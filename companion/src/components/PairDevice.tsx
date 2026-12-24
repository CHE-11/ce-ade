import {useEffect,useState} from "react";
import {CompanionShell} from "./CompanionShell";
import {directMobile,request} from "../lib/direct";
import type {Feed,MobileClient} from "../lib/hosted";

const invitation=new URLSearchParams(location.hash.slice(1)).get("pair");
if(location.hash)history.replaceState(null,"","/");

export function PairDevice(){
  const [code,setCode]=useState(invitation??"");
  const [name,setName]=useState("My phone");
  const [message,setMessage]=useState("");
  const [pending,setPending]=useState(false);
  const [paused,pause]=useState(false);
  const [paired,setPaired]=useState(!invitation);
  const [feed,setFeed]=useState<Feed>();
  const [client,setClient]=useState<MobileClient>();
  useEffect(()=>{
    if(!paired)return;
    const session=directMobile(setFeed,()=>{setPaired(false);setFeed(undefined);setCode("");},()=>pause(true));
    setClient(session.client);
    return session.stop;
  },[paired]);
  async function pair(){
    setPending(true);
    try{
      const offer=await request("pair",{code:code.trim(),name});
      setMessage("Approve "+offer.match+" in Connect on your computer.");
      for(;;){
        await new Promise(resolve=>setTimeout(resolve,1200));
        if((await request("claim",{ticket:offer.ticket})).ok)break;
      }
      setMessage("");setCode("");setPaired(true);
    }catch(e){setMessage(String(e));setCode("");}
    finally{setPending(false);}
  }
  if(paused)return <section id="pair-paused">
    <p id="pair-paused-message">This desktop disconnected your phone.</p>
    <button id="pair-reconnect" onClick={()=>location.reload()}>Reconnect</button>
  </section>;
  if(paired && feed?.me && client)return <CompanionShell direct client={client} feed={feed}
    error={message || (!feed.online?"Desktop offline":"")} disconnect={async()=>{
      try{await request("forget");location.replace("/");}catch{setMessage("Could not forget phone. Revoke it in Connect.");}
    }}/>;
  return <section id="pair-device" className="mx-auto grid max-w-sm gap-4 p-6">
    <h1 id="pair-heading" className="text-xl font-medium">Connect to ce-ade</h1>
    <p id="pair-address">{location.host}</p>
    {paired?<p id="pair-loading" role="status">Connecting… Keep ce-ade running and check your network or VPN.</p>:
    <form id="pair-form" className="grid gap-4" onSubmit={e=>{e.preventDefault();void pair();}}>
      <label id="pair-name-label" className="grid gap-2">Device name<input id="pair-name" required maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
      {(!invitation || code!==invitation)&&<label id="pair-code-label" className="grid gap-2">Code from Connect<input id="pair-code" required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" value={code} onChange={e=>setCode(e.target.value)}/></label>}
      <button id="pair-submit" disabled={pending || !name.trim()}>Request access</button>
    </form>}
    <p id="pair-message" role="status">{message}</p>
  </section>;
}
