"""全类型搜索插件后端。

职责边界：
- 只做「按 torznab 大类检索 + 把结果交给前端」
- 下载投递由前端调用宿主 /download/tasks/add_link 完成（带大类目录与下载设置）
- 不注册索引器 provider、不进核心搜索管线，因此不会影响电影/剧集/动漫的既有流程
"""

from __future__ import annotations

import os
import re
import tempfile
import time

from .cache import SearchCache

from .jackett import (
    CATEGORY_LABELS,
    SUPPORTED_CATS,
    JackettClient,
    dedupe_and_sort,
    normalize_base,
)

DEFAULTS: dict[str, object] = {
    "jackett_url": "http://192.168.1.10:9117",
    "api_key": "",
    "download_setting": "all-types",
    "cat_setting_map": "",
    "cats": list(SUPPORTED_CATS),
    "dir_console": "/downloads/all_types/console",
    "dir_audio": "/downloads/all_types/audio",
    "dir_pc": "/downloads/all_types/pc",
    "dir_xxx": "/downloads/all_types/xxx",
    "dir_books": "/downloads/all_types/books",
    "dir_other": "/downloads/all_types/other",
    "qb_prefix": "/downloads",
    "local_prefix": "/media",
    "cache_enabled": True,
    "cache_max_mb": 5,
    "cache_ttl_min": 60,
    "site_timeout": 8,
    "site_workers": 10,
    "per_site_limit": 100,
}

CAT_DIR_KEYS: dict[str, str] = {
    "1000": "dir_console",
    "3000": "dir_audio",
    "4000": "dir_pc",
    "6000": "dir_xxx",
    "7000": "dir_books",
    "8000": "dir_other",
}

INDEXER_CACHE_TTL = 300
RESULT_CACHE_TTL = 900
RESULT_CACHE_MAX = 5
_NOISE_RE = re.compile(r"[\s\-_.\[\]()（）【】·:：,，/\\|]+")


def _normalize_text(text: object) -> str:
    return _NOISE_RE.sub("", str(text or "").lower())


def _keyword_tokens(keyword: str) -> list[str]:
    tokens: list[str] = []
    for raw in re.split(r"[\s\-_/]+", keyword or ""):
        token = _normalize_text(raw)
        if len(token) >= 2 and token not in tokens:
            tokens.append(token)
    return tokens


def match_keyword(title: str, tokens: list[str]) -> bool:
    """标题命中判断。

    个别站点不支持 torznab 的 q 参数，会直接把最新列表返回；这里做一次兜底过滤，
    避免「搜周杰伦」列出 Peter Gabriel。命中任一 token 即算命中。
    """
    if not tokens:
        return True
    normalized = _normalize_text(title)
    return any(token in normalized for token in tokens)


def _as_int(value: object, default: int) -> int:
    try:
        return int(float(str(value).strip()))
    except (TypeError, ValueError):
        return default


def _as_cat_list(value: object) -> list[str]:
    if isinstance(value, (list, tuple, set)):
        raw = [str(item) for item in value]
    else:
        raw = str(value or "").replace(";", ",").split(",")
    cats: list[str] = []
    for item in raw:
        cat = str(item).strip()
        if cat in SUPPORTED_CATS and cat not in cats:
            cats.append(cat)
    return cats


