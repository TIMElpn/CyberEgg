import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "playwright";

const [base = "http://127.0.0.1:4321", demo, empty] = process.argv.slice(2);
const detail = "/benefits/aliyun-bailian-new-free-quota/";
const benefits = JSON.parse(await readFile(new URL("../data/benefits.json", import.meta.url)));
const active = benefits.filter((item) => item.status === "active").length;
const browser = await chromium.launch();
const errors = [];
function monitor(page) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
}
async function fits(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    monitor(page);
    await page.goto(base + "/?q=不存在");
    const search = page.getByRole("searchbox");
    assert.equal(await search.inputValue(), "不存在");
    await page.getByText("没有符合条件的福利。").waitFor();
    await search.fill("BaILian");
    await page.locator(".benefit-card:visible").waitFor();
    await page.reload();
    assert.equal(await search.inputValue(), "BaILian");
    await page.getByRole("button", { name: "清空搜索" }).click();
    assert.equal(new URL(page.url()).searchParams.has("q"), false);
    await search.fill("BaILian");
    if (width === 390) await page.locator(".filters summary").click();
    await page.getByLabel("需认证", { exact: true }).check();
    await page.getByLabel("学生专属", { exact: true }).check();
    assert.equal(await page.locator(".benefit-card:visible").count(), 1);
    await page.getByLabel("有效（" + active + "）", { exact: true }).check();
    await page.getByRole("button", { name: "AI 编程", exact: true }).click();
    await page.getByText("没有符合条件的福利。").waitFor();
    await page.goBack();
    await page.locator(".benefit-card:visible").waitFor();
    await page.goForward();
    await page.getByText("没有符合条件的福利。").waitFor();
    await page.getByRole("button", { name: "重置全部条件" }).click();
    await page
      .locator('[data-benefit-id="aliyun-bailian-new-free-quota"]')
      .getByRole("link", { name: "查看详情" })
      .click();
    assert.equal(new URL(page.url()).pathname, detail);
    assert(await page.getByRole("link", { name: "前往官方领取" }).isVisible());
    await fits(page);
    await page.getByRole("button", { name: "收藏福利" }).click();
    await page.getByText("已加入收藏", { exact: true }).waitFor();
    await page.getByLabel("领取进度").selectOption("claimed");
    await page.getByRole("link", { name: "我的收藏" }).click();
    await page.locator(".benefit-card:visible").waitFor();
    assert.equal(await page.getByRole("combobox", { name: "领取进度" }).inputValue(), "claimed");
    await page.close();
    const reopened = await context.newPage();
    monitor(reopened);
    await reopened.goto(base + "/favorites/");
    const progress = reopened.getByRole("combobox", { name: "领取进度" });
    assert.equal(await progress.inputValue(), "claimed");
    await progress.selectOption("pending");
    await reopened.reload();
    assert.equal(await progress.inputValue(), "pending");
    await fits(reopened);
    await reopened.getByRole("button", { name: "取消收藏" }).click();
    await reopened.getByText("还没有收藏福利。").waitFor();
    await context.close();
    console.log(width + "px search → filter → detail → favorites → reload and remove OK");
  }
  const page = await browser.newPage();
  monitor(page);
  const lost = await page.goto(base + "/benefits/unknown-id/");
  assert.equal(lost.status(), 404);
  await page.getByRole("heading", { name: "找不到这项福利" }).waitFor();
  // Browsers report the expected HTTP 404 as a resource error.
  assert.deepEqual(
    errors.filter((error) => !error.includes("status of 404")),
    [],
  );
  errors.length = 0;
  await page.getByRole("link", { name: "返回福利大全" }).click();
  if (demo) {
    await page.goto(demo);
    const cards = page.locator(".benefit-card:visible");
    assert.equal(await cards.count(), 4);
    await page.getByLabel("排序").selectOption("deadline");
    await cards.first().getByText("多项额度", { exact: false }).waitFor();
    await page.reload();
    assert.equal(await page.getByLabel("排序").inputValue(), "deadline");
    await page.goto(demo + "/benefits/demo-4/");
    await page.getByText("此活动已结束。").waitFor();
    assert.equal(await page.locator(".claim-link").count(), 0);
    await page.goto(demo + "/benefits/demo-3/");
    await page.getByText("这项福利正在核验。").waitFor();
    await page.getByText("领取条件未公布", { exact: true }).waitFor();
    assert.equal(await page.locator(".claim-link").count(), 0);
    await page.evaluate(() => localStorage.setItem("cyberegg:favorite:demo-4", "claimed"));
    await page.goto(demo + "/favorites/");
    await page.locator(".benefit-card:visible").getByText("已结束", { exact: true }).waitFor();
    assert.equal(await page.getByRole("combobox", { name: "领取进度" }).inputValue(), "claimed");
  }
  if (empty) {
    await page.goto(empty);
    await page.getByText("暂无已核验的福利。").waitFor();
    await page.evaluate(() => localStorage.setItem("cyberegg:favorite:retired-benefit", "claimed"));
    await page.goto(empty + "/favorites/");
    await page.getByText("福利暂未收录", { exact: false }).waitFor();
  }
  assert.deepEqual(errors, []);
  if (process.env.P3_SCREENSHOT_DIR) {
    await mkdir(process.env.P3_SCREENSHOT_DIR, { recursive: true });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(base + "/");
      await page.screenshot({ path: process.env.P3_SCREENSHOT_DIR + "/home-" + width + ".png" });
      await page.goto(base + detail);
      await page.screenshot({ path: process.env.P3_SCREENSHOT_DIR + "/detail-" + width + ".png" });
    }
  }
  console.log("404, optional fixture flows, console and layout checks OK");
} finally {
  await browser.close();
}
