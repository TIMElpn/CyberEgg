import snapshot from "../../data/benefits.json";

export interface Benefit {
  id: string;
  platform_id: string;
  platform_name: string;
  title: string;
  category: string;
  benefit_type: string;
  status: string;
  quotas: { amount: number | null; unit: string; terms: string }[];
  services: string[];
  claim_conditions: string[] | null;
  claim_steps: string[];
  source_url: string;
  claim_url: string;
  claim_deadline: string | null;
  usage_validity: string | null;
  first_seen_at: string;
  updated_at: string;
  last_verified_at: string;
}

export const preview = import.meta.env.DEV ? process.env.CYBEREGG_PREVIEW : undefined;
export const benefits: Benefit[] = preview
  ? (await import("../../tests/fixtures/visual-preview")).visualPreview(preview, snapshot)
  : snapshot;
export const states: Record<string, string> = {
  active: "有效",
  expiring: "即将到期",
  pending_verification: "待核验",
  ended: "已结束",
};
export const categories = ["大模型与 API", "AI 编程", "办公 Agent", "AI 创作", "云与算力", "其他 AI 资源"];
export const detailPath = (item: Benefit) => "/benefits/" + item.id + "/";
export { day } from "./dates";
export function quotaText(quota: Benefit["quotas"][number]) {
  if (quota.amount === null) return "数值未公开（" + quota.unit + "）";
  return (
    (quota.terms.includes("通常") ? "通常 " : "") + quota.amount.toLocaleString("zh-CN") + " " + quota.unit
  );
}
export function shortValidity(value: string | null) {
  return value?.split(/[，。]/)[0] || "官方未注明";
}
