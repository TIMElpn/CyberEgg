import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import requests
from bs4 import BeautifulSoup

import collect


HTML = (Path(__file__).parent / "fixtures/bailian.html").read_text("utf-8")
NOW = datetime(2026, 12, 7, 10, tzinfo=timezone(timedelta(hours=8)))


@pytest.fixture
def source():
    config = next(item for item in collect.read_json(collect.SOURCES) if item["id"] == "bailian-new-free-quota")
    # The offline sample has shorter, independently reviewed wording.
    blocks = BeautifulSoup(HTML, "html.parser").select("#pc-markdown-container p, #pc-markdown-container h2")
    policy = "\n".join(re.sub(r"\s+", "", tag.get_text()) for tag in blocks[:-1])
    config["policy_sha256"] = hashlib.sha256(policy.replace("通常为100万Token", "通常为#万Token").encode()).hexdigest()
    return config


def run(path, source, html=HTML, days=0):
    return collect.collect([source], path, lambda _: html, NOW + timedelta(days=days))


def test_incremental_merge(tmp_path, source):
    path = tmp_path / "benefits.json"
    assert run(path, source) == 0
    first, = collect.read_json(path)
    assert first["quotas"][0]["amount"] == 100
    assert first["claim_deadline"] is None
    assert run(path, source, days=1) == 0
    again, = collect.read_json(path)
    assert again == first | {"last_verified_at": (NOW + timedelta(days=1)).isoformat()}
    changed = HTML.replace("100 万 Token", "80 万 Token")
    assert run(path, source, changed, 2) == 0
    updated, = collect.read_json(path)
    assert updated["id"] == first["id"] and updated["first_seen_at"] == first["first_seen_at"]
    assert updated["quotas"][0]["amount"] == 80
    assert updated["updated_at"] == updated["last_verified_at"]
    assert run(path, source, changed, 93) == 0
    later, = collect.read_json(path)
    assert later["updated_at"] == updated["updated_at"] and later["status"] == "active"


@pytest.mark.parametrize("policy", ["需先充值", "仅限付费会员", "只提供九折优惠", "无需手动领取或购买任何产品，仅限购买指定套餐后参与"])
def test_free_evidence(tmp_path, source, policy):
    path = tmp_path / "benefits.json"
    changed = HTML.replace("无需手动领取或购买任何产品", policy)
    assert run(path, source, changed) == 1
    assert not path.exists()
    run(path, source)
    assert run(path, source, changed, 1) == 1
    item, = collect.read_json(path)
    assert item["status"] == "pending_verification"
    assert item["last_verified_at"] == NOW.isoformat()


@pytest.mark.parametrize("failure", [requests.Timeout(), requests.HTTPError("404"), "<h1>空页面</h1>", HTML.replace("100 万 Token", "见控制台")])
def test_failure_keeps_snapshot(tmp_path, source, failure):
    path = tmp_path / "benefits.json"
    run(path, source)
    before = path.read_bytes()

    def fetch(_):
        if isinstance(failure, Exception):
            raise failure
        return failure

    assert collect.collect([source], path, fetch, NOW + timedelta(days=1)) == 1
    assert path.read_bytes() == before


def test_official_closure(tmp_path, source):
    path = tmp_path / "benefits.json"
    run(path, source)
    notice = HTML.replace("面向首次开通阿里云百炼的用户。", "百炼新人免费额度活动已结束。")
    assert run(path, source, notice, 1) == 0
    ended, = collect.read_json(path)
    assert ended["status"] == "ended" and ended["updated_at"] == ended["last_verified_at"]


@pytest.mark.parametrize(("deadline", "days", "state"), [
    ("2026-12-15", 0, "active"), ("2026-12-14T10:00:00+08:00", 0, "expiring"),
    ("2026-12-07", 0, "expiring"), ("2026-12-07", 1, "ended"),
    ("2026-12-07T10:00:00+08:00", 0, "ended"),
])
def test_deadline(tmp_path, source, deadline, days, state):
    path = tmp_path / "benefits.json"
    html = HTML.replace("<h2>获取免费额度", f"<p>领取截止：{deadline}</p><h2>获取免费额度")
    assert run(path, source, html, days) == 0
    item, = collect.read_json(path)
    assert item["claim_deadline"] == deadline and item["status"] == state


def test_untrusted_or_absent_source(tmp_path, source):
    path = tmp_path / "benefits.json"
    for url in ["", "https://help.aliyun.com.example.org/doc"]:
        with pytest.raises(ValueError):
            run(path, source | {"url": url})
    assert run(path, source, HTML.replace("bailian.console.aliyun.com", "example.org")) == 1
    assert not path.exists()


def test_corrupt_snapshot(tmp_path, source):
    path = tmp_path / "benefits.json"
    run(path, source)
    item, = collect.read_json(path)
    path.write_text(json.dumps([item, item]), "utf-8")
    before = path.read_bytes()
    with pytest.raises(ValueError, match="重复"):
        run(path, source)
    assert path.read_bytes() == before


def test_new_condition_outside_paragraph(tmp_path, source):
    path = tmp_path / "benefits.json"
    html = HTML.replace("<h2>获取免费额度", "<div>先支付服务费再领取</div><h2>获取免费额度")
    assert run(path, source, html) == 1
    assert not path.exists()


def test_known_deadline_survives_outage(tmp_path, source):
    path = tmp_path / "benefits.json"
    html = HTML.replace("<h2>获取免费额度", "<p>领取截止：2026-12-07</p><h2>获取免费额度")
    run(path, source, html)
    before, = collect.read_json(path)
    assert run(path, source, "<h1>维护中</h1>", 1) == 1
    after, = collect.read_json(path)
    assert after == before | {"status": "ended", "updated_at": (NOW + timedelta(days=1)).isoformat()}


def test_atomic_write_failure(tmp_path, source, monkeypatch):
    path = tmp_path / "benefits.json"
    run(path, source)
    before = path.read_bytes()
    def fail_replace(*_):
        raise OSError("disk failure")
    monkeypatch.setattr(collect.os, "replace", fail_replace)
    with pytest.raises(OSError):
        run(path, source, days=1)
    assert path.read_bytes() == before
