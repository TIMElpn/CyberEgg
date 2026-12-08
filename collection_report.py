"""按北京时间生成可直接审阅的采集摘要和福利简报。"""

from collections import Counter
from datetime import datetime, timedelta, timezone

BEIJING = timezone(timedelta(hours=8))


def beijing_date(value):
    return datetime.fromisoformat(value).astimezone(BEIJING).date()


def daily_brief(records, day):
    lines = [f"# CyberEgg 福利简报 · {day}", ""]
    available = [item for item in records if item["status"] in ("active", "expiring")]
    for heading, items in (
        ("今日新增", [item for item in available if beijing_date(item["first_seen_at"]) == day]),
        ("规则有更新", [item for item in available if beijing_date(item["first_seen_at"]) != day
                   and beijing_date(item["updated_at"]) == day]),
    ):
        lines.extend([f"## {heading}", ""])
        if not items:
            lines.extend(["暂无。", ""])
        for item in items:
            lines.append(f"- **{item['title']}**（{item['platform_name']}）")
            for quota in item["quotas"]:
                quota_label = (f"{quota['amount']:g} {quota['unit']}" if quota["amount"] is not None
                               else f"官方未公布具体额度（{quota['unit']}）")
                lines.append(f"  - {quota_label}。{quota['terms']}")
            if item["claim_conditions"]:
                lines.append("  - 领取条件为 " + "；".join(item["claim_conditions"]))
            if item["claim_deadline"]:
                lines.append(f"  - 领取截止为 {item['claim_deadline']}。")
            if item["usage_validity"]:
                lines.append(f"  - 使用期限为 {item['usage_validity']}")
            lines.append(f"  - [官方规则]({item['source_url']}) · [官方入口]({item['claim_url']})")
        if items:
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def source_summary(events):
    counts = {}
    for event in events:
        counts.setdefault(event["source_id"], Counter())[event["result"]] += 1
    return counts


def publication_changed(old, new):
    def daily_snapshot(records):
        return {
            item["id"]: item | {"last_verified_at": beijing_date(item["last_verified_at"])}
            for item in records
        }
    return daily_snapshot(old) != daily_snapshot(new)
