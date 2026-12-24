import {CodeGraphPanelView} from "./CodeGraphPanelView";
import "./graph.css";
export function CodeGraphPanel({project,instance}:{project:string|null;instance:string}){
 if(!project)return <div className="p-3 text-xs text-zinc-400">Select an individual project to explore its code graph.</div>;
 const scope=JSON.stringify([project,instance]);
 return <CodeGraphPanelView key={scope} project={project} scope={scope} instance={instance}/>;
}
