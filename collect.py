"""采集一个或多个已登记的官方权益，保留最近一次可信的本地快照。"""

import argparse
import hashlib
import json
import os
import re
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser
from xml.etree.ElementTree import ParseError

import requests
from bs4 import BeautifulSoup, Comment, NavigableString
from filelock import FileLock, Timeout
from jsonschema import Draft202012Validator, FormatChecker, ValidationError
from collection_report import BEIJING, daily_brief, publication_changed, source_summary
from source_discovery import candidate_for, canonical_url, links_from


DATA = Path(__file__).resolve().parent / "data"
SOURCES = DATA / "sources.json"
AGENT = "CyberEgg/0.1"
STALE_AFTER = timedelta(days=3)
QUOTA = re.compile(r"每个模型均有独立的免费额度[（(]通常为(\d+(?:\.\d+)?)万Token[）)]")
DEADLINE = re.compile(r"领取截止[：:](\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d))?)[。]?")


def read_json(path):
    return json.loads(path.read_text("utf-8"))


def official_url(url, source):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in source["allowed_hosts"]:
        raise ValueError(f"链接缺少官方依据或不在允许域名内：{url}")
    return url


class SourceHTTP:
    """在每轮内复用连接及 robots 检查，增量模式使用 HTTP 条件请求。"""

    def __init__(self, session, cache=None):
        self.session = session
        self.session.headers["User-Agent"] = AGENT
        self.cache = cache
        self.robots = {}
        self.not_modified = 0

    def get(self, address, *, allow_redirect=False, **kwargs):
        response = self.session.get(address, timeout=(10, 25), allow_redirects=False, **kwargs)
        if response.is_redirect and not allow_redirect:
            raise ValueError(f"入口已重定向，需要重新核验：{address}")
        response.raise_for_status()
        return response

    def read_robots(self, origin):
        address = f"{origin.scheme}://{origin.netloc}/robots.txt"
        for _ in range(4):
            response = self.get(address, allow_redirect=True)
            if not response.is_redirect:
                if "text/html" in response.headers.get("Content-Type", "").lower():
                    raise ValueError("robots.txt 返回 HTML，采集条件待核验")
                return response
            address = urljoin(address, response.headers["Location"])
            target = urlsplit(address)
            if (target.scheme, target.netloc) != (origin.scheme, origin.netloc):
                raise ValueError("robots.txt 跳转到未核验的不同域名")
        raise ValueError("robots.txt 重定向次数过多")

    def __call__(self, source):
        url = official_url(source["url"], source)
        origin = urlsplit(url)
        if origin.netloc not in self.robots:
            rules = RobotFileParser()
            try:
                robots = self.read_robots(origin)
            except requests.HTTPError as error:
                if error.response.status_code not in (404, 410):
                    raise
                rules.allow_all = True
            else:
                rules.parse(robots.content.decode("utf-8-sig").splitlines())
            self.robots[origin.netloc] = rules
        if not self.robots[origin.netloc].can_fetch(AGENT, url):
            raise ValueError("robots.txt 限制访问此入口")

        path = self.cache / (hashlib.sha256(url.encode()).hexdigest() + ".json") if self.cache else None
        previous = read_cached(path)
        headers = {header: previous[key] for header, key in
                   (("If-None-Match", "etag"), ("If-Modified-Since", "last_modified"))
                   if previous.get(key)}
        response = self.get(url, headers=headers)
        if response.status_code == 304:
            if not previous.get("body"):
                raise ValueError("官方入口返回 304，但本地没有校验用正文")
            self.not_modified += 1
            return previous["body"]
        body = response.content.decode("utf-8-sig")
        cached = {"body": body, "etag": response.headers.get("ETag"),
                  "last_modified": response.headers.get("Last-Modified")}
        if path and cached != previous:
            save(path, cached)
        return body


def fetch_page(source):
    with requests.Session() as session:
        return SourceHTTP(session)(source)


class PolicyChanged(ValueError):
    """规则文本完整，但需要重新核验权益资格。"""


