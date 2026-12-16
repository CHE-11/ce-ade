import { createRoot } from "react-dom/client";
import { SwarmDraftReview } from "../src/components/Agent/SwarmDraftReview";
import { SwarmEstimate } from "../src/components/Agent/SwarmEstimate";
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

export async function check(snapshot: SwarmSnapshot, discard: SwarmSnapshot) {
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
