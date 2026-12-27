import { create } from "zustand";
import type { ManagedPlugin } from "../../../../types/git";
import { pluginCompress, pluginsList } from "../git-client";
import { pluginEnabled } from "../plugins/configuration";

export const useCompression = create<Record<string,string>>(()=>({}));

export async function compressAttachments(project:string,agent:string,text:string,turnId?:string) {
  if (text.length<2048 || !usePlugins.getState().items.some(p=>p.current.info.id==="headroomlabs-ai/headroom" && p.config.compress.includes(project) && pluginEnabled(p.config, project, agent))) return;
  try {
    const result=await pluginCompress(project,agent,text,turnId);
    const status=result ? (result.saved===null ? (text.length-result.text.length)+" characters" : result.saved+" tokens")+" saved in "+result.elapsedMs+" ms" : "Original attachments used";
    useCompression.setState({[project]:status});
    return result?.text;
  } catch {
    useCompression.setState({[project]:"Headroom unavailable. Original attachments used."});
  }
}

/** What the Skills & Plugins panel lists. */
export type SkillsPanelView = "all" | "skills" | "plugins";

interface PluginStore {
  panelView: SkillsPanelView;
  setPanelView: (panelView: SkillsPanelView) => void;
  items: ManagedPlugin[];
  busy: string;
  error: string;
  run: (label: string, job?: () => Promise<ManagedPlugin[] | void>) => Promise<void>;
}

export const usePlugins = create<PluginStore>((set,get) => ({
  items: [], busy: "", error: "", panelView: "all",
  setPanelView: panelView => set({panelView}),
  async run(label, job = pluginsList) {
    if (get().busy) return;
    set({busy:label, error:""});
    try {
      const items = await job();
      if (items) set({items});
    } catch (error) {
      set({error: String(error)});
    } finally {
      set({busy:""});
    }
  },
}));