def parse_bailian(html, source, previous):
    soup = BeautifulSoup(html, "html.parser")
    body = soup.select_one("#pc-markdown-container")
    title = soup.find("h1")
    if not body or not title or title.get_text(strip=True) != "新人免费额度":
        raise ValueError("未找到百炼新人免费额度正文")
    summary = body.select_one(".shortdesc")
    if summary and summary.get_text(strip=True) == "百炼新人免费额度活动已结束。":
        if previous is None:
            raise ValueError("结束公告没有可归档的历史记录")
        return previous | {"status": "ended"}

    blocks = []
    claim_url = None
    claim_deadline = None
    block_tags = ("h2", "h3", "h4", "li", "p")
    for tag in body.descendants:
        if isinstance(tag, NavigableString):
            if tag.strip() and not isinstance(tag, Comment) and not tag.find_parent(block_tags):
                blocks.append(re.sub(r"\s+", "", tag))
            continue
        if tag.name not in block_tags:
            continue
        line = re.sub(r"\s+", "", tag.get_text())
        if tag.name == "h2" and line == "查看剩余额度":
            break
        if match := DEADLINE.fullmatch(line):
            if claim_deadline is not None:
                raise ValueError("存在多个领取截止说明")
            claim_deadline = match[1]
            continue
        blocks.append(line)
        if "获取免费额度" in blocks and claim_url is None:
            for link in tag.select("a[href]"):
                if link.get_text(strip=True) == "百炼控制台":
                    claim_url = official_url(link["href"], source)
                    break
    else:
        raise ValueError("官方规则章节不完整")

    policy = "\n".join(blocks)
    quota = QUOTA.search(policy)
    validity = re.search(r"免费额度的有效期为(\d+)天", policy)
    if not claim_url or not quota or not validity or "获取免费额度" not in blocks:
        raise ValueError("缺少领取入口、额度或期限依据")
    # Only the amount in the reviewed quota sentence can vary automatically.
    normalized = QUOTA.sub(lambda m: m[0].replace("通常为" + m[1], "通常为#"), policy)
    digest = hashlib.sha256(normalized.encode()).hexdigest()
    if "无需手动领取或购买任何产品" not in policy or digest != source["policy_sha256"]:
        raise PolicyChanged(f"免预付或其他条款待人工核验，规则摘要 {digest}")

    return {
        "title": "阿里云百炼新人模型免费额度",
        "category": "大模型与 API",
        "benefit_type": "免费推理额度",
        "quotas": [{"amount": float(quota[1]), "unit": "万 Token",
                    "terms": "每个参与模型通常可获此额度，模型间独立计算，实际以控制台为准。"}],
        "services": ["华北2（北京）地域参与活动的模型实时推理服务"],
        "claim_conditions": ["首次开通百炼且已完成实名认证；同一实名主体仅享一次。"],
        "claim_steps": ["使用阿里云主账号或具备百炼完整权限的 RAM 账号登录百炼控制台。",
                        "开通后在北京地域查看各模型的免费额度和到期时间。",
                        "如需避免超额计费，在调用前为支持的模型开启并确认“免费额度用完即停”。"],
        "source_url": source["url"], "claim_url": claim_url, "published_at": None,
        "usage_validity": f"新开通用户通常为 {validity[1]} 天，从开通服务、模型发布或申请通过中较晚的时间起算。",
        "claim_deadline": claim_deadline, "status": "active",
    }


def deadline_status(deadline, now):
    if deadline is None:
        return "active"
    if "T" in deadline:
        end = datetime.fromisoformat(deadline)
    else:
        end = datetime.combine(date.fromisoformat(deadline) + timedelta(days=1), time.min, BEIJING)
    if now >= end:
        return "ended"
    return "expiring" if end - now <= timedelta(days=7) else "active"


def evidence_text(text):
    return re.sub(r"[\s\u200b\ufeff]+", "", text)


