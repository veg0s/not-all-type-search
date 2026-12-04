# （不太）全类型搜索 · Nexus Media 插件

> 给 [Nexus Media](https://github.com/linyuan0213/nexus-media) 用的搜索插件：绕开影视，专攻**音乐 / 图书 / 软件 / 嗯嗯 / 游戏主机 / 其他**这 6 类冷门资源，搜到就一键投递进 qBittorrent 的对应子目录。

插件 ID：`alltypes_search` · 最低宿主版本：`5.14.0` · 界面语言：简体中文

---

## 为什么叫「（不太）全类型」

Nexus Media 自带的资源搜索是围绕 TMDB 身份设计的：电影、剧集、动漫，按标题/年份/季集去匹配，然后进订阅、整理、刮削流水线。这条链路对「无损音乐」「电子书」「破解软件」完全使不上劲——TMDB 里没有这些条目。

**本插件只做那 6 个“非影视”大类**，并且刻意**不进入宿主的搜索/转移/整理管线**：

- 检索：直接打 Jackett 的 torznab 接口，按 `cat=1000/3000/4000/6000/7000/8000` 分类拉取
- 投递：调用宿主现成的 `POST /download/tasks/add_link`，只多带一个 `dl_dir`
- 结果：任务落在 qB 的独立子目录，不会被宿主的「媒体流转」误搬走（下载设置里监控=否）

所以它是个**侧挂工具**，而不是对影视流程的魔改。

---

## 功能

| 能力 | 说明 |
|---|---|
| 6 大类检索 | 游戏主机 `1000` / 音频 `3000` / 电脑软件 `4000` / 嗯嗯 `6000` / 图书 `7000` / 其他 `8000` |
| 按站并发 | 不用 Jackett 的 `all` 聚合（会被慢站拖到 40s+），38 站并发约 8–13s；单站超时可配 |
| 关键词兜底过滤 | 公有站会把中文/生僻词当空条件返回默认列表，插件按标题关键词二次过滤，避免满屏噪声 |
| 站点筛选 / 仅看免费 | 只搜指定站点；只看 `FREE`/免费种子 |
| 分页 | 每页 20 条，`‹ 上一页 1 2 3 … N 下一页 ›`，首页末页常驻 |
| 磁盘搜索缓存 | 同关键词+大类+站点+免费筛选的结果落盘缓存，命中 0 秒返回；默认开、上限 5MB、可清空 |
| 批量投递 | 3 并发提交，带进度；超过 3 条二次确认 |
| 目录映射 | 支持 qB 侧路径与容器内路径不同前缀（如 NFS 挂载），自检时自动换算 |
| 按大类指定下载设置 | `3000=5,7000=2` 这种写法，让音频走限速、嗯嗯走另一个目录 |
| 配置内嵌 | 配置抽屉直接开在插件页，每个配置项带 hover 说明；不依赖宿主的通用配置弹窗 |

---

## 界面

### 插件市场卡片

<img width="378" height="173" alt="image" src="https://github.com/user-attachments/assets/9cd803a7-329a-44cf-8e93-99bd3677f5c5" />

### 插件页面

<img width="2220" height="1070" alt="image" src="https://github.com/user-attachments/assets/8c213a1c-5bba-44f3-a79b-99399cb06f04" />


---

## 安装

1. 下载本仓库 `dist/alltypes_search@1.5.7.zip`，在 Nexus Media 的「插件中心 → 插件市场 → 安装本地插件」里上传；
   或改完源码后 `python build.py` 自己打包（产物只含 `backend/ frontend/ manifest.json` + LICENSE/README）。
2. 启用插件 → 左侧「插件中心 → 全类型搜索」。
3. 首次进入点右上角「配置」，填 Jackett 地址与 API Key（其余保持默认即可）。

打包：

```bash
python build.py          # 产出 dist/alltypes_search@<版本>.zip
```

---

## 配置项

| 项目 | 默认 | 说明 |
|---|---|---|
| Jackett 地址 | `http://192.168.1.10:9117` | 只填到端口，插件走 torznab，不需要 Jackett 登录密码 |
| API Key | 空 | Jackett 控制台右上角 `Copy API Key` |
| 启用大类 | 全选 | 只有勾选且目录非空的大类才参与检索 |
| 6 个目录 | `/downloads/all_types/*` | **qBittorrent 进程看到的绝对路径**，点「选择」可从宿主目录树挑选 |
| 路径前缀 | `/downloads` → `/media` | qB 侧前缀 → 容器内前缀，仅用于自检换算 |
| 默认下载设置 | `all-types` | 宿主的 `dl_setting` 认的是**设置 ID**，页面上是下拉直选 |
| 大类专属设置 | 空 | `3000=5,7000=2`，未列出的大类用默认设置 |
| 启用缓存 / 上限 / 有效期 | 开 / 5MB / 60min | 超出上限按最久未使用淘汰 |
| 单站超时 / 并发 / 单站上限 | 8s / 10 / 100 | 8–12 并发比较稳；Jackett 单站上限通常就是 100 |

> 下载设置建议单独建一条：指向**专用的 qB 下载器**（同一个 qB，但监控=否），分类填 `alltypes`，
> 标签留空。这样任务不会被「媒体流转」搬走。—— 详见 [docs/pitfalls.md](docs/pitfalls.md)

---

## 工作原理

```
浏览器 ──GET /plugin-framework/plugins/alltypes_search/api/search──► 插件后端
                                                                     │
                                       按站并发 torznab 请求 ────────┤ 38 个索引器
                                       合并 → 去重 → 关键词过滤 ─────┤
                                       大类归一 → 目录映射 ──────────┤
                                       落盘缓存(LRU 5MB) ────────────┘
                                                                     │
浏览器 ◄── { items, total, has_more, cached } ───────────────────────┘

点击「下载」 ──POST /download/tasks/add_link──► 宿主下载服务 ──► qBittorrent
                { enclosure: magnet, dl_dir, dl_setting, ... }
```

关键点：**插件不复制、也不接管宿主的核心搜索与转移逻辑**，只调用它公开的 `add_link`，因此影视流程零影响。

---

## 已知限制

- **中文资源基本搜不到**：公有索引器（TPB / LimeTorrents / RuTracker / Knaben…）会把 CJK 关键词当空条件返回默认列表。想搜华语音乐/电子书，需要给 Jackett 加中文 PT（M-Team、HDSky、OurBits、PTer…）。详见 [docs/pitfalls.md](docs/pitfalls.md)。
- 不含电影 / 剧集 / 番剧（那是宿主自带的活）。
- 单个站点最多取 100 条（Jackett 侧上限），单次搜索最多缓存 1500 条。
- `add_link` 内部仍会尝试一次 TMDB 识别，对音乐/图书必然“未找到”，不影响落盘。

---

## 目录结构

```
├── manifest.json          # 插件清单（路由、菜单、权限、后端入口）
├── backend/
│   ├── plugin.py          # 插件主体：status / search / cache-clear
│   ├── jackett.py         # torznab 客户端：并发检索、解析、去重
│   └── cache.py           # 磁盘 LRU 缓存（index.json + 每键一文件）
├── frontend/index.mjs     # 页面：卡片式布局 + 配置抽屉（Vue h() + naive-ui）
├── build.py               # 打包脚本（排除 _dev/ dist/ __pycache__）
└── docs/
    ├── pitfalls.md        # ⭐ 踩坑记录（宿主集成 / torznab / naive-ui / 缓存）
    └── screenshot.png
```

---

## 开发

```bash
python build.py                     # 打包
python -m py_compile backend/*.py   # 语法检查
node --check frontend/index.mjs
```

插件后端只会从宿主拿到两样东西：`ctx.get_config()` 与 `ctx.register_api()`；
前端通过 `host.api` 走宿主的 axios 客户端，因此自动带登录态。

---

## 许可

[MIT](LICENSE) © 2026 veg0s

宿主 [nexus-media](https://github.com/linyuan0213/nexus-media) 与本插件无隶属关系，插件仅通过其公开的插件框架接入。
