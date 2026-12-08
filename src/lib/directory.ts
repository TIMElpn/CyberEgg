import type { Benefit } from "./benefits.ts";
import { brandFor } from "./platforms.ts";

export const gates = {
  none: "无门槛",
  new: "新用户专享",
  student: "学生专属",
  verified: "需认证",
};
export const sortOptions = { recommended: "综合推荐", updated: "最新更新", added: "最新收录", deadline: "即将到期" };
export const updateOptions = { today: "今天", "3": "近 3 天", "7": "近 7 天", "30": "近 30 天" };
export const PAGE_SIZE = 12;
const multiKeys = ["category", "type", "gate", "status"] as const;
type Sort = keyof typeof sortOptions;
type Query = Record<(typeof multiKeys)[number], string[]> & {
  q: string;
  updated: string;
  sort: Sort;
  brand: string;
  page: number;
};

export function readQuery(params: URLSearchParams): Query {
  const values = (key: string) => [...new Set(params.getAll(key).filter(Boolean))];
  const updated = params.get("updated") ?? "";
  const sort = params.get("sort") ?? "";
  const page = Number(params.get("page"));
  return {
    q: params.get("q") ?? "",
    category: values("category"),
    type: values("type"),
    gate: values("gate").filter((value) => Object.hasOwn(gates, value)),
    status: values("status").filter((value) =>
      ["active", "expiring", "pending_verification", "ended"].includes(value),
    ),
    updated: Object.hasOwn(updateOptions, updated) ? updated : "",
    sort: Object.hasOwn(sortOptions, sort) ? (sort as Sort) : "recommended",
    brand: params.get("brand") ?? "",
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

export function writeQuery(previous: URLSearchParams, filters: Query) {
  const params = new URLSearchParams(previous);
  for (const key of [...multiKeys, "q", "updated", "sort", "brand", "page"]) params.delete(key);
  if (filters.q.trim()) params.set("q", filters.q);
  for (const key of multiKeys) for (const value of filters[key]) params.append(key, value);
  if (filters.updated) params.set("updated", filters.updated);
  if (filters.sort !== "recommended") params.set("sort", filters.sort);
  if (filters.brand) params.set("brand", filters.brand);
  if (filters.page > 1) params.set("page", String(filters.page));
  return params;
}

export function resultPage<T>(items: T[], requested: number) {
  const total = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(requested, total);
  const start = (page - 1) * PAGE_SIZE;
  return { page, total, items: items.slice(start, start + PAGE_SIZE) };
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
function claimGates(conditions?: string[] | null): string[] {
  if (!conditions) return [];
  if (!conditions.length) return ["none"];
  const clauses = conditions.flatMap((condition) => condition.split(/[，,。；;、]/));
  const affirmed = clauses.filter(
    (clause) =>
      !/无需|无须|不用|不必|不限制|可选|可自愿|建议|可能|不要求|不含|非(?:首次|新用户|学生)|not required|optional/i.test(
        clause,
      ),
  );
  const matches = (rule: RegExp) => affirmed.some((clause) => rule.test(clause));
  return [
    ...(matches(/新用户(?:专享|限定|可领)|仅限新用户|首次(?:开通|注册|激活|申请)|new users only/i)
      ? ["new"]
      : []),
    ...(matches(
      /仅限(?:在校)?学生|学生专属|(?:须|需|完成|通过).{0,6}学生(?:身份)?认证|学生认证后(?:才能)?领取|students only/i,
    )
      ? ["student"]
      : []),
    ...(matches(
      /^(?:实名认证|需认证)$|(?:须|需|必须|完成|通过).{0,10}认证|认证后(?:才能)?领取|verification required/i,
    )
      ? ["verified"]
      : []),
  ];
}

const dayMillis = 86_400_000;
const beijingOffset = 8 * 60 * 60 * 1000;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

function timestamp(value?: string | null) {
  if (!value) return NaN;
  const time = Date.parse(value);
  const datePart = value.slice(0, 10);
  const day = Date.parse(datePart);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== datePart) return NaN;
  return time;
}

export function deadlineTime(value?: string | null) {
  const time = timestamp(value);
  return value && dateOnly.test(value) ? time + dayMillis - beijingOffset : time;
}

const flagshipTrials = new Set(["qoder-cn-minimax-m4-discount"]);
const substantialCoding = new Set(["qoder-cn-personal-trial", "trae-cn-new-account", "trae-cn-monthly-login"]);
const tokenMultiplier = { token: 1, "万 token": 10_000, "亿 token": 100_000_000 };

function recommendationWeight(item: Benefit, now: Date) {
  if (!["active", "expiring"].includes(item.status) || deadlineTime(item.claim_deadline) <= now.getTime()) return 0;
  if (flagshipTrials.has(item.id)) return 5;
  if ((item.quotas ?? []).some(({ amount, unit }) =>
    (amount ?? 0) * (tokenMultiplier[normalize(unit) as keyof typeof tokenMultiplier] ?? 0) >= 1_000_000)) return 4;
  if (item.category === "办公 Agent" || substantialCoding.has(item.id)) return 3;
  if (["免费模型服务", "免费推理额度"].includes(item.benefit_type) &&
      !(item.quotas ?? []).some(({ unit }) => !normalize(unit).includes("token"))) return 2;
  return 1;
}

const beijingDay = (timestamp: number) => Math.floor((timestamp + beijingOffset) / dayMillis);

export function filterBenefits<T extends Benefit>(items: T[], query: Query, now = new Date()): T[] {
  const terms = normalize(query.q).trim().split(/\s+/).filter(Boolean);
  const today = beijingDay(now.getTime());
  const days = query.updated === "today" ? 1 : Number(query.updated);
  const include = (selections: string[], ...values: string[]) =>
    !selections.length || selections.some((value) => values.includes(value));

  const matches = items.filter((item) => {
    const brand = brandFor(item);
    const updatedDay = beijingDay(timestamp(item.updated_at));
    const text = normalize(
      [
        item.platform_name,
        item.platform_id,
        brand.name,
        item.title,
        item.category,
        item.benefit_type,
        ...(item.services ?? []),
        ...(item.claim_conditions ?? []),
        ...(item.claim_steps ?? []),
        ...(item.quotas ?? []).flatMap((quota) => [quota.unit, quota.terms]),
      ].join(" "),
    );
    return (
      terms.every((term) => text.includes(term)) &&
      (!query.brand || query.brand === brand.id) &&
      include(query.category, item.category) &&
      include(query.type, item.benefit_type) &&
      include(query.gate, ...claimGates(item.claim_conditions)) &&
      include(query.status, item.status) &&
      (!query.updated || (updatedDay <= today && updatedDay > today - days))
    );
  });

  function deadline(item: Benefit) {
    const cutoff = deadlineTime(item.claim_deadline);
    return ["active", "expiring"].includes(item.status) && cutoff > now.getTime() ? cutoff : Infinity;
  }
  const quality = (value: string) => {
    const time = timestamp(value);
    return Number.isFinite(time) ? time : -Infinity;
  };
  return matches.sort(
    (a, b) =>
      (query.sort === "recommended" ? recommendationWeight(b, now) - recommendationWeight(a, now) : 0) ||
      (query.sort === "deadline" ? deadline(a) - deadline(b) : 0) ||
      (query.sort === "added" ? quality(b.first_seen_at) - quality(a.first_seen_at) : 0) ||
      quality(b.updated_at) - quality(a.updated_at) ||
      a.id.localeCompare(b.id),
  );
}