def reviewed_policy(document, rule):
    if isinstance(document, str):
        policy = evidence_text(document)
        if not policy:
            raise ValueError("官方规则正文为空")
    else:
        parts = []
        for selector in rule["selectors"]:
            nodes = document.select(selector)
            if len(nodes) != 1:
                raise PolicyChanged(f"官方规则定位结果已变化：{selector}")
            parts.append(evidence_text(nodes[0].get_text()))
        policy = "\n".join(parts)
    amount = None
    if pattern := rule.get("capture_amount"):
        matches = list(re.finditer(pattern, policy))
        if len(matches) != 1:
            raise PolicyChanged("额度字段待人工核验")
        match = matches[0]
        amount = float(match[1])
        start, end = match.span(1)
        policy = policy[:start] + "#amount" + policy[end:]
    return hashlib.sha256(policy.encode()).hexdigest(), amount


def parse_reviewed(document, source, rule):
    digest, amount = reviewed_policy(document, rule)
    if digest != rule["policy_sha256"]:
        raise PolicyChanged(f"规则条款待人工核验，摘要 {digest}")
    item = rule["benefit"] | {"source_url": rule.get("url", source["url"]), "status": "active"}
    if amount is not None:
        quota, = item["quotas"]
        item["quotas"] = [quota | {"amount": amount}]
    return item


def source_rules(source):
    if source["adapter"] == "bailian_new_quota":
        return [source]
    return source.get("rules", ())


def benefit_id(source, rule):
    return source["platform_id"] + "-" + rule["benefit_key"]


def make_registry(sources):
    registry = {}
    source_ids = set()
    for source in sources:
        if source["id"] in source_ids:
            raise ValueError(f"信源 ID 重复：{source['id']}")
        source_ids.add(source["id"])
        official_url(source["url"], source)
        if source["adapter"] not in ("bailian_new_quota", "reviewed_html", "monitor", "discovery", "watch"):
            raise ValueError(f"未知解析方式：{source['adapter']}")
        for rule in source_rules(source):
            if source["adapter"] == "discovery":
                url = official_url(rule["url"], source)
                if not urlsplit(url).path.startswith(source["path_prefix"]):
                    raise ValueError(f"活动规则不在该目录的路径范围内：{url}")
            key = benefit_id(source, rule)
            if key in registry:
                raise ValueError(f"权益 ID 重复：{key}")
            registry[key] = source
    return registry


def validate_records(records, registry, validator):
    if not isinstance(records, list):
        raise ValueError("数据集必须为数组")
    indexed = {}
    for record in records:
        validator.validate(record)
        key = record["id"]
        if key in indexed:
            raise ValueError(f"记录 ID 重复：{key}")
        source = registry[key]
        if record["platform_id"] != source["platform_id"]:
            raise ValueError(f"记录平台不一致：{key}")
        for field in ("source_url", "claim_url", "promotion_url"):
            if field in record:
                official_url(record[field], source)
        indexed[key] = record
    return indexed


def save(path, records, *, markdown=False):
    with NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
    try:
        text = records if markdown else json.dumps(records, ensure_ascii=False, indent=2) + "\n"
        temp.write_text(text, encoding="utf-8")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def register_watch(path, platform, address):
    sources = read_json(path)
    related = [source for source in sources if source["platform_id"] == platform]
    if not related:
        raise ValueError(f"未登记的平台：{platform}")
    host = urlsplit(address).netloc
    allowed = sorted({domain for source in related for domain in source["allowed_hosts"]})
    url = canonical_url(official_url(address, {"allowed_hosts": allowed}))
    registered = [source["url"] for source in sources] + [
        rule["url"] for source in sources for rule in source_rules(source) if "url" in rule
    ]
    if url in {canonical_url(entry) for entry in registered}:
        return False
    key = hashlib.sha256(url.encode()).hexdigest()[:16]
    watch = {
        "id": f"{platform}-watch-{key}", "platform_id": platform,
        "platform_name": related[0]["platform_name"], "kind": "watch", "adapter": "watch",
        "source_type": "markdown" if urlsplit(url).path.endswith(".md") else "html",
        "enabled": True, "url": url, "allowed_hosts": [host],
    }
    make_registry([*sources, watch])
    save(path, [*sources, watch])
    return True


