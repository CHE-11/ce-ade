import { createRoot } from "react-dom/client";
import { checkFastToggle } from "./fast-toggle";
import { SwarmDraftReview } from "../src/components/Agent/SwarmDraftReview";
import { SwarmEstimate } from "../src/components/Agent/SwarmEstimate";
import { SwarmTaskGraph } from "../src/components/Agent/SwarmTaskGraph";
import styles from "../src/index.css?inline";
import type { SwarmSnapshot } from "../../types/git";

// Render the real controls inside a disposable native Tauri window. Wait for
// React commits between clicks so stale selections or a stuck button fail.
const root = createRoot(document.getElementById("root")!);
async function until(test: () => boolean, message: string) {
  for (let i=0; i<150; i++) {
    const error = document.getElementById("review-error");
    if (error) throw new Error(error.textContent ?? "Review failed");
    if (test()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(message);
}

async function checkGraph(snapshot: SwarmSnapshot) {
  const workers = Array.from({length: 7}, (_, i) => ({
    ...snapshot.workers[0],
    task: {...snapshot.workers[0].task, role: "Task " + i, after: i === 6 ? [1,2,3,4,5] : []},
  }));
  const get = (id: string) => document.getElementById("graph-" + id) as HTMLButtonElement;
  let inspected = -1;
  root.render(<div id="graph-fixture" style={{width: 420}}>
    <style id="graph-styles">{styles}</style>
    <SwarmTaskGraph id="graph" workers={workers} paused={false} inspect={i => inspected = i}/>
  </div>);
  await until(() => !!get("zoom-in"), "Missing graph zoom");
  const width = () => get("node-0").getBoundingClientRect().width;
  const original = width();
  get("zoom-in").click();
  await until(() => width() > original, "Zoom did not scale the task cards");
  get("reset").click();
  await until(() => width() === original, "Reset failed");
  const wheel = new WheelEvent("wheel", {ctrlKey: true, deltaY: 100, cancelable: true});
  get("viewport").dispatchEvent(wheel);
  await until(() => wheel.defaultPrevented && width() < original, "Ctrl+wheel zoom failed");
  get("fit").click();
  await until(() => get("viewport").scrollWidth <= get("viewport").clientWidth, "Fit left clipped tasks");
  get("node-3").click();
  get("expand").focus();
  get("expand").click();
  await until(() => get("dialog")?.matches(":modal") && get("large-node-3")?.ariaPressed === "true", "Missing modal selection");
  if (get("large-viewport").clientWidth <= get("viewport").clientWidth) throw Error("Graph did not expand");
  await until(() => get("large-viewport").scrollWidth <= get("large-viewport").clientWidth, "Modal did not fit the graph");
  get("large-zoom-out").click();
  await until(() => get("large-fit").ariaPressed === "false", "Modal zoom failed");
  if (get("fit").ariaPressed !== "true") throw Error("Modal zoom changed the inline zoom");
  get("large-node-2").click();
  get("close").click();
  await until(() => !get("dialog") && get("node-2").ariaPressed === "true", "Modal selection lost");
  if (document.activeElement !== get("expand")) throw Error("Expand lost focus");
  get("agent").click();
  if (inspected !== 2) throw Error("Wrong task inspected");
}

export async function check(snapshot: SwarmSnapshot, discard: SwarmSnapshot) {
  await checkFastToggle(root, until);
  await checkGraph(snapshot);
  const byId = (id: string) => document.getElementById("review-" + id) as HTMLInputElement;
  const show = (run: SwarmSnapshot) => root.render(<>
    <SwarmEstimate id="estimate" counts={{planner:1,worker:2,review:2}} provider="codex" budget={100}/>
    <SwarmDraftReview key={run.turnId} id="review" project="fixture" run={run} review />
  </>);
  show(snapshot);
  await until(() => !!byId("apply"), "Missing Apply");
  if (!document.getElementById("estimate")?.textContent?.includes("Above team target")) throw Error("Budget warning missing");
  if (!byId("apply").disabled) throw Error("Unexpected initial selection");
  byId("file-0-accept").click();
  await until(() => !byId("apply").disabled, "Apply stayed disabled");
  byId("file-1-accept").click();
  await until(() => !!byId("apply").textContent?.includes("2 of 2"), "Select both");
  byId("file-0-accept").click();
  await until(() => !!byId("apply").textContent?.includes("1 of 2"), "Uncheck first");
  byId("apply").click();
  await until(() => byId("stop").disabled, "Missing pending state");
  show(discard);
  await until(() => !byId("stop").disabled, "Second review blocked");
  if (byId("file-1-accept").checked) throw Error("Selection leaked across turns");
  byId("stop").click();
}
