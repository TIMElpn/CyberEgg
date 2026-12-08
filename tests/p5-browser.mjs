import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const [base = "http://127.0.0.1:4321", site, email] = process.argv.slice(2);
const out = process.env.P5_SCREENSHOT_DIR || fileURLToPath(new URL("../artifacts/p5/", import.meta.url));
const items = JSON.parse(await readFile(new URL("../data/benefits.json", import.meta.url)));
const available = items.filter((item) => ["active", "expiring"].includes(item.status));
const detail = "/benefits/aliyun-bailian-new-free-quota/";
const qualified = (path) => new URL(path, site).href;
const browser = await chromium.launch();
const errors = [];
try {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const urlsRequested = new Set();
  page.on("request", (request) => urlsRequested.add(request.url()));
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  async function metadata(path, indexed, canonicalPage = true) {
    const response = await page.goto(base + path);
    assert.equal(response.status(), 200);
    assert.match(await page.title(), /CyberEgg/);
    const meta = (name) => page.locator(`meta[name="${name}"]`).getAttribute("content");
    const og = (name) => page.locator(`meta[property="og:${name}"]`).getAttribute("content");
    assert((await meta("description")).length > 10);
    assert.equal(await og("title"), await page.title());
    assert.equal(await og("description"), await meta("description"));
    assert.equal(await page.locator('meta[name="robots"]').count(), site && indexed ? 0 : 1);
    const canonical = page.locator('link[rel="canonical"]');
    if (site && canonicalPage) {
      assert.equal(await canonical.getAttribute("href"), qualified(path.split("?")[0]));
      assert.equal(await og("url"), await canonical.getAttribute("href"));
      assert.equal(await og("image"), qualified("/share.png"));
    } else {
      assert.equal(await canonical.count(), 0);
      assert.equal(await page.locator('meta[property="og:url"]').count(), 0);
      if (!site) assert.equal(await page.locator('meta[property="og:image"]').count(), 0);
    }
  }
  await metadata("/?q=Token", true);
  await metadata(detail, true);
  await metadata("/favorites/", false);
  await metadata("/contact/", false);
  await metadata("/404.html", false, false);
  const sitemap = await (await context.request.get(base + "/sitemap.xml")).text();
  const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (match) => match[1]);
  assert.deepEqual(urls, site ? [qualified("/"), ...available.map((item) => qualified(`/benefits/${item.id}/`))] : []);
  const robots = await (await context.request.get(base + "/robots.txt")).text();
  assert.equal(robots, site ? `User-agent: *\nAllow: /\nSitemap: ${qualified("/sitemap.xml")}\n` : "User-agent: *\nDisallow: /\n");
  const share = await context.request.get(base + "/share.png");
  assert.equal(share.status(), 200);
  assert.match(share.headers()["content-type"], /image\/png/);

  if (!site) await mkdir(out, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto(base + "/");
    assert.equal(await page.locator(".benefit-card").count(), items.length);
    assert.equal(await page.locator(".demo-notice").count(), 0);
    const geometry = await page.locator(".benefit-card:visible").evaluateAll((cards) => cards.map((card) => {
      const { x, y } = card.getBoundingClientRect();
      return { x, y, button: card.querySelector(".detail-link").getBoundingClientRect().bottom };
    }));
    if (width === 1440) {
      for (let i = 0; i + 1 < geometry.length; i += 2) {
        assert.equal(geometry[i].y, geometry[i + 1].y);
        assert.equal(geometry[i].button, geometry[i + 1].button);
      }
    } else {
      assert(geometry.every(({ x }) => x === geometry[0].x));
    }
    assert(await page.locator(".benefit-card .platform-logo img").evaluateAll(
      (images, count) => images.length === count && images.every((img) => img.complete && img.naturalWidth && new URL(img.src).origin === location.origin),
      items.length,
    ));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (!site) await page.screenshot({ path: out + `home-${width}.png`, animations: "disabled" });
    await page.keyboard.press("Tab");
    await page.getByRole("link", { name: "跳到主要内容" }).waitFor();
    assert.equal(await page.locator(":focus").innerText(), "跳到主要内容");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(":focus").getAttribute("id"), "main-content");
    await page.goto(base + detail);
    assert(await page.getByRole("link", { name: "前往官方领取" }).isVisible());
    if (!site) await page.screenshot({ path: out + `detail-${width}.png`, fullPage: true, animations: "disabled" });
    await page.getByRole("link", { name: "反馈这条福利" }).click();
    const feedback = page.getByLabel("可编辑的信息纠错草稿");
    assert((await feedback.inputValue()).includes(base + detail));
    if (!site && width === 390) {
      await page.screenshot({ path: out + "contact-390.png", fullPage: true, animations: "disabled" });
    }
    await feedback.fill("补充一条公开的领取条件");
    await page.getByRole("button", { name: "复制纠错草稿" }).click();
    await page.getByText("草稿已复制", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await feedback.inputValue());
    await page.getByRole("link", { name: "商务合作", exact: true }).click();
    const partnership = page.getByLabel("可编辑的商务合作草稿");
    await partnership.fill("机构名称：测试");
    await page.getByRole("button", { name: "复制合作草稿" }).click();
    await page.locator("#partnership").getByText("草稿已复制", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await partnership.inputValue());
    const mail = page.locator('a[href^="mailto:"]');
    if (email) {
      assert.equal(await mail.count(), 2);
      assert((await mail.first().getAttribute("href")).startsWith(`mailto:${email}?subject=`));
    } else {
      assert.equal(await mail.count(), 0);
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log(`${width}px layout, keyboard, logos, drafts and clipboard OK`);
  }
  assert([...urlsRequested].every((url) => new URL(url).origin === new URL(base).origin));
  assert(![...urlsRequested].some((url) => /\.(woff2?|otf|ttf)(\?|$)/i.test(url)));
  assert.deepEqual(errors, []);
  console.log(site ? "Configured metadata, sitemap and robots OK" : "Preview metadata, robots and screenshots OK");
} finally {
  await browser.close();
}