def watched_candidate(source, body, stamp, exclusions):
    url = source["url"]
    if source["source_type"] == "markdown":
        heading = re.search(r"^#\s+(.+)$", body, re.M)
        title, content = (heading[1].strip() if heading else ""), body
    else:
        document = BeautifulSoup(body, "html.parser")
        main = document.select_one(".vp-doc, main, article") or document
        heading = main.find("h1") or document.title
        title = heading.get_text(" ", strip=True) if heading else ""
        content = main.get_text()
    if not title or not evidence_text(content):
        raise ValueError("未找到人工登记活动的标题或正文")
    record = candidate_for(source | {"excluded_urls": exclusions}, url, title, stamp)
    if record["status"] == "pending_verification":
        record["reason"] = "人工登记的官方活动，领取资格和当前活动规则待核验。"
    record["content_sha256"] = hashlib.sha256(evidence_text(content).encode()).hexdigest()
    return record


def collect(sources, path, fetch=fetch_page, now=None, *, platforms=None,
            candidates_path=None, report=None, parse_cache=None):
    registry = make_registry(sources)
    if platforms and platforms - {s["platform_id"] for s in sources}:
        raise ValueError("包含未登记的平台")
    validator = Draft202012Validator(read_json(DATA / "benefit.schema.json"), format_checker=FormatChecker())
    failed = False
    with FileLock(str(path) + ".lock", timeout=0):
        original = read_json(path) if path.exists() else []
        indexed = validate_records(original, registry, validator)
        saved_candidates = read_json(candidates_path) if candidates_path and candidates_path.exists() else []
        candidates = {candidate["source_url"]: candidate for candidate in saved_candidates}
        known_urls = {
            canonical_url(source["url"]) for source in sources
            if source["adapter"] not in ("discovery", "watch")
        }
        watched_urls = {source["url"] for source in sources if source["adapter"] == "watch" and source.get("enabled", True)}
        exclusions = {
            canonical_url(url): reason for source in sources
            for url, reason in source.get("excluded_urls", {}).items()
        }

        def log(source, result, *, key=None, detail=None):
            if report is not None:
                entry = {"source_id": source["id"], "platform_id": source["platform_id"], "result": result}
                if key:
                    entry["id"] = key
                if detail:
                    entry["detail"] = detail
                report.append(entry)
            parts = [source["id"], result, key, detail]
            print(" ".join(part for part in parts if part),
                  file=sys.stderr if result == "失败" else sys.stdout)

        for source in sources:
            if not source.get("enabled", True) or (platforms and source["platform_id"] not in platforms):
                continue
            rules = source_rules(source)
            mode = source["adapter"]
            links = {}
            try:
                if mode == "watch" and any(canonical_url(item["source_url"]) == source["url"] for item in indexed.values()):
                    continue
                html = fetch(source)
                document = BeautifulSoup(html, "html.parser") if mode in ("reviewed_html", "monitor") else None
                if mode == "monitor":
                    if evidence_text(source["expect"]) not in evidence_text(document.get_text()):
                        raise ValueError("未找到官方页面正文标识")
                    log(source, "监控页可读")
                elif mode == "discovery":
                    links = links_from(source, html)
                    log(source, "发现目录", detail=f"{len(links)} 条关键词匹配")
                elif mode == "watch":
                    stamp = now or datetime.now(BEIJING).replace(microsecond=0)
                    url = source["url"]
                    candidate = watched_candidate(source, html, stamp.isoformat(), exclusions)
                    prior = candidates.get(url)
                    if prior:
                        candidate["first_seen_at"] = prior["first_seen_at"]
                    if candidate != prior:
                        candidates[url] = candidate
                    log(source, "候选复核" if candidate == prior else
                        "候选页面变更" if prior else "候选待核验", key=candidate["id"], detail=url)
            except (ValueError, requests.RequestException, ParseError) as error:
                checked_at = now or datetime.now(BEIJING).replace(microsecond=0)
                log(source, "失败", detail=f"{type(error).__name__} {error}")
                failed = True
                if mode != "discovery":
                    for rule in rules:
                        key = benefit_id(source, rule)
                        if key in indexed:
                            updated = update_unverified(indexed[key], checked_at)
                            if updated != indexed[key]:
                                log(source, "结束" if updated["status"] == "ended" else "待核验", key=key)
                                indexed[key] = updated
                    continue
            checked_at = now or datetime.now(BEIJING).replace(microsecond=0)
            if mode == "discovery":
                approved_urls = {canonical_url(rule["url"]) for rule in rules}
                published_urls = {canonical_url(rule["url"]) for rule in rules if benefit_id(source, rule) in indexed}
                for url, title in links.items():
                    if url in known_urls or url in published_urls or url in watched_urls:
                        continue
                    if "已结束" in title:
                        if url in candidates and candidates[url]["status"] != "ended":
                            candidates[url].update(title=title, status="ended", reason="官方目录已标明活动结束。")
                            log(source, "候选结束", key=candidates[url]["id"], detail=url)
                        continue
                    candidate = candidate_for(source, url, title, checked_at.isoformat())
                    if url in approved_urls:
                        candidate.update(status="pending_verification", reason="目录发现的已登记活动，待本轮正式核验。")
                    if url in candidates:
                        candidate["first_seen_at"] = candidates[url]["first_seen_at"]
                    if candidates.get(url) != candidate:
                        candidates[url] = candidate
                        if url not in approved_urls:
                            log(source, "候选排除" if candidate["status"] == "excluded" else "候选待核验",
                                key=candidate["id"], detail=url)
            for rule in rules:
                key = benefit_id(source, rule)
                previous = indexed.get(key)
                try:
                    if mode == "bailian_new_quota":
                        item = parse_bailian(html, source, previous)
                    else:
                        if mode == "discovery":
                            # 历史活动独立复查，不以索引是否保留条目来判定结束。
                            if not previous and canonical_url(rule["url"]) not in links:
                                continue
                            raw = fetch(source | {"url": rule["url"]})
                            checked_at = now or datetime.now(BEIJING).replace(microsecond=0)
                        else:
                            raw = html
                        item = read_reviewed(raw, document, source, rule, parse_cache)
                    if item.get("claim_starts_at") is not None:
                        starts_at = datetime.fromisoformat(item.pop("claim_starts_at"))
                        if checked_at < starts_at:
                            log(source, "活动未开始", key=key)
                            continue
                    item, action = merge_record(item, source, key, previous, checked_at)
                    validate_records([item], registry, validator)
                    indexed[key] = item
                    candidates.pop(canonical_url(item["source_url"]), None)
                    log(source, action, key=key)
                except (ValueError, ValidationError, requests.RequestException) as error:
                    if previous:
                        updated = update_unverified(previous, checked_at, isinstance(error, PolicyChanged))
                        if updated != previous:
                            log(source, "结束" if updated["status"] == "ended" else "待核验", key=key)
                            indexed[key] = updated
                    log(source, "失败", key=key, detail=f"{type(error).__name__} {error}")
                    failed = True
        records = list(indexed.values())
        validate_records(records, registry, validator)
        if records != original:
            save(path, records)
        if candidates_path and list(candidates.values()) != saved_candidates:
            save(candidates_path, list(candidates.values()))
    return int(failed)


