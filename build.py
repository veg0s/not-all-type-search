"""打包插件为 nexus 可安装的 zip。

用法：python build.py
产物：dist/alltypes_search@<version>.zip（manifest.json 位于压缩包根目录）
"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
EXCLUDE_DIRS = {"dist", "_dev", "__pycache__", ".git"}
EXCLUDE_FILES = {"_local_check.py", "build.py"}


def iter_files():
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(ROOT)
        if rel.parts and rel.parts[0] in EXCLUDE_DIRS:
            continue
        if len(rel.parts) == 1 and rel.name in EXCLUDE_FILES:
            continue
        if "__pycache__" in rel.parts or path.suffix == ".pyc":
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
