import assert from "node:assert/strict";
import test from "node:test";
import { filterBenefits, readQuery, writeQuery } from "../src/lib/directory.ts";
import { readFavorites, saveFavorite } from "../src/lib/favorites.ts";

const now = new Date("2026-12-07T00:05:00+08:00");
const sample = (id, fields = {}) => ({
  id,
  title: "免费调用",
  platform_name: "百炼",
  platform_id: "aliyun-bailian",
  category: "大模型与 API",
  benefit_type: "免费额度",
  status: "active",
  services: ["Qwen2.5-Coder"],
  claim_conditions: ["首次开通且需实名认证。"],
  quotas: [{ amount: 100, unit: "万 Token", terms: "按模型计算" }],
  updated_at: "2026-12-06T23:55:00+08:00",
  first_seen_at: "2026-12-05T16:00:00+08:00",
  claim_deadline: null,
  ...fields,
});
const ids = (items, query = "") =>
  filterBenefits(items, readQuery(new URLSearchParams(query)), now).map((item) => item.id);

test("搜索中文、全角英语和模型名，多个关键词全部匹配", () => {
  const items = [sample("a"), sample("b", { services: ["其他模型"] })];
  assert.deepEqual(ids(items, "q=百炼%20ＱＷＥＮ2.5"), ["a"]);
  assert.deepEqual(ids(items, "q=%20%20"), ["a", "b"]);
  assert.deepEqual(ids(items, "q=百炼%20不存在"), []);
});

test("分类、类型、门槛、状态与更新时间跨组取交集，同组取并集", () => {
  const items = [
    sample("a"),
    sample("b", { claim_conditions: ["仅限在校学生"], status: "expiring" }),
    sample("c", { claim_conditions: ["资格以控制台审核结果为准"] }),
    sample("d", { category: "AI 编程" }),
    sample("e", { benefit_type: "代金券" }),
    sample("f", { updated_at: "2026-12-01T00:00:00+08:00" }),
    sample("g", { status: "ended" }),
  ];
  assert.deepEqual(
    ids(
      items,
      "category=大模型与 API&type=免费额度&gate=new&gate=student&status=active&status=expiring&updated=3",
    ),
    ["a", "b"],
  );
});

test("未知和否定条件不命中正向门槛，明确空数组代表无门槛", () => {
  const items = [
    sample("none", { claim_conditions: [] }),
    sample("unknown", { claim_conditions: null }),
    sample("negative", { claim_conditions: ["无需实名认证，非学生专属。"] }),
    sample("optional", { claim_conditions: ["可选实名认证。"] }),
    sample("ambiguous", { claim_conditions: ["学生认证及实名认证规则以公告为准。"] }),
    sample("returning", { claim_conditions: ["仅限非首次开通的账户。"] }),
    sample("student", { claim_conditions: ["须通过学生认证。"] }),
  ];
  assert.deepEqual(ids(items, "gate=none"), ["none"]);
  assert.deepEqual(ids(items, "gate=verified"), ["student"]);
  assert.deepEqual(ids(items, "gate=student"), ["student"]);
  assert.deepEqual(ids(items, "gate=new"), []);
});

test("今天与近三天使用北京时间的自然日", () => {
  const items = [
    sample("today", { updated_at: "2026-12-06T16:00:00Z" }),
    sample("yesterday"),
    sample("invalid", { updated_at: "not-a-date" }),
  ];
  assert.deepEqual(ids(items, "updated=today"), ["today"]);
  assert.deepEqual(ids(items, "updated=3"), ["today", "yesterday"]);
});

test("排序覆盖更新、收录、到期，未知和已过截止的记录排后", () => {
  const items = [
    sample("unknown", { updated_at: "2026-12-04", first_seen_at: "2026-12-07" }),
    sample("day", { claim_deadline: "2026-12-07", first_seen_at: "2026-12-02" }),
    sample("instant", { claim_deadline: "2026-12-07T12:00:00+08:00", updated_at: "2026-12-07" }),
    sample("past", { status: "ended", claim_deadline: "2026-12-05" }),
    sample("invalid", { claim_deadline: "2026-02-31" }),
  ];
  assert.equal(ids(items, "sort=updated")[0], "instant");
  assert.equal(ids(items, "sort=added")[0], "unknown");
  assert.deepEqual(ids(items, "sort=deadline").slice(0, 2), ["instant", "day"]);
});

test("URL 可往返恢复，丢弃无效状态且保留其他参数", () => {
  const original = new URLSearchParams(
    "q=百炼&status=active&status=oops&status=active&gate=new&sort=deadline&other=1",
  );
  const query = readQuery(original);
  const result = writeQuery(original, query);
  assert.deepEqual(readQuery(result), query);
  assert.deepEqual(result.getAll("status"), ["active"]);
  assert.equal(result.get("other"), "1");
  assert.equal(original.getAll("status").length, 3);
});

test("默认推荐优先保留可领的旗舰限免、大额 Token 和办公权益", () => {
  const items = [
    sample("ended", { category: "办公 Agent", status: "ended" }),
    sample("tts", { quotas: [{ amount: 8_000_000, unit: "字符", terms: "指定音色" }] }),
    sample("api"),
    sample("agent", { category: "办公 Agent", quotas: [] }),
    sample("qoder-cn-minimax-m4-discount", {
      category: "AI 编程", status: "expiring", claim_deadline: "2026-12-12",
    }),
  ];
  assert.equal(readQuery(new URLSearchParams()).sort, "recommended");
  assert.deepEqual(ids(items), ["qoder-cn-minimax-m4-discount", "api", "agent", "tts", "ended"]);
  assert.deepEqual(ids(items, "sort=updated"), ["agent", "api", "ended", "qoder-cn-minimax-m4-discount", "tts"]);
});

test("母品牌和页码可分享，腾讯云产品仍可按产品名称搜索", () => {
  const items = [
    sample("cases", { platform_id: "tencent-tmt", platform_name: "腾讯云机器翻译" }),
    sample("voice", { platform_id: "tencent-asr", platform_name: "腾讯云语音识别" }),
    sample("other"),
  ];
  const params = new URLSearchParams("brand=tencent-cloud&page=2");
  const query = readQuery(params);
  assert.equal(query.page, 2);
  assert.equal(readQuery(new URLSearchParams("page=2.4")).page, 1);
  assert.equal(writeQuery(new URLSearchParams(), query).toString(), params.toString());
  assert.deepEqual(ids(items, "brand=tencent-cloud"), ["cases", "voice"]);
  assert.deepEqual(ids(items, "brand=tencent-cloud&q=语音识别"), ["voice"]);
});

test("收藏只保存稳定 ID 与领取进度，忽略损坏记录", () => {
  const values = new Map([
    ["unrelated", "claimed"],
    ["cyberegg:favorite:bad", "unknown"],
  ]);
  const storage = {
    get length() {
      return values.size;
    },
    key: (i) => [...values.keys()][i],
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  saveFavorite(storage, "bailian", "pending");
  assert.equal(readFavorites(storage).get("bailian"), "pending");
  saveFavorite(storage, "bailian", "claimed");
  assert.deepEqual([...readFavorites(storage)], [["bailian", "claimed"]]);
  saveFavorite(storage, "bailian", null);
  assert.equal(readFavorites(storage).size, 0);
});
