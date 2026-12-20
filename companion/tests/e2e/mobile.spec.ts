import { test, expect } from "@playwright/test";
test.use({ viewport: { width: 375, height: 812 } });
test("demo approval and chat creation", async ({ page }) => {
  await page.goto("http://127.0.0.1:3000");
  await page.getByText("Explore demo").click();
  await page.getByText("Allow once").click();
  await expect(page.getByText("Response sent")).toBeVisible();
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByText("Create chat").click();
  await page.getByLabel("Message").fill("Check the changes");
  await page.getByLabel("Send", { exact: true }).click();
  await expect(page.getByText("Check the changes")).toBeVisible();
});

test("keeps drafts separate when switching projects",async({page})=>{
  await page.goto("http://127.0.0.1:3000");
  await page.getByText("Explore demo").click();
  await page.getByLabel("Message",{exact:true}).fill("private draft");
  await page.getByLabel("Conversations").click();
  await page.getByRole("combobox",{name:"Project"}).selectOption("mobile");
  await expect(page.getByRole("heading",{name:"Sync session history"})).toBeVisible();
  await expect(page.getByLabel("Message",{exact:true})).toHaveValue("");
  await page.getByLabel("Conversations").click();
  await page.getByRole("combobox",{name:"Project"}).selectOption("ade");
  await expect(page.getByLabel("Message",{exact:true})).toHaveValue("private draft");
});
