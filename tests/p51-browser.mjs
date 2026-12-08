import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const base = process.argv[2] || "http://127.0.0.1:4321";
const records = JSON.parse(await readFile(new URL("../data/benefits.json", import.meta.url)));
const out = fileURLToPath(new URL("../artifacts/p51/", import.meta.url));
const browser = await chromium.launch();
const errors = [];
await mkdir(out, { recursive: true });
try {
  for (const [width, reducedMotion] of [[1440, "no-preference"], [390, "reduce"]]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const cards = page.locator(".benefit-card:visible");
    const visibleIds = () => cards.evaluateAll((nodes) => nodes.map((node) => node.dataset.benefitId));
    const result = page.locator("[data-result-count]");
    const pager = page.getByRole("navigation", { name: "福利分页" });
    const top = page.getByRole("button", { name: "回到顶部" });
    const params = () => new URL(page.url()).searchParams;
    await page.goto(base);
    assert.equal(await page.getByLabel("排序").inputValue(), "recommended");
    assert.equal(await cards.count(), 12);
    assert.equal((await visibleIds()).includes("aliyun-bailian-new-free-quota"), true);
    assert.equal((await visibleIds()).slice(0, 4).includes("xfyun-spark-x26-registration-tokens"), true);
    assert.equal((await visibleIds()).includes("tencent-tmt-image-translation-lite"), false);
    assert.equal(await result.innerText(), `共 ${records.length} 项`);
    assert.equal(await top.isVisible(), false);
    await page.screenshot({ path: out + `home-${width}.png`, animations: "disabled" });
    if (width === 1440) {
      await cards.first().hover();
      await page.waitForFunction(() => {
        const card = document.querySelector(".benefit-card:hover");
        return card && new DOMMatrix(getComputedStyle(card).transform).m42 === -2;
      });
    } else {
      assert.equal(await cards.first().evaluate((card) => getComputedStyle(card).transform), "none");
    }

    await pager.getByRole("button", { name: "下一页" }).click();
    assert.equal(params().get("page"), "2");
    assert.equal(await cards.count(), Math.min(12, records.length - 12));
    await page.waitForFunction(() => {
      const y = document.querySelector("#results-title").getBoundingClientRect().top;
      return y >= 0 && y <= 30;
    });
    assert.equal(await pager.getByRole("button", { name: "第 2 页" }).getAttribute("aria-current"), "page");
    const second = await visibleIds();
    await page.reload();
    assert.deepEqual(await visibleIds(), second);
    await page.getByRole("button", { name: "AI 编程", exact: true }).click();
    assert.equal(params().has("page"), false);
    const categoryIds = records.filter((item) => item.category === "AI 编程").map((item) => item.id);
    assert.equal(await result.innerText(), `共 ${categoryIds.length} 项`);
    assert((await visibleIds()).every((id) => categoryIds.includes(id)));
    await page.goBack();
    assert.equal(params().get("page"), "2");
    assert.deepEqual(await visibleIds(), second);
    await page.getByRole("searchbox").fill("百炼");
    assert.equal(params().has("page"), false);
    assert.deepEqual(await visibleIds(), ["aliyun-bailian-new-free-quota"]);
    await page.goto(new URL("/?page=99", base).href);
    assert.equal(params().get("page"), String(Math.ceil(records.length / 12)));

    const platform = page.getByRole("link", { name: /^腾讯云 \d+ 项$/ });
    assert.equal(await platform.count(), 1);
    await platform.click();
    assert.equal(params().get("brand"), "tencent-cloud");
    assert.equal(params().has("page"), false);
    const tencent = records.filter((item) => /^tencent-/.test(item.platform_id));
    assert.equal(await result.innerText(), `共 ${tencent.length} 项`);
    assert.deepEqual((await visibleIds()).sort(), tencent.map((item) => item.id).sort());
    await page.getByRole("searchbox").fill("语音识别");
    assert.deepEqual(await visibleIds(), ["tencent-asr-monthly-asr"]);
    await page.getByRole("button", { name: "移除筛选 搜索：语音识别" }).click();
    assert.equal(await cards.count(), tencent.length);
    await page.getByRole("button", { name: "清空筛选" }).click();
    assert.equal(await cards.count(), 12);

    if (width === 390) await page.locator(".filters summary").click();
    await page.getByRole("button", { name: "AI 编程", exact: true }).click();
    await page.getByLabel(/^即将到期（/).check();
    assert(await page.getByRole("button", { name: "移除筛选 AI 编程" }).isVisible());
    assert(await page.getByRole("button", { name: "移除筛选 即将到期" }).isVisible());
    if (width === 390) await page.locator(".filters summary").click();
    await page.locator("#results-title").evaluate((title) => title.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: out + `filters-${width}.png`, animations: "disabled" });
    await page.getByRole("button", { name: "清空筛选" }).click();
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await top.waitFor({ state: "visible" });
    await top.click();
    await page.waitForFunction(() => scrollY === 0);
    await top.waitFor({ state: "hidden" });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const spark = records.find((item) => item.id === "xfyun-spark-x26-registration-tokens");
    await page.goto(new URL(`/benefits/${spark.id}/`, base).href);
    assert.equal(await page.getByRole("link", { name: "查看官方规则" }).getAttribute("href"), spark.source_url);
    assert.equal(await page.getByRole("link", { name: "前往官方领取" }).getAttribute("href"), spark.claim_url);
    console.log(`${width}px recommendation, filter chips, brand, URL pagination and back to top OK`);
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
