import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { RunawayRun, RunawayConfig, RunawayCommand } from "../../../../types/git";
import { runaway } from "../git-client";
import { newer } from "../runaway-config";

const key = "runaway-draft-v1";
function draft(): RunawayConfig {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(data?.goals) && Array.isArray(data?.providers)) return data;
  } catch { /* keep a usable empty setup */ }
  return { providers: [], goals: [] };
}

interface State {
  config: RunawayConfig;
  additions: RunawayConfig["goals"];
  run: RunawayRun | null;
  ready: boolean;
  busy: boolean;
  error: string;
  edit(config: RunawayConfig): void;
  command(action: RunawayCommand): Promise<void>;
}

export const useRunaway = create<State>((set, get) => ({
  config: draft(), additions: [], run: null, busy: false, ready: false, error: "",
  edit(config) {
    set({config,error:""});
    try { localStorage.setItem(key,JSON.stringify(config)); }
    catch { set({error:"Could not save setup locally."}); }
  },
  async command(action) {
    const {run,config,additions,busy} = get();
    if (busy) return;
    set({busy:true,error:""});
    try {
      const next = await runaway(action,run?.id,action === "start" ? config : action === "add" ? {providers:[],goals:additions} : undefined);
      if (next && newer(get().run,next)) set({run:next});
      if (action === "add") set({additions:get().additions.filter(g=>!additions.some(a=>a.id===g.id))});
      if (action === "start") set({additions:[]});
      set({ready:true});
    } catch (error) { set({error:String(error)}); }
    finally { set({busy:false}); }
  }
}));

let connected = false;
export function connectRunaway() {
  if (connected) return;
  connected = true;
  window.addEventListener("storage", event => {
    if (event.key === key) useRunaway.setState({config:draft()});
  });
  void Promise.all([
    listen<RunawayRun>("runaway-state", ({payload}) => {
      if (newer(useRunaway.getState().run,payload)) useRunaway.setState({run:payload});
    }),
    listen<Pick<RunawayRun,"id"|"requests"|"revision">>("runaway-requests", ({payload}) => {
      const {run,command} = useRunaway.getState();
      if (!newer(run,payload)) return;
      if (!run || run.id !== payload.id || payload.revision !== run.revision+1) {
        void command("snapshot");
        return;
      }
      useRunaway.setState({run:{...run,...payload}});
    }),
  ]).then(() => useRunaway.getState().command("snapshot")).catch(error => {
    connected = false;
    useRunaway.setState({error:String(error)});
  });
}
