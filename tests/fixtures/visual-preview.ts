import type { Benefit } from "../../src/lib/benefits";

export function visualPreview(mode: string, records: Benefit[]): Benefit[] {
  if (mode === "empty" || !records.length) return [];
  if (mode !== "cards") throw new Error("未知视觉预览模式");
  const base = records[0];
  return ["active", "expiring", "pending_verification", "ended"].map((status, i) => ({
    ...base,
    id: "demo-" + (i + 1),
    status,
    claim_deadline: i === 1 ? "2099-01-01" : base.claim_deadline,
    claim_conditions: i === 2 ? null : base.claim_conditions,
    title:
      ["模型调用额度", "多项额度与较长服务名称的换行验证", "功能试用", "活动结束后的详情"][i] + " · 演示",
    services: i === 1 ? ["用于视觉测试的长名称服务及适用模型范围"] : base.services,
    quotas:
      i === 2 ? [] : i === 1 ? [...base.quotas, { amount: 5, unit: "次", terms: "演示用量" }] : base.quotas,
  }));
}
