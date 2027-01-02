import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CompanionShell } from "../../src/components/CompanionShell";
import { ConfirmProvider } from "../../src/components/ConfirmDialog";
import { allComputers, combinedComputers, computerItems } from "../../src/lib/computer-list";
import type { Feed, MobileClient } from "../../src/lib/feed";

vi.mock("../../src/components/SettingsView", () => ({ SettingsView: () => null }));

const saved = ["a", "b", "c"].map(letter => ({ owner: "01234567" + letter.repeat(56), name: "Studio" }));
function computer(index: number, online = true) {
  const { owner, name } = saved[index];
  const feed: Feed = {
    me: owner, online, peers: [], commands: [],
    threads: [{ device: name, thread: "workspace", surface: "Projects", messages: [], title: name,
      catalog: {
        version: 2, seen: 1, results: {}, access: { create: false, send: true, decide: true },
        projects: [{ id: "p", name: "Shared project", agents: [] }],
        chats: [{ id: "chat", project: "p", title: `Request ${index}`, status: "running", updated: 1,
          agent: "Agent", actions: [{ id: "approval", kind: "approval", title: "Review", body: "" }] }],
      },
    }],
  };
  const prepare = vi.fn<MobileClient["prepare"]>(async () => Object.assign(async () => {}, { id: owner }));
  return { client: { prepare }, view: { feed, status: online ? "Connected" : "Offline", recovery: [] } };
}

function fixture() {
  const links = {
    [saved[0].owner]: computer(0),
    [saved[1].owner]: computer(1),
    [saved[2].owner]: computer(2, false),
  };
  const items = computerItems(saved, links);
  return { items, links, ...combinedComputers(items, links) };
}

it("shows both online computers when names, project IDs and chat IDs coincide", () => {
  const { feed, client, items, sources } = fixture();
  const chats = feed.threads[0].catalog!.chats;
  chats.push(
    { ...chats[0], id: "busy", title: "Still working", actions: [] },
    { ...chats[0], id: "failed", title: "Failed job", actions: [], status: "failure" },
    { ...chats[0], id: "finished", title: "Unread result", actions: [], status: "attention" },
  );
  const html = renderToStaticMarkup(
    <ConfirmProvider>
      <CompanionShell feed={feed} client={client} error="" disconnect={async () => {}}
        openChat="" openTab={1}
        picker={{ owner: allComputers, current: allComputers, items, sources, choose: () => {} }} />
    </ConfirmProvider>,
  );
  expect(html).toContain('<section><div id="companion-list-1"');
  expect(html).toContain('id="companion-attention-count">4</b>');
  expect(html).toContain('class="queueCount">4</small>');
  expect(html).toContain("Permissions · Varies by desktop");
  const projects = html.split('id="companion-list-0"')[1].split("</section>")[0];
  const attention = html.split('id="companion-list-1"')[1].split("</section>")[0];
  for (const list of [projects, attention]) {
    expect(list).toContain('title="All Computers · 2 connected"');
    expect(list).toContain(`Shared project · ${items[0].name}`);
    expect(list).toContain(`Shared project · ${items[1].name}`);
    expect(list).not.toContain(`Shared project · ${items[2].name}`);
  }
  expect(projects.match(/class="clusterHead"/g)).toHaveLength(2);
  expect(attention).toContain("Request 0");
  expect(attention).toContain("Request 1");
  expect(attention).not.toContain("Request 2");
  expect(attention).not.toContain("Still working");
  expect(attention).toContain("Failed job");
  expect(attention).toContain("Unread result");
  expect(attention).toContain('aria-label="Unread completion"');
  expect(attention.indexOf("Waiting for you")).toBeLessThan(attention.indexOf("Unread completions"));
});

it("routes reads and decisions to the owner, never to another available computer", async () => {
  const { items, links, feed, client } = fixture();
  const read = { kind: "read", id: "chat", limit: 60 } as const;
  const decision = { kind: "decide", id: "chat", action: "approval", choice: "deny" } as const;
  await client.prepare(feed.threads[1], read);
  await client.prepare(feed.threads[1], decision);
  const target = links[saved[1].owner];
  expect(target.client.prepare.mock.calls).toEqual([
    [{ device: "Studio", thread: "workspace" }, read],
    [{ device: "Studio", thread: "workspace" }, decision],
  ]);
  target.view.feed.online = false;
  const partial = combinedComputers(items, links);
  expect(partial.feed.threads).toHaveLength(1);
  await expect(partial.client.prepare(feed.threads[1], decision)).rejects.toThrow("offline");
  expect(links[saved[0].owner].client.prepare).not.toHaveBeenCalled();
  target.view.feed.online = true;
  expect(combinedComputers(items, links).feed.threads).toHaveLength(2);
});
