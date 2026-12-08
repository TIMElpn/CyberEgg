import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const [base = "http://127.0.0.1:4321", demo] = process.argv.slice(2);
const browser = await chromium.launch();
const errors = [];
const records = JSON.parse(await readFile(new URL("../data/benefits.json", import.meta.url)));
const active = records.filter((item) => item.status === "active").length;
const primaryCard = '[data-benefit-id="aliyun-bailian-new-free-quota"]';

try {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({
        reducedMotion,
        viewport: { width, height: 844 },
        hasTouch: width === 390,
      });
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.addInitScript(() => {
        window.pageEnters = 0;
        addEventListener("animationstart", (event) => {
          if (event.animationName === "page-enter") window.pageEnters++;
        });
      });
      await page.goto(base);
      const search = page.getByRole("searchbox");
      const card = page.locator(primaryCard);
      await search.focus();
      const searchWidth = (await search.boundingBox()).width;
      if (width === 1440) {
        await card.hover();
        const duration = await card.evaluate((el) => getComputedStyle(el).transitionDuration);
        assert(
          reducedMotion === "reduce" ? /^0s(?:, 0s)*$/.test(duration) : duration.includes("0.18s"),
          duration,
        );
      }

      const results = await page.evaluate((selector) => {
        const input = document.querySelector("input[type=search]");
        const card = document.querySelector(selector);
        return ["不存在", "百", "百炼", "zz", "百炼"].map((value) => {
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return !card.hidden;
        });
      }, primaryCard);
      assert.deepEqual(results, [false, true, true, false, true]);
      assert.equal(await page.evaluate(() => window.pageEnters), reducedMotion === "no-preference" ? 1 : 0);
      assert.equal((await search.boundingBox()).width, searchWidth);
      assert.equal(new URL(page.url()).searchParams.get("q"), "百炼");
      await page.getByRole("button", { name: "清空搜索" }).click();
      assert(await search.evaluate((input) => document.activeElement === input));
      await search.fill("百炼");

      const summary = page.locator(".filters summary");
      if (width === 390) {
        const details = page.locator(".filters details");
        await summary.tap();
        assert.equal(await details.getAttribute("open"), "");
        await summary.tap();
        assert.equal(await details.getAttribute("open"), null);
        await summary.tap();
      }
      await page.getByLabel("需认证", { exact: true }).check();
      await page.getByLabel("有效（" + active + "）", { exact: true }).check();
      await page.evaluate(() => {
        const chips = [...document.querySelectorAll("[data-category]")];
        chips[1].click();
        chips[2].click();
        chips[1].click();
      });
      assert.equal(await page.locator(".benefit-card:visible").count(), 0);
      await page.getByText("没有符合条件的福利。").waitFor();
      await page.getByRole("button", { name: "重置全部条件" }).click();
      assert.equal(await page.locator(".benefit-card:visible").count(), Math.min(12, records.length));
      const sort = page.getByLabel("排序");
      if (await page.evaluate(() => CSS.supports("appearance", "base-select"))) {
        await sort.click();
        assert(await sort.evaluate((select) => select.matches(":open")));
        await page.keyboard.press("Escape");
        assert.equal(await sort.evaluate((select) => select.matches(":open")), false);
      }
      await sort.selectOption("deadline");
      assert.equal(new URL(page.url()).searchParams.get("sort"), "deadline");
      await search.fill("百炼");

      await card.getByRole("link", { name: "查看详情" }).click();
      await page.waitForURL("**/benefits/aliyun-bailian-new-free-quota/");
      if (reducedMotion === "no-preference") {
        await page.waitForFunction(() => window.pageEnters === 1);
      }
      assert.equal(await page.evaluate(() => window.pageEnters), reducedMotion === "no-preference" ? 1 : 0);
      await page.getByRole("button", { name: "收藏福利" }).click();
      await page.getByText("已加入收藏", { exact: true }).waitFor();
      await page.getByRole("button", { name: "取消收藏" }).click();
      await page.getByText("已取消收藏", { exact: true }).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (reducedMotion === "reduce") {
        assert.equal(await page.locator(".favorite-notice").evaluate((el) => el.getAnimations().length), 0);
      }
      await page.getByRole("link", { name: "返回福利大全" }).click();
      await page.waitForURL(base + "/");
      await page.close();
      console.log(width + "px / " + reducedMotion + " motion flow OK");
    }
  }
  if (demo) {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    await page.goto(demo);
    await page.getByLabel("排序").selectOption("deadline");
    const cards = page.locator(".benefit-card:visible");
    await cards.first().waitFor();
    assert.equal(await cards.count(), 4);
    assert.equal(await cards.first().getAttribute("data-benefit-id"), "demo-2");
    await page.getByRole("searchbox").fill("不存在");
    assert.equal(await cards.count(), 0);
    await page.getByRole("button", { name: "清空搜索" }).click();
    assert.equal(await cards.count(), 4);
    await page.close();
    console.log("4-card sort and empty-state recovery OK");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
