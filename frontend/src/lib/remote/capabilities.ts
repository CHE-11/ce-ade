import type { AdvertisedModel, RemoteTurnConfiguration, SessionModelCatalog } from "../../../../types/git";

export type CatalogPacket = {
  kind: "catalog";
  version: 3;
  revision: number;
  providers: SessionModelCatalog[];
  edit: boolean;
  limit: number;
  count: number;
};
const levels = ["none","minimal","low","medium","high","xhigh","max"];
const short = (x:unknown) => typeof x==="string" && x.length<=100 && !/^[-\s]|[\u0000-\u001f]/.test(x);
const strings = (xs:unknown, valid:(v:string)=>boolean) =>
  Array.isArray(xs) && xs.length<=16 && xs.every(v=>short(v)&&valid(v));
function model(m:AdvertisedModel) {
  return !!m && Object.keys(m).every(k=>["name","id","fast","efforts","inputModalities"].includes(k))
    && short(m.id) && !!m.id && short(m.name) && (m.fast===undefined || typeof m.fast==="boolean")
    && (m.efforts===undefined || strings(m.efforts,x=>levels.includes(x)))
    && (m.inputModalities===undefined || strings(m.inputModalities,()=>true));
}
export function validCatalog(c:CatalogPacket) {
  return Object.keys(c).length===7 && c.version===3 && Number.isSafeInteger(c.revision) && c.revision>0
    && typeof c.edit==="boolean" && Number.isInteger(c.limit) && c.limit>0 && c.limit<=512
    && Number.isInteger(c.count) && c.count>0 && c.count<=2000
    && Array.isArray(c.providers) && c.providers.length<=2 && c.providers.every(p=>p && Object.keys(p).length===4 &&
      ["codex","claude"].includes(p.agent) && p.session==="ce-ade-models" && p.cwd==="" &&
      Array.isArray(p.models) && p.models.length<=256 && p.models.every(model));
}
export function publicModels(agent:string, models:AdvertisedModel[]):SessionModelCatalog {
  return {agent,session:"ce-ade-models",cwd:"",models:models.filter(model).slice(0,256)};
}
export function validConfig(c:RemoteTurnConfiguration) {
  return !!c && Object.keys(c).length===8 && ["codex","claude"].includes(c.provider)
    && short(c.model) && (c.thinking===null || levels.includes(c.thinking))
    && typeof c.fast==="boolean" && typeof c.copy==="boolean" && Number.isSafeInteger(c.capabilityRevision)
    && ["simple","agent","ask","plan"].includes(c.workMode)
    && ["read-project-strict","edit-project-ask"].includes(c.permissionMode)
    && (!(c.workMode==="ask" || c.workMode==="plan") || c.permissionMode==="read-project-strict");
}
export function configurationIssue(c:RemoteTurnConfiguration, catalog?:CatalogPacket) {
  if(!validConfig(c) || !catalog || catalog.revision!==c.capabilityRevision) return "Computer access changed. Refresh the selection.";
  const p=catalog.providers.find(p=>p.agent===c.provider);
  if(!p) return "Select an available provider on this computer.";
  const m=p.models.find(m=>m.id===c.model);
  if(c.model && !m) return "Select a model available on this computer.";
  if(c.thinking && !m?.efforts?.includes(c.thinking)) return "Select a supported thinking level.";
  if(c.fast && !m?.fast) return "Fast mode is unavailable for this model.";
  if(!catalog.edit && c.permissionMode!=="read-project-strict") return "Workspace edits are unavailable.";
  return "";
}
