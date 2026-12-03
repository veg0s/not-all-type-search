"""Jackett torznab 客户端（仅依赖 httpx 与标准库）。

设计要点：
- 只走 torznab 接口，不需要 Jackett 的 Admin 密码（JSON 接口 /api/v2.0/indexers 需要 UI 会话）
- 聚合接口 all/results 会被慢站点拖死（实测 40s+），因此按站点并发，单站独立超时
- 每条 item 的 torznab:attr 里带 category / seeders / infohash / magneturl，全部保留
"""

from __future__ import annotations

import hashlib
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any

import httpx

TORZNAB_ATTR = "{http://torznab.com/schemas/2015/feed}attr"

# torznab 标准大类
CATEGORY_LABELS: dict[str, str] = {
    "1000": "游戏主机",
    "2000": "电影",
    "3000": "音频",
    "4000": "电脑",
    "5000": "剧集",
    "6000": "成人",
    "7000": "图书",
    "8000": "其他",
}

# 插件负责的大类（电影/剧集交给 nexus 内建流程）
SUPPORTED_CATS = ("1000", "3000", "4000", "6000", "7000", "8000")


def normalize_base(url: str) -> str:
    base = str(url or "").strip()
    if not base:
        return ""
    if not base.startswith(("http://", "https://")):
        base = "http://" + base
    return base.rstrip("/")


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(float(str(value).strip()))
    except (TypeError, ValueError):
        return default


def _float(value: Any, default: float = 1.0) -> float:
    try:
        return round(float(str(value).strip()), 2)
    except (TypeError, ValueError):
        return default


def _raise_on_error(root: ET.Element) -> None:
    """torznab 用 <error code=.. description=..> 表达失败（HTTP 仍是 200）。"""
    if root.tag != "error":
        return
    code = str(root.get("code") or "").strip()
    desc = str(root.get("description") or root.text or "torznab error").strip()
    raise JackettError(f"{desc}（code={code}）" if code else desc)


