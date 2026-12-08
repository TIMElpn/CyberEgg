// Run against the built site. Pass a second URL to also inspect the isolated cards preview.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] || "http://127.0.0.1:4321";
const demo = process.argv[3];
const empty = process.argv[4];
const out = process.env.P2_SCREENSHOT_DIR || fileURLToPath(new URL("../artifacts/p2/", import.meta.url));
const records = JSON.parse(await readFile(new URL("../data/benefits.json", import.meta.url)));
const [record] = records;
const primaryCard = (page) => page.locator(`[data-benefit-id="${record.id}"]`);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
const page = await browser.newPage({ deviceScaleFactor: 1, timezoneId: "Asia/Shanghai" });
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(error.message));
async function layout() {
  await page.evaluate(() => document.fonts.ready);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面横向溢出");
  assert(
    await page.locator("img").evaluateAll((images) => images.every((i) => i.complete && i.naturalWidth > 0)),
    "图片加载失败",
  );
}
async function capture(name) {
  await layout();
  await page.screenshot({ path: path.join(out, name + ".png"), fullPage: true, animations: "disabled" });
}
try {
  for (const [width, height] of [
    [1440, 900],
    [1920, 1080],
    [1672, 941],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(base);
    assert.equal(await page.locator(".benefit-card").count(), records.length);
    assert.equal(await page.locator(".demo-notice").count(), 0);
    // P3 activates the search control. Verify it filters and can restore the full list.
    const search = page.getByRole("searchbox");
    assert.equal(await search.isEnabled(), true);
    await search.fill("P2-regression-no-match");
    assert.equal(await page.locator(".benefit-card:visible").count(), 0);
    await search.fill("");
    assert.equal(await page.locator(".benefit-card:visible").count(), Math.min(12, records.length));
    if (width === 390) {
      assert.equal(await page.locator(".filters details").getAttribute("open"), null);
      await page.locator(".filters summary").click();
      assert.equal(await page.locator(".filters details").getAttribute("open"), "");
      await page.getByText("学生专属", { exact: true }).waitFor({ state: "visible" });
      await page.locator(".filters summary").click();
      await page.getByText("学生专属", { exact: true }).waitFor({ state: "hidden" });
      assert((await page.locator(".benefit-card").first().boundingBox()).y < height);
    }
    await capture("home-" + width);
    await primaryCard(page).getByRole("link", { name: "查看详情" }).click();
    await page.reload();
    assert.equal(new URL(page.url()).pathname, "/benefits/" + record.id + "/");
    assert.equal(await page.locator("h1").innerText(), record.title);
    assert.equal(await page.locator(".claim-link:visible").getAttribute("href"), record.claim_url);
    assert.equal(
      await page.getByRole("link", { name: "查看官方规则" }).getAttribute("href"),
      record.source_url,
    );
    assert(await page.getByText("官方未注明", { exact: true }).isVisible());
    await capture("detail-" + width);
    await page.getByRole("link", { name: "返回福利大全" }).click();
    assert.equal(new URL(page.url()).pathname, "/");
    console.log(width + "px home, detail, navigation, images and geometry OK");
  }
  await page.goto(base + "/benefits/" + record.id + "/");
  for (const [label, url] of [
    ["前往官方领取", record.claim_url],
    ["查看官方规则", record.source_url],
  ]) {
    await page.context().route(url, (route) => route.fulfill({ body: "Official link navigation check" }));
    const popupReady = page.waitForEvent("popup");
    await page.getByRole("link", { name: label }).click();
    const popup = await popupReady;
    await popup.waitForLoadState();
    assert.equal(popup.url(), url);
    await popup.close();
  }
  for (const width of [768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base);
    await layout();
    await page.goto(base + "/benefits/" + record.id + "/");
    await layout();
  }
  if (demo) {
    await page.setViewportSize({ width: 1672, height: 941 });
    await page.goto(demo);
    assert(await page.locator(".demo-notice").isVisible());
    const cards = await page.locator(".benefit-card").all();
    assert.equal(cards.length, 4);
    const [a, b, c] = await Promise.all(cards.slice(0, 3).map((card) => card.boundingBox()));
    assert.equal(a.y, b.y);
    assert(c.y > a.y);
    await capture("demo-home-1672");
    for (const id of ["demo-2", "demo-3", "demo-4"]) {
      await page.goto(demo + "/benefits/" + id + "/");
      assert(await page.locator(".demo-notice").isVisible());
      await layout();
      assert.equal(await page.locator(".claim-link").count(), 0);
    }
    console.log("Labelled four-card fixture and detail variants OK");
  }
  if (empty) {
    await page.goto(empty);
    assert.equal(await page.locator(".benefit-card").count(), 0);
    assert(await page.getByText("暂无已核验的福利。").isVisible());
    console.log("Empty fixture OK");
  }
  await page.goto(base);
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus-visible").innerText(), "跳到主要内容");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus-visible").getAttribute("aria-label"), "CyberEgg 首页");
  await primaryCard(page).getByRole("link", { name: "查看详情" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL("**/benefits/" + record.id + "/");
  await page.clock.setFixedTime(new Date("2035-01-01T00:15:00+08:00"));
  await page.goto(base);
  assert.equal(await page.locator(".summary-day").innerText(), "01-01");
  assert.deepEqual((await page.locator(".stats strong b").allInnerTexts()).slice(0, 2), ["0", "0"]);
  assert.deepEqual(errors, []);
  console.log("No browser errors");
} finally {
  await browser.close();
}
