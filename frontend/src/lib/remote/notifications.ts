import type {Item} from "./exchange";
import type {RemoteDecision} from "../../../../types/git";
import {alertAgentApproval,alertAgentQuestion,alertAgentTurn} from "../agent-alerts";
import {useSettings} from "../stores/settings";

const visible=new Map<string,number>();
export function watchConversation(owner:string,peer:string){
  const id=owner+peer;
  visible.set(id,(visible.get(id)??0)+1);
  return ()=>{const n=visible.get(id)??0;if(n<=1)visible.delete(id);else visible.set(id,n-1);};
}
export async function notifyRemote(i:Item,decision?:RemoteDecision){
  if(i.incoming || !i.owner)return;
  const [project,agent,session]=JSON.parse(i.owner);
  const base={agent:i.config?.provider??agent,session:i.name+" · "+session,watching:visible.has(i.owner+i.peer)};
  const settings=useSettings.getState().agents;
  const event=decision?(decision.questions?"question":"approval"):i.state==="failed"?"error":i.state;
  window.dispatchEvent(new CustomEvent("companion-alert",{detail:{project,agent,session,event}}));
  if(decision?.questions)return alertAgentQuestion(settings,{...base,question:decision.questions[0].question});
  if(decision)return alertAgentApproval(settings,{...base,tool:"Remote action"});
  return alertAgentTurn(settings,{...base,prompt:i.prompt,message:i.report?.ready || i.changes?"Ready for review":i.error??null,
    status:i.state==="done"?"done":i.state==="cancelled"?"cancelled":"error"});
}
