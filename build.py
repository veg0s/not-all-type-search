"""打包插件为 nexus 可安装的 zip。

用法：python build.py
产物：dist/alltypes_search@<version>.zip（manifest.json 位于压缩包根目录）
"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
# 只打插件运行必需的内容；docs/ .git/ dist/ 等不进包
INCLUDE_DIRS = {"backend", "frontend"}
INCLUDE_FILES = {"manifest.json", "README.md", "LICENSE"}
EXCLUDE_NAMES = {"__pycache__", ".DS_Store"}


def iter_files():
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT)
        if len(rel.parts) == 1:
            if rel.name not in INCLUDE_FILES:
                continue
        elif rel.parts[0] not in INCLUDE_DIRS:
            continue
        if any(part in EXCLUDE_NAMES for part in rel.parts) or path.suffix == ".pyc":
            continue
        yield path, rel


def main() -> None:
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    plugin_id = manifest["id"]
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    target = dist / f"{plugin_id}@{version}.zip"

    count = 0
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, rel in iter_files():
            zf.write(path, rel.as_posix())
            count += 1
    size = target.stat().st_size
    print(f"打包完成：{target}（{count} 个文件，{size / 1024:.1f} KB）")


if __name__ == "__main__":
    main()
