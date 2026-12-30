import {useMemo} from "react";
import {create} from "zustand";
import type {RemoteTurnConfiguration as Config} from "../../../../types/git";
import {exchange,useComputers} from "@/lib/stores/remote-computers";
import {readState,writeState} from "@/lib/workspace-state";
import {changeSelection,selectionFor} from "@/lib/remote/selection";
import {configurationIssue} from "@/lib/remote/capabilities";

const choices=create<Record<string,Config>>(()=>({}));
export function useComposerExecution(owner:string,peer?:string) {
  const catalog=useComputers(()=>peer?exchange.catalog(peer):undefined);
  const key="execution:"+JSON.stringify([owner,peer]);
  const saved=choices(s=>s[key]);
  return useMemo(()=>{
    if(!catalog)return undefined;
    const defaults="computer-options:"+peer;
    const config=selectionFor(catalog,saved??readState<Config|undefined>(key,undefined)??readState<Config|undefined>(defaults,undefined));
    function update(patch:Partial<Config>){
      const next=changeSelection(config,patch);
      choices.setState({[key]:next});
      writeState(key,next);
    }
    return {config,update,catalog,saveDefault:()=>writeState(defaults,{...config,copy:false}),issue:configurationIssue(config,catalog)};
  },[catalog,key,saved]);
}
export type Execution = NonNullable<ReturnType<typeof useComposerExecution>>;
