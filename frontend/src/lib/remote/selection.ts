import type { RemoteTurnConfiguration as Config } from "../../../../types/git";
import type { CatalogPacket } from "./capabilities";

export function selectionFor(catalog:CatalogPacket, saved?:Config):Config {
  if(saved) return {...saved,capabilityRevision:catalog.revision};
  return {provider:catalog.providers[0]?.agent??"",model:"",thinking:null,fast:false,
    permissionMode:"read-project-strict",workMode:"agent",copy:false,capabilityRevision:catalog.revision};
}
export function changeSelection(current:Config,patch:Partial<Config>):Config {
  const changed=patch.provider!==undefined && patch.provider!==current.provider;
  const reset=changed || patch.model!==undefined && patch.model!==current.model;
  const next={...current,...(changed?{model:""}:{}),...(reset?{fast:false,thinking:null}:{}),...patch};
  if(next.workMode==="ask" || next.workMode==="plan") next.permissionMode="read-project-strict";
  return next;
}
