import { test, expect } from "@playwright/test";
for (const width of [320, 375, 390, 430, 768]) {
  test("enrollment and invalid key feedback at " + width, async ({page})=>{
    await page.setViewportSize({width,height:780});
    await page.goto("http://127.0.0.1:3000");
    await page.getByLabel("Device token").fill("invalid");
    await page.getByLabel("Shared encryption key").fill("invalid");
    await page.getByRole("button",{name:"Connect for this session"}).press("Enter");
    await expect(page.getByRole("alert").filter({hasText:"two distinct"})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
