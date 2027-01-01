import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { initialCatalog, simulate } from "../../src/app/demo/DemoShell";
import { ChatOptions, availableChoice } from "../../src/components/ChatOptions";
import { DesktopModels } from "../../src/components/CompanionShell";
import { demo } from "../../src/lib/demo";
import type { Feed } from "../../src/lib/feed";

const catalog = initialCatalog(demo());
it("keeps the original chat, transcript and worktree across provider changes and later sends", () => {
  const started = simulate(catalog, {kind:"create",project:"ade",agent:"Codex",text:"Initial",
    worktree:{repo:"main",branch:"fix"}}, "first", 1);
  const change = {kind:"switchProvider",id:"first",segment:"first",agent:"Claude",text:"Continue",
    inference:{model:"Claude-fast",thinking:"high"}} as const;
  const switched = simulate(started, change, "second", 2);
  const next = simulate(switched,{kind:"send",id:"first",text:"Next",segment:"second"},"third",3);
  expect(next.chats).toHaveLength(started.chats.length);
  expect(next.chats[0]).toMatchObject({id:"first",title:"Initial",worktree:"worktree-fix",agent:"Claude",
    inference:change.inference,segment:"second"});
  expect(next.chats[0].messages?.map(m=>m.role)).toEqual(["You","Codex","You","Claude","You","Claude"]);
  expect(simulate(next,change,"stale",4)).toBe(next);
  expect(simulate(next,{kind:"worktree",id:"first",project:"ade",segment:"first",worktree:null},"old",5)).toBe(next);
  expect(simulate(next,{kind:"worktree",id:"first",project:"ade",segment:"second",worktree:null},"current",6)
    .chats[0].worktree).toBeUndefined();
  expect(started.chats[0].agent).toBe("Codex");
});
const agents = catalog.projects[0].agents;
const props = {
  catalog,
  agents,
  agent: agents[0],
  disabled: false,
  existing: false,
  choose: () => {},
  change: () => {},
};

it("shows model refresh only on supported desktops and disables it when offline or busy", () => {
  const provider = catalog.providers![0];
  const feed: Feed = {
    online: true, me: "office", peers: [], commands: [],
    threads: [{ device: "Office", thread: "workspace", surface: "Projects", title: "Office", messages: [],
      catalog: { ...catalog, providers: [{ ...provider, modelError: "Check sign-in" }] } }],
  };
  const render = () => renderToStaticMarkup(<DesktopModels feed={feed} />);
  expect(render()).toBe("");
  feed.refreshModels = async () => {};
  expect(render()).toContain("Models on Office");
  expect(render()).toContain('aria-label="Refresh models for Codex"');
  expect(render()).toContain("Check sign-in");
  expect(render()).not.toContain("disabled");
  feed.online = false;
  expect(render()).toContain("disabled");
  feed.online = true;
  feed.threads[0].catalog!.providers = [{ ...provider, loading: true, models: [] }];
  expect(render()).toContain("Refreshing…");
  expect(render()).toContain("disabled");
  expect(renderToStaticMarkup(<ChatOptions {...props} catalog={feed.threads[0].catalog!} />)).toContain("Loading models…");
});

it("offers only the selected desktop provider's models and shows its inherited thinking level", () => {
  const value = { model: "Codex-fast", thinking: null };
  const html = renderToStaticMarkup(<ChatOptions {...props} value={value} />);
  expect(html).toContain('aria-label="Provider"');
  expect(html).toContain('aria-label="Model"');
  expect(html).toContain('aria-label="Thinking"');
  expect(html).toContain("Codex Fast");
  expect(html).toContain("Low (default)");
  expect(html).not.toContain("Claude Pro");
  expect(html).not.toContain('id="queued-messages-toggle"');
  expect(availableChoice(catalog, "Codex", value)).toBe(true);
  expect(availableChoice(catalog, "Claude", value)).toBe(false);
  expect(availableChoice(catalog, "Codex", { ...value, thinking: "missing" })).toBe(false);
  expect(availableChoice({ ...catalog, providers: [] }, "Codex", value)).toBe(false);
});

