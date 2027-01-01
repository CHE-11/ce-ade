import type { Chat, LocationOption } from "./catalog";

export type DemoSnapshot = {
  desktop: string;
  name: string;
  projects: LocationOption[];
  agents: string[];
  chats: Chat[];
};

export function demo(): DemoSnapshot {
  const updated = Date.now() - 30000;
  return {
    desktop: "preview",
    name: "Studio PC",
    projects: [
      { id: "ade", name: "ce-ade" },
      { id: "mobile", name: "Companion" },
    ],
    agents: ["Codex", "Claude"],
    chats: [
      {
        id: "1",
        project: "ade",
        title: "Refine the command palette",
        agent: "Codex",
        updated,
        status: "attention",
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
        actions: [
          {
            kind: "approval",
            id: "p",
            title: "pnpm test palette",
            body: "Check keyboard navigation and focus restoration.",
            reason: "Always Ask: sudo",
          },
        ],
      },
      {
        id: "2",
        stopTurn: "b",
        title: "Sync session history",
        project: "mobile",
        agent: "Claude",
        updated,
        status: "running",
        messages: [{ role: "Claude", text: "Reviewing the session timeline…" }],
        actions: [],
        queue: [
          { id: "queued-1", provider: null, text: "Check the retry path after reconnect." },
          { id: "queued-2", provider: null, text: "Summarize any remaining event gaps." },
        ],
      },
      {
        id: "3",
        project: "ade",
        title: "Update the project sidebar",
        agent: "Codex",
        updated,
        status: "attention",
        messages: [],
        actions: [
          {
            kind: "question",
            id: "q",
            title: "Sidebar layout",
            body: "Choose the default view.",
            questions: [
              {
                id: "view",
                question: "How should projects be grouped?",
                options: ["By folder", "By activity"].map((label) => ({ label, recommended: false })),
                multiSelect: false,
              },
            ],
          },
        ],
      },
    ],
  };
}
