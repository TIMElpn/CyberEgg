from datetime import timedelta

import pytest
import requests

import collect
from collection_report import daily_brief, publication_changed
from test_sources import NOW, source


def test_stale_record_becomes_pending_and_can_recover(tmp_path):
    path = tmp_path / "benefits.json"
    good = lambda _: "<main>免费试用 20 积分</main>"
    entry = source("one")
    assert collect.collect([entry], path, good, NOW) == 0
    first, = collect.read_json(path)

    def fail(_):
        raise requests.Timeout("test")

    assert collect.collect([entry], path, fail, NOW + timedelta(days=2)) == 1
    assert collect.read_json(path) == [first]
    stale_at = NOW + timedelta(days=3)
    assert collect.collect([entry], path, fail, stale_at) == 1
    pending, = collect.read_json(path)
    assert pending == first | {"status": "pending_verification", "updated_at": stale_at.isoformat()}
    assert collect.collect([entry], path, good, stale_at + timedelta(hours=1)) == 0
    recovered, = collect.read_json(path)
    assert recovered["status"] == "active"
    assert recovered["first_seen_at"] == first["first_seen_at"]


def test_daily_report_does_not_duplicate_and_preserves_units(tmp_path):
    path = tmp_path / "benefits.json"
    assert collect.collect([source("one"), source("two")], path, lambda _: "<main>免费试用 20 积分</main>", NOW) == 0
    first, second = collect.read_json(path)
    first = first | {"updated_at": NOW.replace(hour=9).isoformat()}
    second = second | {"first_seen_at": (NOW - timedelta(days=1)).isoformat(), "status": "pending_verification"}
    output = daily_brief([first, second], NOW.date())
    assert output.count("测试试用") == 1
    assert "20 积分" in output and "使用期限为 14 天" in output
    assert "https://docs.example.org/one" in output
    assert "https://docs.example.org/two" not in output


def test_same_day_reverification_updates_locally_without_publish_churn():
    item = {"id": "one", "last_verified_at": NOW.isoformat(), "status": "active"}
    verified = item | {"last_verified_at": NOW.replace(hour=20).isoformat()}
    assert not publication_changed([item], [verified])
    assert publication_changed([item], [verified | {"status": "pending_verification"}])
    assert publication_changed([item], [verified | {"last_verified_at": (NOW + timedelta(days=1)).isoformat()}])


def test_http_cache_robots_and_304(tmp_path):
    class Session:
        headers = {}
        calls = []

        def get(self, url, **kwargs):
            response = requests.Response()
            response.url = url
            self.calls.append((url, kwargs))
            response.status_code = 200
            if url.endswith("/robots.txt"):
                response.status_code = 302
                response.headers["Location"] = "/docs/robots"
            elif url.endswith("/docs/robots"):
                response._content = b"User-agent: *\nDisallow: /hidden"
            elif kwargs["headers"] == {"If-None-Match": '"one"'}:
                response.status_code = 304
            else:
                response._content = b"rule document"
                response.headers["ETag"] = '"one"'
            return response

    session = Session()
    client = collect.SourceHTTP(session, tmp_path)
    entry = source("one")
    assert client(entry) == "rule document"
    assert client(entry) == "rule document"
    assert client.not_modified == 1
    assert len(session.calls) == 4
    with pytest.raises(ValueError, match="robots.txt"):
        client(entry | {"url": "https://docs.example.org/hidden"})
    assert len(session.calls) == 4