it("keeps provider selection in New Chat with an older desktop without inventing model choices", () => {
  const legacy = { ...catalog, providers: undefined, thinkingLevels: undefined };
  const html = renderToStaticMarkup(<ChatOptions {...props} catalog={legacy} />);
  expect(html).toContain("Claude");
  expect(html).not.toContain('aria-label="Model"');
  expect(html).not.toContain('aria-label="Thinking"');
  expect(
    renderToStaticMarkup(<ChatOptions {...props} catalog={legacy} existing choose={undefined} />),
  ).toBe("");
});

it("switches queued providers independently of the running chat and follows explicit choices", () => {
  const chat = catalog.chats.find(item => item.id === "2")!;
  const agent = agents.find(name => name !== chat.agent)!;
  const request = { kind: "queue", id: chat.id, segment: chat.segment, item: "queued-1", action: "provider", provider: agent } as const;
  const updated = simulate(catalog, request, "switch", 1);
  const queue = updated.chats.find(item => item.id === chat.id)!.queue!;
  expect(queue[0].provider).toBe(agent);
  expect(queue[1].provider).toBeNull();
  expect(updated.chats.find(item => item.id === chat.id)!.agent).toBe(chat.agent);
  const html = renderToStaticMarkup(<ChatOptions {...props} queue={queue} queueAct={() => {}} disabled />);
  expect(html).toContain('id="queued-message-provider-queued-1"');
  expect(html).toContain("Follow chat");
  const sent = simulate(updated, { ...request, action: "send" }, "send", 2);
  expect(sent.chats.find(item => item.id === chat.id)!.agent).toBe(agent);
  expect(simulate(catalog, { ...request, provider: "disabled" }, "bad", 3)).toBe(catalog);
});

it("places a queued-message icon after Thinking and keeps the queue in a drawer", () => {
  const chat = catalog.chats.find((item) => item.id === "2")!;
  const html = renderToStaticMarkup(
    <ChatOptions {...props} value={{ model: "Codex-fast", thinking: null }} queue={chat.queue} />,
  );
  expect(html.indexOf('aria-label="Thinking"')).toBeLessThan(html.indexOf('id="queued-messages-toggle"'));
  expect(html).toContain('aria-label="2 queued messages"');
  expect(html).toContain('id="queued-messages-count"');
  expect(html).toContain(">2</b>");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('id="queued-messages-drawer"');
  expect(html).toContain("Check the retry path after reconnect.");
  expect(html).toContain("Summarize any remaining event gaps.");
  expect(html).not.toContain('id="queued-message-label-queued-1"');
  expect(html).not.toContain(">Queued</small>");
  expect(html).not.toContain("Send now");
  expect(
    renderToStaticMarkup(
      <ChatOptions {...props} catalog={{ ...catalog, providers: undefined, thinkingLevels: undefined }} existing choose={undefined} settings={false} queue={chat.queue} />,
    ),
  ).toContain('id="queued-messages-toggle"');
  const acting = renderToStaticMarkup(
    <ChatOptions {...props} value={{ model: "Codex-fast", thinking: null }} queue={chat.queue} queueAct={() => {}} />,
  );
  expect(acting).toContain('id="queued-message-cancel-queued-1"');
  expect(acting).toContain('id="queued-message-send-queued-1"');
  expect(acting).toContain("Cancel");
  expect(acting).toContain("Send now");
  expect(acting).toContain('aria-label="Send now: Check the retry path after reconnect."');
  expect(acting.indexOf('id="queued-message-actions-queued-1"')).toBeLessThan(
    acting.indexOf('id="queued-message-text-queued-1"'),
  );
  expect(acting).not.toContain('id="queued-message-label-queued-1"');
});