class AllTypesPlugin:
    """插件入口。配置按请求实时读取，保存设置后无需重载插件。"""

    def __init__(self, ctx) -> None:
        self.ctx = ctx
        self._indexers: list[dict] = []
        self._indexers_at: float = 0.0
        self._results: dict[str, dict] = {}

    # ---------- 生命周期 ----------

    def on_enable(self) -> None:
        self.ctx.register_api("status", self.api_status, methods=("GET",))
        self.ctx.register_api("search", self.api_search, methods=("GET",))
        self.ctx.register_api("cache/clear", self.api_cache_clear)
        self.ctx.info("全类型搜索插件已启用")

    def on_disable(self) -> None:
        self.ctx.info("全类型搜索插件已停用")

    def on_hook(self, event: str, data: dict) -> None:
        # 配置变化时清掉索引器缓存，下次搜索重新拉取
        if event == "plugin.config_changed" and str(data.get("plugin_id") or "") == self.ctx.plugin_id:
            self._indexers = []
            self._indexers_at = 0.0

    # ---------- 配置 ----------

    def _cfg(self) -> dict:
        raw = self.ctx.get_config() or {}
        cfg = dict(DEFAULTS)
        if isinstance(raw, dict):
            cfg.update({k: v for k, v in raw.items() if v is not None})
        return cfg

    def _cat_dirs(self, cfg: dict) -> dict[str, str]:
        result: dict[str, str] = {}
        for cat, key in CAT_DIR_KEYS.items():
            path = str(cfg.get(key) or "").strip()
            if path:
                result[cat] = path
        return result

    def _enabled_cats(self, cfg: dict) -> list[str]:
        """启用条件：选中该大类 且 目录非空。"""
        selected = _as_cat_list(cfg.get("cats"))
        if not selected:
            selected = list(SUPPORTED_CATS)
        dirs = self._cat_dirs(cfg)
        return [cat for cat in SUPPORTED_CATS if cat in selected and cat in dirs]

    @staticmethod
    def _local_path(cfg: dict, path: str) -> str:
        """把 qB 侧路径换算成容器内路径用于存在性检查。"""
        remote = str(cfg.get("qb_prefix") or "").strip().rstrip("/")
        local = str(cfg.get("local_prefix") or "").strip().rstrip("/")
        target = str(path or "").strip()
        if remote and local and target.startswith(remote):
            return local + target[len(remote):]
        return target

    @staticmethod
    def _cat_setting_map(cfg: dict) -> dict[str, str]:
        """解析 cat_setting_map，如 "3000=5,7000=2"；空值表示沿用页面选择的设置。"""
        raw = str(cfg.get("cat_setting_map") or "").strip()
        result: dict[str, str] = {}
        for chunk in re.split(r"[;,，\s]+", raw):
            if "=" not in chunk:
                continue
            cat, _, sid = chunk.partition("=")
            cat = cat.strip()
            sid = sid.strip()
            if cat in SUPPORTED_CATS and sid:
                result[cat] = sid
        return result

    def _search_cache(self, cfg: dict) -> SearchCache:
        root = str(getattr(self.ctx, "data_dir", "") or tempfile.gettempdir())
        try:
            max_mb = float(cfg.get("cache_max_mb") or 5)
        except (TypeError, ValueError):
            max_mb = 5.0
        try:
            ttl_min = float(cfg.get("cache_ttl_min") or 60)
        except (TypeError, ValueError):
            ttl_min = 60.0
        return SearchCache(
            root,
            enabled=bool(cfg.get("cache_enabled", True)),
            max_bytes=int(max_mb * 1024 * 1024),
            ttl=int(ttl_min * 60),
        )

    def api_cache_clear(self, params: dict) -> dict:
        stats = self._search_cache(self._cfg()).stats()
        self._search_cache(self._cfg()).clear()
        self._results.clear()
        return {"success": True, "message": "缓存已清空", "data": stats}

    def _client(self, cfg: dict) -> JackettClient:
        return JackettClient(
            str(cfg.get("jackett_url") or ""),
            str(cfg.get("api_key") or ""),
            timeout=_as_int(cfg.get("site_timeout"), 8),
        )

    def _indexer_list(self, client: JackettClient) -> list[dict]:
        now = time.time()
        if self._indexers and now - self._indexers_at < INDEXER_CACHE_TTL:
            return self._indexers
        indexers = [item for item in client.indexers() if item.get("configured", True)]
        self._indexers = indexers
        self._indexers_at = now
        return indexers

    # ---------- 接口：自检 ----------

    def api_status(self, params: dict) -> dict:
        cfg = self._cfg()
        cats = self._enabled_cats(cfg)
        dirs = self._cat_dirs(cfg)
        payload: dict = {
            "jackett_url": normalize_base(str(cfg.get("jackett_url") or "")),
            "download_setting": str(cfg.get("download_setting") or ""),
            "cat_settings": self._cat_setting_map(cfg),
            "cache": self._search_cache(cfg).stats(),
            "cats": [
                {
                    "cat": cat,
                    "label": CATEGORY_LABELS.get(cat, cat),
                    "dir": dirs.get(cat, ""),
                    "dir_exists": os.path.isdir(self._local_path(cfg, dirs.get(cat, ""))),
                    "enabled": cat in cats,
                }
                for cat in SUPPORTED_CATS
            ],
            "indexers": [],
            "indexer_count": 0,
            "jackett_ok": False,
            "message": "",
        }
        try:
            client = self._client(cfg)
            indexers = self._indexer_list(client)
            payload["indexer_count"] = len(indexers)
            payload["indexers"] = [{"id": i["id"], "name": i["name"], "type": i.get("type", "")} for i in indexers]
            if indexers:
                payload["jackett_ok"] = True
                payload["message"] = f"Jackett 连接正常，可用索引器 {len(indexers)} 个"
            else:
                payload["message"] = "Jackett 返回 0 个索引器：请检查 API Key，或在 Jackett 里启用索引器"
        except Exception as exc:  # noqa: BLE001 - 自检接口不应抛错
            payload["message"] = f"Jackett 连接失败：{exc}"
        if not cats:
            payload["message"] = payload["message"] + "；没有可用大类（请检查大类勾选与目录）"
        return payload

    # ---------- 接口：搜索 ----------

    def api_search(self, params: dict) -> dict:
        cfg = self._cfg()
        keyword = " ".join(str(params.get("q") or "").split())
        keyword = "".join(ch for ch in keyword if ch.isprintable())[:100]
        if not keyword:
            return {"success": False, "message": "请输入关键词"}

        enabled = self._enabled_cats(cfg)
        requested = _as_cat_list(params.get("cats"))
        cats = [cat for cat in (requested or enabled) if cat in enabled]
        if not cats:
            return {"success": False, "message": "没有可用的大类，请先在设置里勾选并填写目录"}

        page = max(0, _as_int(params.get("page"), 0))
        page_size = min(100, max(10, _as_int(params.get("page_size"), 20)))
        site_filter = str(params.get("sites") or "").strip()
        free_only = _as_int(params.get("free"), 0) == 1
        refresh = _as_int(params.get("refresh"), 0) == 1
        cache_key = f"v2|{keyword}|{','.join(cats)}|{site_filter}|{1 if free_only else 0}"

        cache = self._search_cache(cfg)
        cache_on = bool(cfg.get("cache_enabled", True))
        entry = None
        if cache_on and not refresh:
            entry = self._results.get(cache_key) or cache.get(cache_key)
        if entry is not None:
            self._results[cache_key] = entry
        need_fetch = entry is None

        if need_fetch:
            try:
                client = self._client(cfg)
                indexers = self._indexer_list(client)
            except Exception as exc:  # noqa: BLE001
                return {"success": False, "message": f"Jackett 不可用：{exc}"}
            if not indexers:
                return {"success": False, "message": "Jackett 返回 0 个索引器：请检查 API Key，或在 Jackett 里启用索引器"}

            if site_filter:
                wanted = {item.strip() for item in site_filter.split(",") if item.strip()}
                indexers = [item for item in indexers if item["id"] in wanted or item["name"] in wanted]

            limit = min(100, max(10, _as_int(cfg.get("per_site_limit"), 100)))
            workers = max(1, min(32, _as_int(cfg.get("site_workers"), 8)))

            started = time.time()
            try:
                items, errors = client.search_many(
                    indexers=indexers,
                    keyword=keyword,
                    cats=cats,
                    limit=limit,
                    workers=workers,
                )
            except Exception as exc:  # noqa: BLE001 - 整体失败要能反馈到页面
                self.ctx.error(f"[全类型搜索] 检索失败: {exc}")
                return {"success": False, "message": f"检索失败：{exc}"}

            merged = dedupe_and_sort(items, limit=1500)
            tokens = _keyword_tokens(keyword)
            filtered = 0
            if tokens:
                matched = [item for item in merged if match_keyword(item.get("title", ""), tokens)]
                filtered = len(merged) - len(matched)
                merged = matched
            if free_only:
                merged = [item for item in merged if item.get("free")]

            dirs = self._cat_dirs(cfg)
            fallback_cat = cats[0] if len(cats) == 1 else "8000"
            for item in merged:
                if not item.get("cat"):
                    item["cat"] = fallback_cat
                    item["cat_label"] = CATEGORY_LABELS.get(fallback_cat, "其他")
                    item["cat_guessed"] = True
                item["dl_dir"] = dirs.get(item.get("cat") or "", "")

            elapsed = round(time.time() - started, 1)
            entry = {
                "items": merged,
                "errors": errors[:20],
                "filtered": filtered,
                "elapsed": elapsed,
                "indexer_count": len(indexers),
                "at": time.time(),
            }
            self._results[cache_key] = entry
            while len(self._results) > RESULT_CACHE_MAX:
                oldest = min(self._results, key=lambda k: self._results[k].get("at") or 0)
                self._results.pop(oldest, None)
            cache.put(cache_key, entry)
            self.ctx.info(
                f"[全类型搜索] q={keyword} cats={','.join(cats)} sites={site_filter or '全部'} "
                f"free={int(free_only)} 站点数={len(indexers)} 结果={len(merged)} "
                f"过滤={filtered} 耗时={elapsed}s"
            )

        all_items = entry["items"]
        total = len(all_items)
        start = page * page_size
        page_items = all_items[start : start + page_size]
        return {
            "keyword": keyword,
            "cats": cats,
            "indexer_count": entry["indexer_count"],
            "total": total,
            "filtered": entry["filtered"],
            "elapsed": entry["elapsed"],
            "page": page,
            "page_size": page_size,
            "has_more": start + len(page_items) < total,
            "cached": not need_fetch,
            "items": page_items,
            "errors": entry["errors"],
        }