def _cat_of(raw_cats: list[str]) -> str:
    """把条目自带的分类归一到 8 大类。

    优先取标准分类（4 位），站点私有分类（>=100000）无法归类时返回空，由调用方兜底。
    """
    for raw in raw_cats:
        text = str(raw or "").strip()
        if len(text) == 4 and text.isdigit():
            base = (int(text) // 1000) * 1000
            if 1000 <= base <= 8000:
                return str(base)
    return ""


class JackettError(RuntimeError):
    pass


class JackettClient:
    def __init__(self, base_url: str, api_key: str, timeout: float = 12.0) -> None:
        self.base = normalize_base(base_url)
        self.api_key = str(api_key or "").strip()
        self.timeout = max(3.0, float(timeout or 12.0))
        if not self.base or not self.api_key:
            raise JackettError("Jackett 地址或 API Key 未配置")

    # ---------- 基础设施 ----------

    def _get(self, path: str, params: dict[str, Any]) -> str:
        """统一走 httpx 的 params，自动处理中文与特殊字符的百分号编码。"""
        url = f"{self.base}/api/v2.0/indexers/{path}"
        query = {"apikey": self.api_key, **params}
        with httpx.Client(timeout=self.timeout, follow_redirects=True) as client:
            resp = client.get(url, params=query)
        if resp.status_code >= 400:
            raise JackettError(f"HTTP {resp.status_code}")
        return resp.text

    # ---------- 站点列表 ----------

    def indexers(self) -> list[dict[str, Any]]:
        """已配置的索引器列表（torznab t=indexers）。"""
        root = ET.fromstring(self._get("all/results/torznab/api", {"t": "indexers", "configured": "true"}))
        _raise_on_error(root)
        result: list[dict[str, Any]] = []
        for node in root.findall("indexer"):
            indexer_id = str(node.get("id") or "").strip()
            if not indexer_id:
                continue
            result.append(
                {
                    "id": indexer_id,
                    "name": (node.findtext("title") or indexer_id).strip(),
                    "type": (node.findtext("type") or "").strip(),
                    "configured": str(node.get("configured") or "").lower() != "false",
                }
            )
        return result

    def caps_categories(self) -> list[dict[str, str]]:
        """聚合分类树里的大类（用于自检）。"""
        root = ET.fromstring(self._get("all/results/torznab/api", {"t": "caps"}))
        _raise_on_error(root)
        found: dict[str, str] = {}
        for node in root.iter("category"):
            cat_id = str(node.get("id") or "").strip()
            if len(cat_id) == 4 and cat_id.endswith("000"):
                found[cat_id] = (node.get("name") or "").strip()
        return [{"id": k, "name": v} for k, v in sorted(found.items())]

    # ---------- 搜索 ----------

    def search_site(self, indexer: dict[str, Any], keyword: str, cats: list[str], limit: int = 100) -> list[dict[str, Any]]:
        params: dict[str, Any] = {"t": "search", "limit": min(100, max(1, limit))}
        if cats:
            params["cat"] = ",".join(cats)
        if keyword:
            params["q"] = keyword
        return self._parse_items(self._get(f"{indexer['id']}/results/torznab/api", params), indexer)

    def search_many(
        self,
        indexers: list[dict[str, Any]],
        keyword: str,
        cats: list[str],
        limit: int = 100,
        workers: int = 8,
    ) -> tuple[list[dict[str, Any]], list[str]]:
        """按站点并发搜索；单站失败只记错误，不影响整体。"""
        items: list[dict[str, Any]] = []
        errors: list[str] = []
        if not indexers:
            return items, ["没有可用的索引器"]

        def _one(indexer: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]], str]:
            try:
                return indexer, self.search_site(indexer, keyword, cats, limit), ""
            except Exception as exc:  # noqa: BLE001 - 单站失败必须隔离
                return indexer, [], f"{indexer.get('name') or indexer.get('id')}: {exc}"

        pool = ThreadPoolExecutor(max_workers=max(1, min(32, int(workers or 8))))
        futures = [pool.submit(_one, indexer) for indexer in indexers]
        try:
            done, pending = wait(futures, timeout=self.timeout + 5)
            for future in done:
                indexer, site_items, error = future.result()
                if error:
                    errors.append(error)
                    continue
                items.extend(site_items)
            if pending:
                for future in pending:
                    future.cancel()
                errors.append(f"{len(pending)} 个站点超过 {self.timeout:g}s 未返回，已跳过")
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
        return items, errors

    # ---------- 解析 ----------

    def _parse_items(self, xml_text: str, indexer: dict[str, Any]) -> list[dict[str, Any]]:
        if not xml_text.strip():
            return []
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError:
            return []
        _raise_on_error(root)

        result: list[dict[str, Any]] = []
        for node in root.findall(".//item"):
            title = (node.findtext("title") or "").strip()
            if not title:
                continue
            attrs: dict[str, str] = {}
            cats: list[str] = []
            for attr in node.findall(TORZNAB_ATTR):
                name = str(attr.get("name") or "")
                value = str(attr.get("value") or "")
                if name == "category":
                    if value:
                        cats.append(value)
                    continue
                if name and name not in attrs:
                    attrs[name] = value

            magnet = attrs.get("magneturl") or ""
            enclosure = node.find("enclosure")
            if not magnet and enclosure is not None:
                url = str(enclosure.get("url") or "")
                if url.startswith("magnet:"):
                    magnet = url
            if not magnet:
                guid = (node.findtext("guid") or "").strip()
                if guid.startswith("magnet:"):
                    magnet = guid
            if not magnet:
                continue

            cat = _cat_of(cats) or (cats[0] if len(cats) == 1 and cats[0] in SUPPORTED_CATS else "")
            site_name = (node.findtext("jackettindexer") or "").strip() or indexer.get("name", "")
            site_id = ""
            node_indexer = node.find("jackettindexer")
            if node_indexer is not None:
                site_id = str(node_indexer.get("id") or "")

            infohash = str(attrs.get("infohash") or "").strip().lower()
            size = _int(node.findtext("size"))
            item_key = infohash or hashlib.sha1(f"{title}|{size}".encode("utf-8")).hexdigest()

            result.append(
                {
                    "key": item_key,
                    "title": title,
                    "site": site_name or indexer.get("name", ""),
                    "site_id": site_id or indexer.get("id", ""),
                    "cat": cat,
                    "cat_label": CATEGORY_LABELS.get(cat, "其他"),
                    "cats_raw": cats,
                    "size": size,
                    "seeders": _int(attrs.get("seeders")),
                    "peers": _int(attrs.get("peers")),
                    "magnet": magnet,
                    "page_url": (node.findtext("comments") or "").strip(),
                    "pub_date": (node.findtext("pubDate") or "").strip(),
                    "free": _float(attrs.get("downloadvolumefactor"), 1.0) == 0.0,
                    "download_volume_factor": _float(attrs.get("downloadvolumefactor"), 1.0),
                    "upload_volume_factor": _float(attrs.get("uploadvolumefactor"), 1.0),
                }
            )
        return result


def dedupe_and_sort(items: list[dict[str, Any]], limit: int = 1200) -> list[dict[str, Any]]:
    """按 infohash 去重，做种多的优先。"""
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for item in items:
        key = str(item.get("key") or "")
        if not key or key in seen:
            continue
        seen.add(key)
        unique.append(item)
    unique.sort(key=lambda row: (row.get("seeders") or 0, row.get("size") or 0), reverse=True)
    return unique[:limit]


def now_ms() -> int:
    return int(time.time() * 1000)
