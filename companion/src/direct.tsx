import {createRoot} from "react-dom/client";
import {PairDevice} from "./components/PairDevice";
import "./app/globals.css";
createRoot(document.getElementById("root")!).render(<div id="direct-companion" className="companion"><PairDevice/></div>);
