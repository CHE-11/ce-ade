import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AgentTranscript } from "@/components/Agent/AgentTranscript";
import { OrchestratorRunCard } from "@/components/Agent/Orchestrator/OrchestratorRunCard";
import "@/index.css";

const path = `src/${"long-name-".repeat(12)}file.ts`;
const tree = { name: "branch", path, commit: "abc123", checks: ["Passed"], diff: "+ added" };
const run = {
  goal: "Create the files", phase: "blocked", detail: "Changes retained, not integrated.",
  summary: `**Reviewed**\n\n- \`hello-world-1.md\`\n- \`${path}\``,
  tasks: [{ state: "reviewed", assignment: { id: "changes", title: path }, attempts: [{ tree, chat: { name: "child" } }] }],
  usage: { attempt: { inputTokens: 100, outputTokens: 8 } }, notes: ["Follow up"], conflicts: [], corrections: [], cleaned: [],
};
const session = {
  key: "parent", name: `orchestrator-${"a".repeat(36)}`, queue: [], items: [
    { kind: "user", turnId: "history", id: "goal", text: run.goal, rules: ["project"], skills: ["project-checks"] },
    { kind: "message", turnId: "history", id: "first", text: "Assigned `hello-world-1.md`" },
    { kind: "user", turnId: "history", id: "review", text: "Review progress · 0 of 1 assignments reviewed" },
    { kind: "message", turnId: "history", id: "reply", text: "## Review\n\nOne assignment reviewed." },
  ],
};

export function check() {
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "flex flex-col bg-zinc-900";
  host.style.height = "460px";
  const root = createRoot(host);
  const get = id => host.querySelector(`#${id}`);
  const click = id => flushSync(() => get(id).click());
  document.documentElement.dataset.theme = "dracula";
  for (const mode of ["light", "dark"]) for (const width of [320, 768]) for (const size of [12, 18]) {
    const label = `${mode} ${width}px text ${size}px`;
    document.documentElement.dataset.mode = mode;
    host.style.width = `${width}px`;
    host.style.setProperty("--chat-text-size", `${size}px`);
    host.style.setProperty("--chat-line-height", "1.7");
    let opened;
    const card = <OrchestratorRunCard key={label} id="report" project="fixture" run={run} open={chat => { opened = chat.name; }} control={() => {}}/>;
    flushSync(() => root.render(<AgentTranscript session={session} project={null} runSummary={card}/>));
    const view = get("agent-transcript");
    if (!view.contains(get("report")) || !get("report-summary").querySelector("ul code")) throw Error(`${label}: missing inline Markdown summary`);
    for (const node of view.querySelectorAll(".agent-markdown, p, h2, h3, code, summary, #report button, #report-phase")) {
      const style = getComputedStyle(node);
      if (style.fontSize !== `${size}px` || Math.abs(parseFloat(style.lineHeight) - size * 1.7) > 0.1) {
        throw Error(`${label}: ${node.id || node.tagName} uses ${style.fontSize}/${style.lineHeight}`);
      }
    }
    const fits = section => {
      if (view.scrollWidth > view.clientWidth + 1) throw Error(`${label}: overflow in ${section}`);
    };
    fits("summary");
    for (const [section, expected] of [["assignments", path], ["changes", "+ added"], ["checks", "Passed"], ["goal", "Follow up"]]) {
      const id = `report-${section}`;
      const button = get(id);
      button.focus();
      click(id);
      if (document.activeElement !== button || button.getAttribute("aria-expanded") !== "true" || !get("report-panel").textContent.includes(expected)) throw Error(`${label}: ${section} failed`);
      fits(section);
      if (section === "assignments") click("report-task-changes");
      click(id);
      if (get("report-panel").textContent) throw Error(`${label}: ${section} stayed open`);
    }
    if (opened !== "child") throw Error(`${label}: assignment navigation failed`);
  }
  root.unmount();
}