def read_reviewed(raw, document, source, rule, cache):
    if cache is None:
        return parse_reviewed(document if document is not None else raw, source, rule)
    digest = hashlib.sha256()
    digest.update(json.dumps([source["url"], rule], sort_keys=True).encode())
    digest.update(raw.encode())
    slot = hashlib.sha256(benefit_id(source, rule).encode()).hexdigest()
    path = cache / (slot + ".json")
    cached = read_cached(path)
    if cached.get("digest") == digest.hexdigest() and isinstance(cached.get("item"), dict):
        return cached["item"]
    item = parse_reviewed(document if document is not None else raw, source, rule)
    save(path, {"digest": digest.hexdigest(), "item": item})
    return item


def read_cached(path):
    if path and path.exists():
        try:
            value = read_json(path)
            if isinstance(value, dict):
                return value
        except (ValueError, OSError):
            pass
    return {}


def merge_record(item, source, key, previous, checked_at):
    stamp = checked_at.isoformat()
    if item["status"] == "active":
        item["status"] = deadline_status(item["claim_deadline"], checked_at)
    item.update(id=key, platform_id=source["platform_id"], platform_name=source["platform_name"],
                first_seen_at=previous["first_seen_at"] if previous else stamp,
                updated_at=previous["updated_at"] if previous else stamp, last_verified_at=stamp)
    changed = previous is None or item != previous | {"last_verified_at": stamp}
    if changed:
        item["updated_at"] = stamp
    if item["status"] == "ended" and (previous is None or previous["status"] != "ended"):
        return item, "结束"
    return item, "新增" if previous is None else ("更新" if changed else "复核")


