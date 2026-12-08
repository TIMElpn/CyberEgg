"""从登记的官方目录提取候选链接。发布资格由已审核的规则决定。"""

import hashlib
import re
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit
from xml.etree import ElementTree

from bs4 import BeautifulSoup


KEYWORDS = re.compile(r"免费|限免|零元|免单|送[出]?[0-9]|试用|体验|赠送|积分|福利|好礼|挑战赛|活动规则|签到|Credits|free|trial", re.I)
PURCHASE_ONLY = re.compile(r"首购|续费|首充|首单付费|仅限付费")
MARKDOWN_LINK = re.compile(r"^\s*[-*]\s+\[([^\]]+)]\(([^)\s]+)\)", re.M)


def canonical_url(url):
    parsed = urlsplit(url)
    params = ((key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True)
              if key.lower() not in ("utm", "spm") and not key.lower().startswith("utm_"))
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path or "/", urlencode(list(params)), ""))


def links_from(source, body):
    kind = source["source_type"]
    if kind == "markdown":
        links = MARKDOWN_LINK.findall(body)
    elif kind == "rss":
        root = ElementTree.fromstring(body)
        links = [
            (node.findtext("title", ""), node.findtext("link", ""))
            for node in root.iter("item")
        ]
    else:
        soup = BeautifulSoup(body, "html.parser")
        links = []
        for entry in soup.select(source["link_selector"]):
            title = entry.get("title") or entry.get_text(" ", strip=True)
            if title in ("参阅文档", "查看详情", "了解更多"):
                heading = entry.find_previous(["h2", "h3", "h4"])
                if heading:
                    title = heading.get_text(" ", strip=True).rstrip(" \u200b")
            links.append((title, entry["href"]))
    if not links:
        raise ValueError("官方目录中没有可解析的条目")
    result = {}
    for title, link in links:
        if not link or not KEYWORDS.search(title):
            continue
        parsed = urlsplit(urljoin(source["url"], link))
        if (parsed.scheme != "https" or parsed.netloc not in source["allowed_hosts"]
                or not parsed.path.startswith(source["path_prefix"])):
            continue
        result[canonical_url(parsed.geturl())] = title
    return result


def candidate_for(source, url, title, stamp):
    exclusion = source.get("excluded_urls", {}).get(url)
    if not exclusion and PURCHASE_ONLY.search(title):
        exclusion = "标题显示该活动与先付费有关，排除。"
    return {
        "id": source["platform_id"] + "-" + hashlib.sha256(url.encode()).hexdigest()[:16],
        "source_id": source["id"], "platform_id": source["platform_id"],
        "source_url": url, "title": title, "status": "excluded" if exclusion else "pending_verification",
        "first_seen_at": stamp,
        "reason": exclusion or "官方目录匹配福利关键词，领取资格和当前活动规则待核验。",
    }
