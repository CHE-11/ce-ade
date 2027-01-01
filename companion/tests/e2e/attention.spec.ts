import { test, expect } from "@playwright/test";

test.describe("Companion composer across viewport sizes", () => {
  test.use({ hasTouch: true, reducedMotion: "reduce" });
  for (const colorScheme of ["light", "dark"] as const) {
    test(`touch, keyboard and long worktree names in ${colorScheme} mode`, async ({page}) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.goto("http://127.0.0.1:3000/demo");
      await page.getByRole("button", { name: "New chat in ce-ade", exact: true }).tap();
      const picker = (name: string) => page.getByRole("combobox", {name, exact: true});
      const draft = page.getByRole("textbox", { name: "Message", exact: true });
      await draft.fill("Check keyboard navigation");
      for (const width of [320, 768, 1440]) {
        await page.setViewportSize({width, height: 760});
        await picker("Worktree").tap();
        const dialog = page.getByRole("dialog", {name:"Worktree"});
        await expect(dialog.getByRole("option", {name:/screen-reader-support/})).toBeVisible();
        await expect(dialog).toBeInViewport({ratio: 1});
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.keyboard.press("Escape");
        await expect(picker("Worktree")).toBeFocused();
        await picker("Model").press("Enter");
        await picker("Search Model").fill("Fast");
        await page.keyboard.press("Enter");
        await expect(picker("Model")).toBeFocused();
        await expect(picker("Model")).toContainText("Fast");
        await expect(draft).toHaveValue("Check keyboard navigation");
        for (const name of ["Provider", "Model", "Thinking"]) {
          await expect(picker(name)).toBeInViewport({ratio:1});
        }
      }
    });
  }
});

test("demo decisions update the attention queue without leaving the selected desktop", async ({page}) => {
  await page.goto("http://127.0.0.1:3000/demo");
  await page.getByRole("combobox", {name:"Desktop", exact:true}).click();
  await page.getByRole("option", {name:/Studio PC/}).click();
  await page.getByRole("navigation").getByText("Needs Attention").click();
  for (const [title, action] of [
    ["Refine the command palette", "Deny"],
    ["Update the project sidebar", "Submit answers"],
    ["Review the offline sync plan", "Request changes"],
  ]) {
    const row = page.getByRole("button", {name:new RegExp(title)});
    await row.click();
    if (action === "Submit answers") await page.getByText("By folder", {exact:true}).click();
    if (action === "Request changes") await page.getByLabel("Plan feedback").fill("Include offline retries");
    await page.getByRole("button", {name:action, exact:true}).click();
    await page.getByRole("button", {name:"Back", exact:true}).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("combobox", {name:"Desktop", exact:true})).toContainText("Studio PC");
  }
});

test("New Chat keeps the draft while model choices follow the selected provider", async ({ page }) => {
  await page.goto("http://127.0.0.1:3000/demo");
  await page.getByRole("button", { name: "New chat in ce-ade", exact: true }).click();
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("review these changes");
  const combo = (name: string) => page.getByRole("combobox", { name, exact: true });
  await combo("Provider").click();
  await page.getByRole("option", { name: "Claude", exact: true }).click();
  await expect(draft).toHaveValue("review these changes");
  await combo("Model").click();
  await expect(page.getByRole("option", { name: /Codex/ })).toHaveCount(0);
  await page.getByRole("option", { name: /Claude Fast/ }).click();
  await expect(combo("Thinking")).toContainText("Low");
  await combo("Thinking").click();
  await page.getByRole("option", { name: "High", exact: true }).click();
  await expect(combo("Thinking")).toContainText("High");
  await expect(draft).toHaveValue("review these changes");
  const send = page.getByRole("button", { name: "Send message" });
  await send.click();
  await expect(combo("Thinking")).toContainText("High");
  await expect(page.getByText("review these changes", {exact:true}).last()).toBeVisible();
  await draft.fill("Please continue");
  await combo("Provider").click();
  await page.getByRole("option", { name: /Codex/ }).click();
  await expect(page.getByText(/Sending switches to/)).toBeVisible();
  await expect(draft).toHaveValue("Please continue");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(combo("Provider")).toContainText("Claude");
  await expect(combo("Thinking")).toContainText("High");
  await combo("Provider").click();
  await page.getByRole("option", { name: /Codex/ }).click();
  await combo("Model").click();
  await page.getByRole("option", { name: /Codex Pro/ }).click();
  await send.click();
  await expect(page.locator(".replyProvider:visible")).toHaveText(["Claude","Codex"]);
  await page.getByRole("button", { name:"Back", exact:true }).click();
  await page.getByRole("button", { name:"Compact list", exact:true }).click();
  await page.getByRole("button", { name:/review these changes/ }).click();
  await expect(combo("Model")).toContainText("Codex Pro");
  await expect(page.getByText("Please continue", {exact:true})).toBeVisible();
});

