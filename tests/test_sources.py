from datetime import datetime
import hashlib

import collect
import requests


NOW = datetime(2026, 12, 8, 8, 15, tzinfo=collect.BEIJING)


def source(platform, **changes):
    rule = {
        "benefit_key": "trial",
        "selectors": ["main"],
        "policy_sha256": hashlib.sha256("免费试用#amount积分".encode()).hexdigest(),
        "capture_amount": r"免费试用(\d+)积分",
        "benefit": {
            "title": "测试试用", "category": "AI 编程", "benefit_type": "试用",
            "quotas": [{"amount": 10, "unit": "积分", "terms": "试用期内"}],
            "services": ["测试客户端"], "claim_conditions": ["首次注册"],
            "claim_steps": ["登录试用"], "claim_url": "https://docs.example.org/start",
            "published_at": None, "claim_deadline": None, "usage_validity": "14 天",
        },
    }
    return {
        "id": platform + "-rules", "platform_id": platform, "platform_name": platform,
        "adapter": "reviewed_html", "kind": "known", "source_type": "html", "enabled": True,
        "url": f"https://docs.example.org/{platform}", "allowed_hosts": ["docs.example.org"],
        "rules": [rule],
    } | changes


def test_multi_platform_failure_isolation_and_quota_update(tmp_path):
    output = tmp_path / "benefits.json"
    sources = [source("one"), source("two"), source("disabled", enabled=False)]
    calls = []

    def fetch(item):
        calls.append(item["platform_id"])
        if item["platform_id"] == "one":
            raise requests.Timeout("test")
        return "<main>免费试用 20 积分</main>"

    assert collect.collect(sources, output, fetch, NOW) == 1
    assert calls == ["one", "two"]
    first, = collect.read_json(output)
    assert first["id"] == "two-trial" and first["quotas"][0]["amount"] == 20
    assert first["quotas"][0]["unit"] == "积分"
    assert first["claim_deadline"] is None and first["usage_validity"] == "14 天"
    later = NOW.replace(hour=12)
    assert collect.collect(sources, output, lambda _: "<main>免费试用 30 积分</main>", later,
                           platforms={"two"}) == 0
    updated, = collect.read_json(output)
    assert updated["first_seen_at"] == first["first_seen_at"]
    assert updated["updated_at"] == later.isoformat()
    assert updated["quotas"][0]["amount"] == 30


def test_reviewed_rule_does_not_publish_changed_eligibility(tmp_path):
    output = tmp_path / "benefits.json"
    sources = [source("one")]
    good = "<main>免费试用 20 积分</main>"
    changed = "<main>免费试用 20 积分。需购买套餐。</main>"
    assert collect.collect(sources, output, lambda _: changed, NOW) == 1
    assert not output.exists()
    assert collect.collect(sources, output, lambda _: good, NOW) == 0
    assert collect.collect(sources, output, lambda _: changed, NOW.replace(hour=12)) == 1
    pending, = collect.read_json(output)
    assert pending["status"] == "pending_verification"
    assert pending["last_verified_at"] == NOW.isoformat()
