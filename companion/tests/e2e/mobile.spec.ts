import { test, expect } from "@playwright/test";
test.use({ viewport: { width: 375, height: 812 } });
test("connects explicitly and forgets credentials on disconnect",async({page})=>{
  let requests = 0;
  await page.routeWebSocket("**/api/v2/relay", socket => socket.onMessage(raw=>{
    requests++;
    expect(JSON.parse(String(raw))).toMatchObject({type:"authenticate",role:"mobile",token:"1".repeat(64)});
    socket.send(JSON.stringify({type:"authenticated",role:"mobile",version:2,device:"phone",session:crypto.randomUUID()}));
    socket.send(JSON.stringify({type:"presence",peers:[]}));
  }));
  await page.goto("http://127.0.0.1:3000");
  await expect(page.getByLabel("Device token")).toBeVisible();
  expect(requests).toBe(0);
  await page.getByLabel("Device token").fill("1".repeat(64));
  await page.getByLabel("Shared encryption key").fill("2".repeat(64));
  await page.getByRole("button",{name:"Connect for this session"}).click();
  await expect(page.getByRole("heading",{name:"Projects"})).toBeVisible();
  for(const tab of ["Needs Attention","Settings"]){
    await page.getByRole("button",{name:tab,exact:true}).click();
    await expect(page.getByRole("heading",{name:tab})).toBeVisible();
  }
  await page.getByRole("button",{name:"dark",exact:true}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme","dark");
  await expect(page.getByText("Connection")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Disconnect"})).toHaveCount(0);
  await page.getByRole("button",{name:"Desktops",exact:true}).click();
  await page.getByRole("button",{name:"Disconnect"}).click();
  await page.getByRole("dialog",{name:"Disconnect this device?"}).getByRole("button",{name:"Disconnect"}).click();
  await expect(page.getByLabel("Device token")).toHaveValue("");
  await expect(page.locator("body")).not.toHaveCSS("position","fixed");
  await expect(page.locator("html")).not.toHaveCSS("overflow","hidden");
  await expect(page.getByLabel("Shared encryption key")).toHaveValue("");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme","dark");
});
