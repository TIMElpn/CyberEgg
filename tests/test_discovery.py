import hashlib

import collect
import pytest
import requests
from source_discovery import candidate_for, links_from
from test_sources import NOW, source


def campaign_source():
    original = source("one")
    rule = original["rules"][0]
    rule["url"] = "https://docs.example.org/events/free.md"
    rule["selectors"] = []
    return original | {"kind": "discovery", "adapter": "discovery",
                       "source_type": "markdown", "path_prefix": "/events/",
                       "url": "https://docs.example.org/llms.txt"}


def test_discovery_promotes_only_reviewed_rule_and_deduplicates(tmp_path):
    output = tmp_path / "benefits.json"
    candidate_file = tmp_path / "candidates.json"
    campaign = campaign_source()
    listing = (
        "- [免费试用](https://docs.example.org/events/free.md?utm=xx)\n"
        "- [免费试用](https://docs.example.org/events/free.md#rule)\n"
        "- [限免活动](https://docs.example.org/events/unclear.md)\n"
        "- [限免活动](https://example.net/events/other.md)\n"
    )

    def fetch(entry):
        if entry["url"] == campaign["url"]:
            return listing
        assert entry["url"] == campaign["rules"][0]["url"]
        return "免费试用 10 积分"

    assert collect.collect([campaign], output, fetch, NOW, candidates_path=candidate_file) == 0
    current, = collect.read_json(output)
    assert current["source_url"] == campaign["rules"][0]["url"]
    pending, = collect.read_json(candidate_file)
    assert pending["source_url"].endswith("unclear.md")
    assert pending["status"] == "pending_verification"

    listing = "- [限免活动](https://docs.example.org/events/unclear.md)\n"
    later = NOW.replace(hour=12)
    assert collect.collect([campaign], output, fetch, later, candidates_path=candidate_file) == 0
    assert collect.read_json(output) == [current | {"last_verified_at": later.isoformat()}]
    assert collect.read_json(candidate_file) == [pending]


def test_rss_and_html_use_official_path():
    rss = campaign_source() | {"source_type": "rss"}
    xml = "<rss><channel><item><title>免费试用</title><link>https://docs.example.org/events/one</link></item></channel></rss>"
    assert len(links_from(rss, xml)) == 1
    html = rss | {"source_type": "html", "link_selector": "article a[href]"}
    markup = '<article><a href="/events/a">免费活动</a><a href="/foo">免费活动</a></article>'
    assert list(links_from(html, markup)) == ["https://docs.example.org/events/a"]


def test_reviewed_exclusion_requires_exact_official_url():
    excluded = "https://docs.example.org/events/credits.md"
    source = campaign_source() | {"excluded_urls": {excluded: "须邀请首次付费用户。"}}
    candidate = candidate_for(source, excluded, "活动规则", NOW.isoformat())
    assert candidate["status"] == "excluded"
    assert candidate["reason"] == "须邀请首次付费用户。"
    assert candidate_for(source, excluded + "-v2", "活动规则", NOW.isoformat())["status"] == "pending_verification"


def test_discovery_preserves_activity_query_keys():
    html = campaign_source() | {"source_type": "html", "link_selector": "article a[href]"}
    markup = '<article><h3>开放体验资格</h3><a href="/events/offer?id=42&utm_source=test#top">参阅文档</a></article>'
    assert links_from(html, markup) == {"https://docs.example.org/events/offer?id=42": "开放体验资格"}
    markdown = "- [开放体验资格](/events/offer?id=42)"
    assert list(links_from(campaign_source(), markdown)) == ["https://docs.example.org/events/offer?id=42"]


def test_manual_watch_deduplicates_and_retains_candidate_on_failure(tmp_path):
    registry = tmp_path / "sources.json"
    output = tmp_path / "benefits.json"
    candidate_file = tmp_path / "candidates.json"
    base = source("one")
    collect.save(registry, [base])
    url = "https://docs.example.org/events/from-maintainer?id=42"
    assert collect.register_watch(registry, "one", url + "&utm_source=x#details")
    assert not collect.register_watch(registry, "one", url)
    with pytest.raises(ValueError, match="允许域名"):
        collect.register_watch(registry, "one", "https://example.net/events/offsite")
    _, watched = collect.read_json(registry)
    assert watched["url"] == url
    page = "<main><h1>开发者活动</h1><p>10 积分</p></main>"

    def fetch(entry):
        if entry["url"] == base["url"]:
            return "<main>免费试用 10 积分</main>"
        assert entry["url"] == url
        if page is None:
            raise requests.Timeout("fixture")
        return page

    run = lambda: collect.collect([base, watched], output, fetch, NOW, candidates_path=candidate_file)
    assert run() == 0
    first, = collect.read_json(candidate_file)
    assert first["title"] == "开发者活动"
    assert first["status"] == "pending_verification"
    assert len(collect.read_json(output)) == 1
    assert run() == 0
    assert collect.read_json(candidate_file) == [first]
    page = page.replace("10", "20")
    assert run() == 0
    updated, = collect.read_json(candidate_file)
    assert updated["content_sha256"] != first["content_sha256"]
    assert updated["first_seen_at"] == first["first_seen_at"]
    page = None
    assert run() == 1
    assert collect.read_json(candidate_file) == [updated]
