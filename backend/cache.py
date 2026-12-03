"""磁盘搜索缓存（LRU + 容量上限）。

设计：
- 每个缓存条目一个 JSON 文件，索引写 index.json（记录大小/时间/最近使用）
- 超出容量上限按「最久未使用」淘汰，默认 5MB、默认开启
- 只缓存合并过滤后的结果页数据，命中后翻页无需再打站点
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import time
from typing import Any


class SearchCache:
    def __init__(self, root: str, enabled: bool = True, max_bytes: int = 5 * 1024 * 1024, ttl: int = 3600) -> None:
        self.dir = os.path.join(root, "search_cache")
        self.enabled = bool(enabled)
        self.max_bytes = max(0, int(max_bytes))
        self.ttl = max(60, int(ttl))
        self._index_path = os.path.join(self.dir, "index.json")
        self._index: dict[str, dict[str, Any]] | None = None

    # ---------- 索引 ----------

    def _ensure_dir(self) -> None:
        if not os.path.isdir(self.dir):
            os.makedirs(self.dir, exist_ok=True)

    def _load_index(self) -> dict[str, dict[str, Any]]:
        if self._index is not None:
            return self._index
        data: dict[str, dict[str, Any]] = {}
        try:
            with open(self._index_path, encoding="utf-8") as fp:
                raw = json.load(fp)
            if isinstance(raw, dict):
                data = {str(k): v for k, v in raw.items() if isinstance(v, dict)}
        except (OSError, ValueError):
            data = {}
        self._index = data
        return data

    def _save_index(self) -> None:
        if self._index is None:
            return
        self._ensure_dir()
        tmp = f"{self._index_path}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as fp:
                json.dump(self._index, fp, ensure_ascii=False)
            os.replace(tmp, self._index_path)
        except OSError:
            pass

    @staticmethod
    def _file_of(key: str) -> str:
        return hashlib.sha1(key.encode("utf-8")).hexdigest() + ".json"

    # ---------- 读写 ----------

    def get(self, key: str) -> dict[str, Any] | None:
        if not self.enabled or self.max_bytes <= 0:
            return None
        index = self._load_index()
        meta = index.get(key)
        if not meta:
            return None
        path = os.path.join(self.dir, str(meta.get("file") or ""))
        try:
            if time.time() - float(meta.get("at") or 0) > self.ttl:
                self._drop(key)
                return None
            with open(path, encoding="utf-8") as fp:
                payload = json.load(fp)
        except (OSError, ValueError):
            self._drop(key)
            return None
        if not isinstance(payload, dict):
            return None
        meta["used"] = time.time()
        self._save_index()
        return payload

    def put(self, key: str, payload: dict[str, Any]) -> None:
        if not self.enabled or self.max_bytes <= 0:
            return
        self._ensure_dir()
        name = self._file_of(key)
        path = os.path.join(self.dir, name)
        try:
            text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError):
            return
        size = len(text.encode("utf-8"))
        if size > self.max_bytes:
            return
        try:
            with open(path, "w", encoding="utf-8") as fp:
                fp.write(text)
        except OSError:
            return
        index = self._load_index()
        index[key] = {"file": name, "size": size, "at": time.time(), "used": time.time()}
        self._evict(keep=key)
        self._save_index()

    def _evict(self, keep: str | None = None) -> None:
        index = self._load_index()
        total = sum(int(item.get("size") or 0) for item in index.values())
        if total <= self.max_bytes:
            return
        for key in sorted(index, key=lambda k: float(index[k].get("used") or 0)):
            if total <= self.max_bytes:
                break
            if key == keep:
                continue
            total -= int(index[key].get("size") or 0)
            self._drop(key)

    def _drop(self, key: str) -> None:
        index = self._load_index()
        meta = index.pop(key, None)
        if not meta:
            return
        try:
            os.remove(os.path.join(self.dir, str(meta.get("file") or "")))
        except OSError:
            pass

    def clear(self) -> None:
        self._index = {}
        try:
            shutil.rmtree(self.dir)
        except OSError:
            pass

    def stats(self) -> dict[str, Any]:
        index = self._load_index()
        return {
            "enabled": self.enabled,
            "entries": len(index),
            "bytes": sum(int(item.get("size") or 0) for item in index.values()),
            "max_bytes": self.max_bytes,
            "ttl_seconds": self.ttl,
        }
