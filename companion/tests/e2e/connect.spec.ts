import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRelay, startDaemon, target, type Agent } from "./computer";

const origin = "http://127.0.0.1:3000";
let relay: Awaited<ReturnType<typeof startRelay>>;
let root: string, project: string, agent: Agent;

test.describe.configure({ mode: "serial" });
test.use({ hasTouch: true, viewport: { width: 375, height: 780 }, reducedMotion: "reduce" });
test.beforeAll(async () => {
  root = mkdtempSync(join(target, "companion-e2e-"));
  project = join(root, "shared");
  mkdirSync(project);
  writeFileSync(join(project, "note.txt"), "original");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: project, windowsHide: true });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "base");
  agent = await startDaemon(join(root, "agent"));
  relay = await startRelay(3001, origin);
  relay.allow((await agent.view()).id);
  const view = await agent.configure({ name: "Office", relay: "http://127.0.0.1:3001", companion: origin, projects: [project], hosting: true });
  expect(view.status).toBe("online");
});
test.afterAll(async () => {
  relay?.close();
  await agent?.stop();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch { /* A process that is still ending can hold a file. */ }
});

async function fits(page: Page, widths = [320, 375, 768, 1440]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 780 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 375, height: 780 });
}

async function pairByLink(page: Page, access: string) {
  const { link } = await agent.invite(access);
  await page.goto(link);
  // Opening a link that someone sent is not enough. The person has to confirm it.
  await expect(page.locator("#invitation-status")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.getByLabel("Phone name").fill("Pocket");
  await page.locator("#invitation-connect").tap();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
}

test("a typed code needs the same letters on both screens", async ({ page }) => {
  await page.goto(origin);
  await expect(page.getByRole("heading", { name: "Add a computer" })).toBeVisible();
  await fits(page);
  const connect = page.locator("#pairing-start"), code = page.getByLabel("Pairing code");
  await code.fill("1234");
  await expect(connect).toBeDisabled();
  await code.fill("000 000 000");
  await connect.tap();
  await expect(page.locator("#pairing-error")).toContainText("code expired");

  await page.getByLabel("Phone name").fill("Pocket");
  await code.fill((await agent.invite("chat")).code);
  await connect.tap();
  const match = await page.locator("#pairing-match").textContent();
  await expect.poll(async () => (await agent.view()).request).toEqual({ name: "Pocket", match });
  await fits(page);
  await agent.request({ action: "approve", match });
  await page.locator("#pairing-confirm").tap();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New chat in shared" }).first()).toBeVisible();
  await expect.poll(async () => (await agent.view()).devices[0]).toMatchObject({ name: "Pocket", role: "controller", access: "chat", online: true });
});

test("a paired phone starts a chat, answers it, edits a file and returns after a reload", async ({ page }) => {
  await pairByLink(page, "edit");
  await page.getByRole("button", { name: "New chat in shared" }).first().tap();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("say Connected\nask edit ran.txt\nquestion Continue?\nsay Finished");
  await page.getByRole("button", { name: "Send message" }).tap();
  await expect(page.getByRole("button", { name: "Allow Once", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Always Allow in Project" })).toHaveCount(0);
  await fits(page);
  await page.getByRole("button", { name: "Allow Once", exact: true }).tap();
  await page.getByText("Yes", { exact: true }).tap();
  await page.getByRole("button", { name: "Submit answers" }).tap();
  await expect(page.locator(".thread.timeline:visible")).toContainText("Finished");

  // The message field stays above the keyboard and its text survives a visit to another tab.
  await message.fill("Long draft\n".repeat(25));
  expect(await message.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperties(viewport, { height: { value: 365, configurable: true }, offsetTop: { value: 42, configurable: true } });
    viewport.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator("#companion-shell")).toHaveAttribute("data-keyboard", "true");
  expect(await message.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(407);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    Reflect.deleteProperty(viewport, "offsetTop");
    viewport.dispatchEvent(new Event("resize"));
  });
  await message.blur();

  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Files" }).tap();
  const spaces = page.getByRole("combobox", { name: "Workspace" });
  await spaces.selectOption({ index: 1 });
  await page.getByRole("button", { name: "note.txt" }).tap();
  const editor = page.getByRole("textbox", { name: "note.txt" });
  await expect(editor).toHaveValue("original");
  await editor.fill("Edited on the phone");
  await page.getByRole("button", { name: "Save on host" }).tap();
  await expect(page.locator("#companion-workspaces")).toContainText("note.txt · Saved");
  await fits(page);
  expect(readFileSync(join(project, "note.txt"), "utf8")).toBe("original");
  // The original folder takes no edits from this device.
  await spaces.selectOption({ index: 0 });
  await page.getByRole("button", { name: "note.txt" }).tap();
  await expect(page.locator("#companion-workspaces")).toContainText("note.txt · Read only");

  await page.emulateMedia({ colorScheme: "dark" });
  await nav.getByRole("button", { name: "Settings" }).tap();
  await page.getByRole("button", { name: "dark", exact: true }).tap();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // The phone reconnects by itself and opens the chat that it showed last.
  await expect(page.locator(".thread.timeline:visible")).toContainText("Finished");
  await expect(page.locator("#companion-computers")).toHaveCount(0);

  await page.getByRole("button", { name: "Back", exact: true }).tap();
  await page.getByRole("button", { name: "Compact list" }).tap();
  const row = page.locator(".chatRow.result:visible").first();
  const cdp = await page.context().newCDPSession(page);
  async function swipeAndConfirm() {
    const box = (await row.locator("span").first().boundingBox())!;
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - 14, y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - 96, y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.locator("#confirm-dialog").getByRole("button", { name: "Archive chat", exact: true }).tap();
  }
  // Fail only the first archive, before delivery. The list must show the error without opening a chat.
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("ce-ade.pending.") && value === "archive") {
        Storage.prototype.setItem = save;
        throw new Error("Storage full");
      }
      save.call(this, key, value);
    };
  });
  await swipeAndConfirm();
  const notice = page.locator(".archiveNotice:visible");
  await expect(notice).toContainText("Enable device storage");
  await expect(notice).toBeInViewport();
  await notice.getByRole("button", { name: "Dismiss" }).tap();
  await expect(notice).toHaveCount(0);
  await swipeAndConfirm();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.locator(".chatRow.result:visible")).toHaveCount(0);
  await expect(notice).toHaveCount(0);

  const device = (await agent.view()).devices.find(device => device.access === "edit")!;
  await agent.request({ action: "forget", device: device.id });
  await expect(page.getByText(/no longer has access/).first()).toBeVisible();
});
