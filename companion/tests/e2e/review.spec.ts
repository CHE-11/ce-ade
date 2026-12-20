import { test, expect } from "@playwright/test";
for (const width of [320, 375, 390, 430]) {
  test("review and questions at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 780 });
    await page.goto("http://127.0.0.1:3000");
    await page.getByText("Explore demo").click();
    await page.locator("summary").click();
    await expect(page.getByText(/preventScroll/)).toBeVisible();
    await page.getByText("Show all context").click();
    await expect(page.getByText("Fold unchanged lines")).toBeVisible();
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByText("Always allow in all projects").click();
    await expect(page.getByText("Allow once")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(width);
    await page.screenshot({
      path: info.outputPath("review.png"),
      fullPage: true,
    });
    await page.getByLabel("Conversations").click();
    await page.getByText("Update the project sidebar").click();
    await page.getByText("Submit answer").click();
    await expect(page.getByText("Answer every question first.")).toBeVisible();
    await page.getByText("By folder").click();
    await page.getByText("Submit answer").click();
    await expect(page.getByText("Response sent")).toBeVisible();
    await page.getByText("Stop turn").click();
    await expect(page.getByText("Stopped")).toBeVisible();
    await page.getByLabel("Conversations").click();
    await page.getByText(/Desktops and notifications/).click();
    await page.getByLabel("Theme").selectOption("light");
    await page.getByLabel("Back to chat").click();
    await page.getByLabel("Conversations").click();
    await page.getByPlaceholder("Search conversations").fill("sidebar");
    await expect(page.locator(".row")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("search.png") });
  });
}
