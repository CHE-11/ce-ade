import { test, expect } from "@playwright/test";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { Request } from "../../src/lib/catalog";

const key = Buffer.from("2".repeat(64), "hex");
const phone=randomUUID();
function fixture(device: string) {
  const from=randomUUID(),id=randomUUID();
  const thread = randomUUID();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify([2,"snapshot",from,phone,thread,id])));
  const catalog = {
    version: 2,
    access: { send: true, create: true, decide: true },
    ai: true,
    seen: Date.now(),
    results: {},
    projects: [
      { name: "Shared name", id: "p", agents: ["Agent"] },
      { name: "Empty", id: "q", agents: ["Agent"] },
    ],
    chats: [
      {
        id: "a",
        project: "p",
        title: "Mobile redesign",
        agent: "Agent",
        status: "attention",
        updated: 1,
        messages: [{ role: "Agent", text: "Earlier context\n\n".repeat(40) + "Ready to review" }],
        actions: [
          { kind: "approval", id: "approve", title: "Run tests", body: "test command" },
          {
            kind: "question",
            id: "question",
            title: "Question",
            questions: [{ id: "1", question: "Which?", options: [{ label: "Yes" }] }],
          },
        ],
      },
      {
        id: "b",
        project: "p",
        title: "Long".repeat(100),
        agent: "Agent",
        status: "running",
        updated: 0,
        messages: [],
        actions: [],
      },
      {
        id: "c",
        project: "",
        title: "General chat",
        agent: "AI Chat",
        status: "idle",
        updated: 0,
        messages: [],
        actions: [],
      },
    ],
  };
  const encrypted = cipher.update(
    JSON.stringify({ catalog, surface: "Projects", title: "Shared projects", messages: [] }),
  );
  return {
    device,
    thread,
    type:"snapshot",from,to:phone,id,
    body: Buffer.concat([iv, encrypted, cipher.final(), cipher.getAuthTag()]).toString("base64"),
  };
}
test.use({ hasTouch: true });
test("routes encrypted requests to the selected desktop and preserves drafts", async ({ page }) => {
  const threads = [fixture("office"), fixture("home")];
  const attempts: string[] = [];
  const sent: { device: string; request: Request }[] = [];
  await page.routeWebSocket("**/api/v2/relay", socket=>socket.onMessage(raw=>{
    const {type,body,to,thread,id}=JSON.parse(String(raw));
    if(type==="authenticate"){
      socket.send(JSON.stringify({type:"authenticated",version:2,role:"mobile",device:"phone",session:phone}));
      socket.send(JSON.stringify({type:"presence",peers:threads.map(t=>({device:t.device,session:t.from}))}));
      for(const t of threads)socket.send(JSON.stringify(t));
      return;
    }
    const device=threads.find(t=>t.from===to)!.device;
    const bytes = Buffer.from(body, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify([2,"command",phone,to,thread,id])));
    decipher.setAuthTag(bytes.subarray(-16));
    const request = JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString(),
    );
    if (request.kind === "send") {
      attempts.push(id);

    }
    sent.push({ device, request });
    const iv=randomBytes(12);
    const ack=createCipheriv("aes-256-gcm",key,iv);
    ack.setAAD(Buffer.from(JSON.stringify([2,"ack",to,phone,thread,id])));
    const response=Buffer.concat([iv,ack.update(JSON.stringify("submitted")),ack.final(),ack.getAuthTag()]);
    socket.send(JSON.stringify({type:"ack",from:to,to:phone,thread,id,body:response.toString("base64")}));
  }));
  await page.goto("http://127.0.0.1:3000");
  await page.getByLabel("Device token").fill("1".repeat(64));
  await page.getByLabel("Shared encryption key").fill("2".repeat(64));
  await page.getByText("Connect for this session").tap();
  const nav = page.getByRole("navigation");
  await expect(nav).toBeVisible();
  await nav.getByRole("button", { name: "Settings" }).press("Enter");
  await page.getByRole("button", { name: "light", exact: true }).press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "system", exact: true }).tap();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await nav.getByText("Projects").tap();
  const search = page.getByRole("searchbox");
  await search.fill("nothing matching");
  await expect(page.getByText("No matching projects or chats.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await page.setViewportSize({ width: 320, height: 400 });
  const list = page.locator(".list:visible");
  await list.evaluate((el) => (el.scrollTop = 200));
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await nav.getByText("Projects").tap();
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
  for (const width of [320, 375, 390, 430, 744, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 790 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(nav.getByText("Settings")).toBeInViewport();
  }
  await page
    .getByRole("button", { name: /Mobile redesign/ })
    .last()
    .tap();
  await page.setViewportSize({ width: 375, height: 380 });
  await page.getByLabel("Message", { exact: true }).fill("unfinished");
  await expect(page.getByLabel("Message", { exact: true })).toBeInViewport();
  await page.setViewportSize({ width: 375, height: 780 });
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.blur();
  const shell = page.locator("#companion-shell");
  await expect(shell).toHaveCSS("height", "780px");
  const timeline = shell.locator(".thread.timeline:visible");
  await expect(timeline).toHaveCSS("overscroll-behavior-y", "none");
  await expect(page.locator("body")).toHaveCSS("position", "fixed");
  const bottom = () => timeline.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(bottom).toBeLessThanOrEqual(1);
  await timeline.hover();
  await page.mouse.wheel(0, -48);
  await expect.poll(bottom).toBeGreaterThan(1);
  await timeline.getByRole("button", { name: "Latest" }).tap();
  await expect.poll(bottom).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await composer.tap();
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await expect(composer).toHaveCSS("scroll-margin-bottom", "0px");
  await expect(page.locator("html")).toHaveCSS("scroll-padding-bottom", "0px");
  await composer.fill("Long draft\n".repeat(25));
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, {
      height: { value: 365, configurable: true },
      offsetTop: { value: 42, configurable: true },
    });
    viewport.dispatchEvent(new Event("scroll"));
  });
  await expect(shell).toHaveAttribute("data-keyboard", "true");
  await expect(shell).toHaveCSS("top", "42px");
  expect(await page.evaluate(() => [window.scrollY, window.visualViewport?.scale])).toEqual([0, 1]);
  await expect.poll(() => composer.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await composer.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(407);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    Reflect.deleteProperty(viewport, "offsetTop");
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect(shell).toHaveAttribute("data-keyboard", "false");
  await composer.blur();
  await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
  await composer.fill("unfinished");
  await nav.getByText("Needs Attention").tap();
  await expect(nav.locator("b")).toHaveText("2");
  await page
    .getByRole("button", { name: /Mobile redesign/ })
    .first()
    .tap();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Allow once" }).tap();
  await expect
    .poll(() =>
      sent.some(
        (s) => s.device === "office" && s.request.kind === "decide" && s.request.action === "approve",
      ),
    )
    .toBe(true);
  await nav.getByText("Projects").tap();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("unfinished");
  await page.getByRole("button", { name: "Send message" }).tap();
  await expect.poll(() => attempts.length).toBe(1);
  await expect
    .poll(() => sent.some((s) => s.device === "home" && s.request.kind === "send" && s.request.id === "a"))
    .toBe(true);
  await page.getByRole("button", { name: "Back" }).tap();
  await page.getByRole("button", { name: "New chat in Empty" }).last().tap();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("start");
  await page.getByRole("button", { name: "Send message" }).tap();
  await expect
    .poll(() =>
      sent.some((s) => s.device === "home" && s.request.kind === "create" && s.request.project === "q"),
    )
    .toBe(true);
  await nav.getByText("AI Chat").tap();
  await page.getByRole("button", { name: "Explain a concept" }).tap();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeFocused();
  await expect(message).toHaveValue(/Explain this concept/);
  expect(sent.some((s) => s.request.kind === "create" && !s.request.project)).toBe(false);
  await page.getByRole("button", { name: "History", exact: true }).tap();
  await page.getByRole("dialog").getByText("General chat").last().tap();
  await expect(page.getByRole("heading", { name: "General chat" })).toBeVisible();
  await message.fill("old chat draft");
  await page.getByRole("button", { name: "History", exact: true }).tap();
  await page.keyboard.press("Escape");
  await expect(message).toHaveValue("old chat draft");
  await page.getByRole("button", { name: "New chat", exact: true }).tap();
  await expect(message).toHaveValue(/Explain this concept/);
  await message.fill("Hello");
  await page.getByRole("button", { name: "Send message" }).tap();
  await expect
    .poll(() => sent.some((s) => s.request.kind === "create" && s.request.project === ""))
    .toBe(true);
});