test("desktop scope, attention filters and project preferences", async ({ page }) => {
  await page.goto("http://127.0.0.1:3000/demo");
  const desktop = page.getByRole("combobox", { name: "Desktop", exact: true });
  await desktop.press("Enter");
  await page.getByRole("option", { name: /Laptop/ }).click();
  await expect(page.getByRole("button", { name: /Permissions · Read only/ })).toBeVisible();
  await page.getByRole("navigation").getByText("Needs Attention").click();
  await expect(desktop).toContainText("Laptop");
  await expect(page.getByText("Nothing needs your attention")).toBeVisible();
  await desktop.click();
  await page.getByRole("option", { name: /Studio PC/ }).click();
  await expect(page.getByRole("heading", { name: /Waiting for you/ })).toBeVisible();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("combobox", { name: "Request", exact: true }).click();
  await page.getByRole("option", { name: "Plan review" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".result:visible")).toHaveCount(1);
  await page.getByRole("navigation").getByText("Projects").click();
  await expect(desktop).toContainText("Studio PC");
  await page.getByRole("button", { name: "Compact list" }).click();
  await expect(page.locator(".result:visible")).toHaveCount(40);
  await page.reload();
  await expect(page.getByRole("button", { name: "Compact list" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await desktop.press("Enter");
  await page.keyboard.press("Escape");
  await expect(desktop).toBeFocused();
});

test("a desktop draft fills the input, survives phone edits and clears once sent", async ({ page }) => {
  await page.goto("http://127.0.0.1:3000/demo");
  await page.getByRole("button", { name: "Compact list" }).click();
  await page.getByRole("button", { name: /Document deployment · 1/ }).first().click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const desktop = "Add the rollback steps to the deployment guide.";
  await expect(input).toHaveValue(desktop);
  await input.fill("");
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "Use desktop draft" }).click();
  await expect(input).toHaveValue(desktop);
  await input.fill(desktop + " Keep it short.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(desktop + " Keep it short.", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(page.getByRole("button", { name: "Use desktop draft" })).toHaveCount(0);
  await input.fill("Next");
  await expect(input).toHaveValue("Next");
});

test.describe("Touch archive gestures on chat rows", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 780 }, reducedMotion: "reduce" });

  test("touch swipe and long press on row text archive confirmed idle chats", async ({ page }) => {
    await page.goto("http://127.0.0.1:3000/demo");
    await page.getByRole("button", { name: "Compact list" }).tap();
    const cdp = await page.context().newCDPSession(page);

    const firstRow = page.getByRole("button", { name: /Document deployment · 1/ }).first();
    const firstText = firstRow.locator("span").first();
    const box1 = (await firstText.boundingBox())!;
    const x1 = Math.round(box1.x + box1.width / 2);
    const y1 = Math.round(box1.y + box1.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x1, y: y1, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x1 - 12, y: y1, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x1 - 90, y: y1 + 4, id: 1 }] });
    await expect(firstRow).toContainText("Archive");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const dialog = page.locator("#confirm-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Archive chat", exact: true }).tap();
    await expect(firstRow).toHaveCount(0);

    const secondRow = page.getByRole("button", { name: /Review keyboard bindings · 1/ }).first();
    // Keep the target when the modal makes the row inaccessible to role queries.
    const secondText = await secondRow.locator("span").first().elementHandle();
    const box2 = (await secondText.boundingBox())!;
    const x2 = Math.round(box2.x + box2.width / 2);
    const y2 = Math.round(box2.y + box2.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x2, y: y2, id: 2 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x2 + 2, y: y2 - 2, id: 2 }] });
    await expect(dialog).toBeVisible({ timeout: 2000 });
    // Some touch browsers dispatch a MouseEvent without pointerType after the hold timer.
    const prevented = await secondText.evaluate(target => !target.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    ));
    expect(prevented).toBe(true);
    // Releasing the held finger after the modal opens must not dismiss it or open the chat.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Archive chat", exact: true }).tap();
    await expect(secondRow).toHaveCount(0);
    const thirdRow = page.getByRole("button", { name: /Inspect release configuration · 1/ }).first();
    await thirdRow.tap();
    await page.getByRole("button", { name: "Archive chat", exact: true }).press("Enter");
    await dialog.getByRole("button", { name: "Archive chat", exact: true }).tap();
    await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
    await expect(thirdRow).toHaveCount(0);
  });
});
