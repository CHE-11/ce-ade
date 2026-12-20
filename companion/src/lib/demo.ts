import type { Snapshot, Chat } from "./api";
export function demo(): Snapshot {
  const now = Date.now();
  const chat: Chat = {
    id: "1",
    project: "ade",
    title: "Refine the command palette",
    agent: "Codex",
    turn: "a",
    status: "Waiting",
    activity: "Permission requested",
    started: now - 348000,
    updated: now - 30000,
    messages: [
      {
        role: "You",
        text: "Make keyboard navigation smoother in the command palette.",
      },
      {
        role: "Codex",
        text: "I updated the focus handler. I’d like to run the **keyboard navigation** tests.",
      },
    ],
    requests: [
      {
        id: "p",
        command: "pnpm test palette",
        reason: "Check keyboard navigation and focus restoration.",
        paths: ["src/Palette.tsx"],
        decisions: ["once", "deny", "alwaysProject", "alwaysAny", "never"],
      },
    ],
    files: [
      {
        path: "src/Palette.tsx",
        revision: "a",
        status: "Modified",
        patch:
          "@@ -18,2 +18,2 @@\n   open();\n-  input.focus();\n+  input.focus({ preventScroll: true });",
      },
    ],
  };
  return {
    version: 1,
    desktop: "preview",
    name: "Studio PC",
    sequence: 1,
    projects: [
      { id: "ade", name: "ce-ade" },
      { id: "mobile", name: "Companion" },
    ],
    agents: ["Codex", "Claude"].map((id) => ({
      id,
      models: ["Default"],
      modes: ["Plan", "Build"],
      steer: false,
      cancel: true,
    })),
    chats: [
      chat,
      {
        ...chat,
        id: "2",
        turn: "b",
        title: "Sync session history",
        project: "mobile",
        agent: "Claude",
        activity: "Checking event ordering",
        status: "Running",
        messages: [{ role: "Claude", text: "Reviewing the session timeline…" }],
        requests: [],
        files: [],
        plan: "- [x] Read session history\n- [ ] Check event ordering",
      },
      {
        ...chat,
        id: "3",
        turn: "c",
        title: "Update the project sidebar",
        activity: "Waiting for your answer",
        messages: [],
        files: [],
        requests: [
          {
            id: "q",
            command: "Sidebar layout",
            paths: [],
            reason: "Choose the default view.",
            decisions: [],
            questions: [
              {
                id: "view",
                title: "How should projects be grouped?",
                options: ["By folder", "By activity"],
                multiple: false,
                custom: true,
              },
            ],
            cancel: true,
          },
        ],
      },
    ],
  };
}
