import { renderToStaticMarkup } from "react-dom/server";
import { it, expect } from "vitest";
import { CatalogList, DesktopField, useListing } from "../../src/components/CatalogList";
import { ChatComposer, Timeline } from "../../src/components/ConversationView";
import { AttentionActions } from "../../src/components/AttentionActions";
import { ApprovalAskDialog } from "../../src/components/ApprovalAskDialog";
import { ConfirmProvider } from "../../src/components/ConfirmDialog";
import { blank, projectList, type Desktop } from "../../src/lib/list-filters";
import { demo } from "../../src/lib/demo";
import { initialCatalog } from "../../src/app/demo/DemoShell";

it("offers an accessible queue action while working and keeps delivery guards", () => {
  const render = (queueing: boolean, disabled = "", draft = "Next") => renderToStaticMarkup(
    <ChatComposer queueing={queueing} disabled={disabled} draft={draft} write={() => {}} send={() => {}} />,
  );
  expect(render(false)).toContain('aria-label="Send message"');
  expect(render(true)).toContain('aria-label="Queue message"');
  expect(render(true)).not.toContain("disabled");
  expect(render(true, "Waiting for delivery")).toContain('disabled=""');
  expect(render(true, "", "  ")).toContain('disabled=""');
});

const data = initialCatalog(demo());
const desktop = { device: "office", thread: "demo", data } as Desktop;
const items = [{ id: "office", name: "Studio", status: "Connected" }];
function Preview({ attention = false, query = "" }) {
  const listing = useListing("demo", attention);
  const now = data.chats[0].updated;
  const filters = { ...blank, query };
  return (
    <CatalogList
      listing={{ ...listing, filters }}
      now={now}
      model={projectList([desktop], "", filters, listing.view.sort, attention, now)}
      desktop={
        <DesktopField
          items={items}
          value="office"
          choose={() => {}}
          access={data.access}
          multiple={false}
        />
      }
      open={() => {}}
      archiveAction={() => () => {}}
      create={() => {}}
      empty=""
    />
  );
}
it("renders Markdown tables in chat and keeps fenced examples as code", () => {
  const table = "| Check | Count |\n| --- | ---: |\n| **Passed** | 12 |";
  const chat = {
    ...data.chats[0],
    actions: [],
    messages: [
      { role: "assistant", text: table },
      { role: "user", text: "```md\n" + table + "\n```" },
    ],
  };
  const html = renderToStaticMarkup(
    <Timeline chat={chat} decide={false} send={false} submit={() => {}} load={() => {}} />,
  );
  expect(html.match(/<table\b/g)).toHaveLength(1);
  expect(html).toContain("<th>Check</th>");
  expect(html).toContain("<td><strong>Passed</strong></td>");
  expect(html).toContain('<td style="text-align:right">12</td>');
  expect(html).toContain('<code class="language-md">' + table);
  expect(html).toContain("Copy code");
});
it("keeps queued messages out of the conversation timeline", () => {
  const chat = data.chats.find((item) => item.stopTurn)!;
  const html = renderToStaticMarkup(
    <Timeline chat={chat} decide={false} send={false} submit={() => {}} load={() => {}} />,
  );
  expect(html).toContain("Working…");
  expect(html).not.toContain("Queued messages");
  expect(html).not.toContain("Check the retry path after reconnect.");
  expect(html).not.toContain('id="queued-messages"');
});
it("renders collapsed projects with custom controls and reveals search matches", () => {
  const html = renderToStaticMarkup(<Preview />);
  expect(html).not.toContain("<select");
  expect(html.indexOf('aria-label="Desktop"')).toBeLessThan(
    html.indexOf('aria-label="Filter by project"'),
  );
  expect(html).toContain('class="disclose" aria-expanded="false"');
  expect(html).toContain('class="clusterSignals"');
  expect(html.indexOf('class="clusterSignals"')).toBeLessThan(html.indexOf('aria-label="New chat in '));
  expect(html).not.toContain("Starred only");
  expect(html).not.toContain("Starred");
  expect(html).not.toMatch(/aria-label="(?:Star|Unstar) /);
  expect(html).not.toContain("Sync session history");
  expect(renderToStaticMarkup(<Preview query="Sync session" />)).toContain("Sync session history");
});
it("stacks running, waiting, and failure, and puts worktrees beside the chat count", () => {
  const catalog = structuredClone(data);
  catalog.projects[0].worktrees = [{ id: "nav", name: "feature" }];
  catalog.chats.push(
    {
      id: "run",
      project: "ade",
      agent: "Codex",
      title: "Running chat",
      status: "running",
      updated: catalog.chats[0].updated,
      actions: [],
    },
    {
      id: "fail",
      project: "ade",
      agent: "Codex",
      title: "Failed chat",
      status: "failure",
      updated: catalog.chats[0].updated,
      actions: [],
    },
  );
  const office = { device: "office", thread: "demo", data: catalog } as Desktop;
  function Header() {
    const listing = useListing("status", false);
    const now = catalog.chats[0].updated;
    return (
      <CatalogList
        listing={listing}
        now={now}
        model={projectList([office], "", blank, listing.view.sort, false, now)}
        desktop={null}
        open={() => {}}
        archiveAction={() => undefined}
        create={() => {}}
        empty=""
      />
    );
  }
  const html = renderToStaticMarkup(<Header />);
  const ade = html.slice(html.indexOf('title="ce-ade ·'), html.indexOf('title="Companion ·'));
  expect(ade.indexOf("chats")).toBeLessThan(ade.indexOf("Available worktrees"));
  expect(ade.indexOf("Available worktrees")).toBeLessThan(ade.indexOf('class="clusterSignals"'));
  expect(ade.indexOf('aria-label="Running')).toBeLessThan(ade.indexOf('aria-label="Waiting'));
  expect(ade.indexOf('aria-label="Waiting')).toBeLessThan(ade.indexOf('aria-label="Failed'));
  expect(ade.slice(ade.indexOf('class="clusterSignals"'))).not.toContain("Available worktrees");
  expect(html).not.toContain("Available worktrees · 0");
});
it("shows requests in attention and keeps ordinary running chats in Projects", () => {
  const html = renderToStaticMarkup(<Preview attention />);
  expect(html).not.toContain("Starred only");
  expect(html).not.toMatch(/aria-label="(?:Star|Unstar) /);
  expect(html).toContain("Waiting for you");
  expect(html).not.toContain("Sync session history");
  expect(renderToStaticMarkup(<Preview query="Sync session" />)).toContain('aria-label="Running"');
  for (const name of ["Approval required", "Question pending"])
    expect(html).toContain('aria-label="' + name + '"');
});
it("separates missing, mixed, read-only and optional desktop grants", () => {
  function permissions(access?: typeof data.access, multiple = false) {
    return renderToStaticMarkup(
      <DesktopField
        items={items}
        value="office"
        choose={() => {}}
        access={access}
        multiple={multiple}
      />,
    );
  }
  expect(permissions()).toContain("Permissions unavailable");
  expect(permissions(undefined, true)).toContain("Varies by desktop");
  expect(permissions({ create: false, send: false, decide: false })).toContain("Read only");
  expect(permissions({ ...data.access, stop: undefined })).not.toContain("Stop running agents");
  expect(permissions({ ...data.access, archive: false })).not.toContain("Archive chats");
  expect(permissions(data.access)).toContain("Stop running agents");
  expect(permissions(data.access)).toContain("Archive chats");
  expect(renderToStaticMarkup(<Preview query="Sync session" />)).toContain("-webkit-user-select:none");
});
it("offers only the approval choices that the computer accepts", () => {
  const { choices, ...action } = data.chats.find((item) => item.actions[0]?.kind === "approval")!.actions[0];
  expect(choices).toBeUndefined();
  const html = renderToStaticMarkup(
    <ConfirmProvider>
      <AttentionActions action={{ ...action, choices: ["deny", "once"] }} id="chat" submit={() => {}} allowed canSend />
    </ConfirmProvider>,
  );
  expect(html).toContain(">Deny<");
  expect(html).toContain("Allow Once");
  for (const missing of ["Ask AI", "Never Allow", "Allow in this Turn", "Allow All in this Chat", "Always Allow"]) expect(html).not.toContain(missing);
});
it("shows approval choices in three rows", () => {
  const chat = data.chats.find((item) => item.actions[0]?.kind === "approval")!;
  const html = renderToStaticMarkup(
    <ConfirmProvider>
      <AttentionActions
        action={chat.actions[0]}
        id={chat.id}
        submit={() => {}}
        allowed
        canSend
        approvalAsk={{ model: "m", thinking: "low", models: [], ready: true }}
      />
    </ConfirmProvider>,
  );
  expect(html).toContain('class="approvalHeader"');
  expect(html).toContain("Ask AI");
  expect(html).toContain('class="approvalChoices"');
  expect(html).toContain('class="approvalRow approvalRowPair"');
  expect(html).toContain('class="approvalRow approvalRowTriple"');
  expect(html).toContain("Never Allow");
  expect(html).toContain(">Deny<");
  expect(html).toContain("Allow Once");
  expect(html).toContain("Allow in this Turn");
  expect(html).toContain("Allow All in this Chat");
  expect(html).toContain("Always Allow in Project");
  expect(html).toContain("Always Allow in All Projects");
  expect(html.indexOf("Never Allow")).toBeLessThan(html.indexOf(">Deny<"));
  expect(html.indexOf(">Deny<")).toBeLessThan(html.indexOf("Allow in this Turn"));
  expect(html.indexOf("Allow in this Turn")).toBeLessThan(html.indexOf("Allow Once"));
  expect(html.indexOf("Allow Once")).toBeLessThan(html.indexOf("Allow All in this Chat"));
  expect(html).toContain('class="primary"');
  expect(html).toContain('class="approvalOnce"');
  expect(html.indexOf("Allow All in this Chat")).toBeLessThan(html.indexOf("Always Allow in Project"));
  expect(html.indexOf("Always Allow in Project")).toBeLessThan(html.indexOf("Always Allow in All Projects"));
  expect(html).not.toContain("Remember decision");
  expect(html).not.toContain('class="rememberToggle"');
});
it("puts Ask AI model and thinking on one row", () => {
  const html = renderToStaticMarkup(
    <ApprovalAskDialog
      open
      command="pnpm test palette"
      options={data.approvalAsk}
      busy={false}
      onAsk={() => {}}
      onClose={() => {}}
    />,
  );
  expect(html).toContain('id="approval-ask-fields"');
  expect(html).toContain('class="approvalAskFields"');
  expect(html.indexOf('id="approval-ask-model"')).toBeGreaterThan(html.indexOf('id="approval-ask-fields"'));
  expect(html.indexOf('id="approval-ask-thinking"')).toBeGreaterThan(html.indexOf('id="approval-ask-model"'));
});