def update_unverified(previous, checked_at, policy_changed=False):
    state = previous["status"]
    if state != "ended":
        deadline = deadline_status(previous["claim_deadline"], checked_at)
        age = checked_at - datetime.fromisoformat(previous["last_verified_at"])
        if deadline == "ended":
            state = "ended"
        elif policy_changed or age >= STALE_AFTER:
            state = "pending_verification"
        elif state != "pending_verification" and previous["claim_deadline"]:
            state = deadline
    return previous if state == previous["status"] else previous | {
        "status": state, "updated_at": checked_at.isoformat()
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="更新 CyberEgg 官方福利")
    parser.add_argument("--mode", choices=("full", "incremental"), default="incremental")
    parser.add_argument("--platform", action="append", metavar="PLATFORM_ID",
                        help="只采集所选平台，可重复指定")
    parser.add_argument("--watch", nargs=2, metavar=("PLATFORM_ID", "OFFICIAL_URL"),
                        help="登记一个官方活动链接，后续采集跟踪其正文变化")
    parser.add_argument("--report", type=Path, default=DATA.parent / "reports/collection.json")
    parser.add_argument("--brief", type=Path, default=DATA.parent / "reports/daily.md")
    options = parser.parse_args(argv)
    if options.watch:
        with FileLock(str(DATA / "benefits.json") + ".lock", timeout=0):
            added = register_watch(SOURCES, *options.watch)
        print("已登记，后续采集将加入待核验监控。" if added else "链接已登记。")
        return 0
    cache = DATA.parent / ".collection-cache"
    http_cache = cache / "http" if options.mode == "incremental" else None
    parse_cache = cache / "parsed" if http_cache is not None else None
    for directory in (http_cache, parse_cache, options.report.parent, options.brief.parent):
        if directory is not None:
            directory.mkdir(parents=True, exist_ok=True)
    events = []
    benefits_path = DATA / "benefits.json"
    candidates_path = DATA / "candidates.json"
    original = read_json(benefits_path) if benefits_path.exists() else []
    prior_candidates = read_json(candidates_path) if candidates_path.exists() else []
    with requests.Session() as session:
        client = SourceHTTP(session, http_cache)
        status = collect(read_json(SOURCES), benefits_path, client,
                         platforms=set(options.platform or []), candidates_path=candidates_path,
                         report=events, parse_cache=parse_cache)
    summary = dict.fromkeys(("新增", "更新", "结束", "待核验", "失败"), 0)
    for event in events:
        result = event["result"]
        summary[result] = summary.get(result, 0) + 1
    checked_at = datetime.now(BEIJING).replace(microsecond=0)
    records = read_json(benefits_path) if benefits_path.exists() else []
    candidates = read_json(candidates_path) if candidates_path.exists() else []
    save(options.report, {
        "checked_at": checked_at.isoformat(),
        "mode": options.mode, "platforms": options.platform or [],
        "http_not_modified": client.not_modified, "summary": summary, "sources": source_summary(events),
        "total_benefits": len(records), "events": events,
        "publish_changed": publication_changed(original, records) or prior_candidates != candidates,
    })
    brief = daily_brief(records, checked_at.date())
    if not options.brief.exists() or options.brief.read_text("utf-8") != brief:
        save(options.brief, brief, markdown=True)
    print(json.dumps(summary, ensure_ascii=False), f"报告：{options.report}")
    return status


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, ValidationError, Timeout) as error:
        print(f"采集未完成：{error}", file=sys.stderr)
        sys.exit(2)
