# 踩坑记录

这个插件从 0 写到能用，踩的坑基本都在「宿主插件框架」和「torznab 协议」这两层。
按主题归档，每条都写清 **现象 / 根因 / 处理**，方便以后写插件时少走一遍。

> 环境：Nexus Media 5.14.x（Python 3.13 / FastAPI / granian）+ Jackett 0.21 + qBittorrent 5.3（QTS 套件）

---

## 1. torznab / Jackett

### 1.1 鉴权失败是 HTTP 200

**现象**：API Key 填错时，页面显示「Jackett 连接正常，可用索引器 0 个」，搜索静默返回空结果。

**根因**：torznab 用 HTTP 200 承载错误，body 是：

```xml
<error code="100" description="Invalid API Key" />
```

只判 `status_code` 的代码会把它当成成功。

**处理**：所有 XML 响应先跑一遍 `_raise_on_error(root)`，`root.tag == "error"` 就抛 `Invalid API Key（code=100）`；
并且 `jackett_ok` 判据从「请求成功」改成「索引器数 > 0」。

**教训**：torznab 的 `200` 不代表成功，只代表「服务器回了话」。

### 1.2 中文关键词把 URL 撑炸

**现象**：`q=周杰伦` 时 38 个站点全部报错，日志里一堆 `'ascii' codec can't encode`。

**根因**：手拼 query string（`f"...&q={keyword}"`）没有百分号编码。

**处理**：交给 httpx 的 `params=`，不要自己拼。

### 1.3 `cat` 只有站点自有的细分类

**现象**：以为 `cat=3000` 就能拿到音乐，结果部分站点照样返回别的东西。

**根因**：Jackett 会同时返回站点自有分类（`100xxx` 之类）和标准分类。标准分类要自己归一：
`3000/3040` → `3000`，拿不到标准分类的条目落「其他」。

**处理**：解析 `torznab:attr[name=category]`，按 `cat[:4]` 归一到 6 大类；无法归类的落 `8000`，
并打 `cat_guessed` 标记，前端提示。

### 1.4 公有站会把 CJK 当空条件

**现象**：搜「周杰伦」返回 150 条，标题是 Peter Gabriel、俄语有声书、Rammstein。

**根因**：TPB / RuTracker / NoName 这类站不认 CJK，把关键词当空条件，直接返回默认列表（最新音乐/随机）。

**处理**：必须在合并后做**关键词兜底过滤**（命中任一 token 才保留），并把这个数字回给前端
（`filtered`），页面显示「已过滤 150 条噪声」，否则用户会以为“搜到了”。

**教训**：多站聚合 ≠ 结果可信；没有兜底过滤的聚合器一定被噪声淹没。

### 1.5 并发不是越大越好

`all` 聚合端点会被最慢的站点拖到 40s+。改成按站并发（`ThreadPoolExecutor`，默认 10 并发、8s 超时），
整体降到 8–13s；超时站点直接跳过并在页面提示「N 站失败」。

---

## 2. 宿主插件框架（Nexus Media）

### 2.1 `dl_setting` 认的是 ID，不是名称

**现象**：投递到 qB 后，任务被打上 `NEXUS_MEDIA` 标签、分类为空、跑到了默认下载器。

**根因**：`add_link` 的 `dl_setting` 参数会被 `get_download_setting(sid)` 按 **ID** 查表；
传名称 `all-types` 查不到，且宿主**静默回落到默认设置**（默认下载器 → 监控=是 → 被核心转移队列接管）。

**处理**：页面用 `POST /download/settings` 拉真实列表，用选中的 `id` 投递。
配置里的“默认下载设置”只作为下拉默认选中项。

**教训**：宿主参数查不到值时不一定报错，可能是「安静地走默认值」——这种最坑，只能靠观察副作用（标签/分类）发现。

### 2.2 qB 不会自动创建分类

**现象**：下载设置里分类填了 `alltypes`，任务分类却是空。

**根因**：qBittorrent 的 `/torrents/add` 不会因为 `category` 参数不存在就建分类，直接忽略。

**处理**：先在 qB 里手动建好分类（`savePath` 指向同一个 `all_types` 根目录），再投递。

### 2.3 `manifest.json` 里 `"settings": null` 会让安装崩

**现象**：为了让宿主的「已安装插件 → 配置」按钮消失，把 `frontend.settings` 整个删掉 →
安装报 `'NoneType' object has no attribute 'get'`，然后自动回滚。

**根因**：`PluginManifest.to_dict()` 在无 settings 时会写出 `"settings": null`，
而 `from_dict()` 里是 `frontend_data.get("settings", {}).get("fields", [])` —— 键在、值是 None，直接炸。

**处理**：写 `"settings": {"fields": []}`。
`has_config = bool(settings and settings.fields)` → 空数组仍是假 → 宿主自动隐藏配置入口，
而解析不会崩。

**教训**：`dict.get(k, {})` 只兜「键不存在」，兜不住「键存在但为 None」。

### 2.4 插件菜单只能是二三级

宿主 `_sync_plugin_menus` 只支持两种落点：

- 不写 `parent` → 挂到自动创建的 `插件中心 → {插件名}`（menu_level=3）
- 写 `parent: "<已有菜单 code>"` → `menu_level = parent.menu_level + 1`

没有「挂到根」的写法，所以插件菜单无法通过 manifest 变成一级菜单。
硬要一级只能改 `RBAC_MENUS`（`PARENT_ID=NULL, MENU_LEVEL=1`），但**每次升级/重启用都会被重新挂回去**，
属于要长期维护的 hack —— 本项目最终放弃，保持默认位置。

### 2.5 刚启用就打开页面会空白

**现象**：升级插件后立刻刷新页面，整页空白：`Jackett 异常 / 0 类 · 0 站`，三个下拉全空。

**根因**：安装/启用是「先 disable 再 enable」，`/api/status` 在插件加载完之前不存在；
前端一次失败就渲染成空壳，不会自愈。

**处理**：`loadStatus()` 失败后退避 1.2s 重试 2 次。

### 2.6 权限

`GET /plugins/{id}/config` 要 `plugin:view`，`PUT` 要 `plugin:manage`，
插件自定义接口默认 `plugin:view`（POST 的自定义接口要 `plugin:manage`）。
用 API Key 调试时，Key 继承的是**创建者**的权限快照——拿一个普通用户建的 Key 会一直 403。

---

## 3. 路径与挂载

### 3.1 同一个目录，三个不同的路径

典型布局（NFS 挂进容器）：

| 视角 | 路径 |
|---|---|
| NAS / qBittorrent 进程 | `/share/Media/downloads/all_types/books`（有的 QTS 版本是 `/share/CACHEDEV1_DATA/Media/...`） |
| nexus-media 容器内 | `/media/downloads/all_types/books` |
| 宿主机的挂载点 | `/data/downloads/all_types/books` |

**坑**：`dl_dir` 必须填 **qB 侧**路径；但插件做「目录是否存在」自检时在容器内，
直接 `os.path.isdir(qB 路径)` 全是红的。

**处理**：配置里加一对前缀 `qb_prefix → local_prefix`，自检时做前缀替换，投递时仍用原路径。

### 3.2 目录选择器返回的是容器路径

宿主 `PathPickerModal` 浏览的是 **容器内** 文件树，确认后拿到 `/media/...`。
直接存进 `dl_dir` 就错了（qB 看不到）。

**处理**：确认时反向套一次前缀（`local_prefix` → `qb_prefix`）。

---

## 4. 前端 / naive-ui

| 坑 | 现象 | 处理 |
|---|---|---|
| `maxHeight` 不支持 `calc()` | 写 `calc(100vh - 350px)` 表格照样溢出 | 用固定像素；本项目 470px（分页条永远在视口内） |
| `empty` 传函数不生效 | 一直显示默认「无数据」 | `empty` 传**字符串**或 VNode；要动态就 `computed` 出字符串 |
| `maxTagCount` 太大 | 多选 tag 换行，把筛选行撑高一倍、标签基线错位 | tag 数收到 1–2 + 短标签；容器 `align-items: start` + 标签定高 |
| 依赖宿主 CSS 变量 | 换主题后文字与背景撞色 | 全部用 `currentColor` + `color-mix()`；卡片底色用自建变量，按 `getComputedStyle(html).backgroundColor` 亮度判主题 |
| 状态语义 | `缓存命中` 用了 warning 黄色，看着像出错 | 命中=绿、异常=红、噪声=黄 |

另外：`Tab` 后台页的 CDP 截图会超时，操作前先 `tab_focus`。

---

## 5. 缓存与性能

- 单次搜索最多合并 1500 条，避免内存与响应体膨胀；每页只传 20 条（150KB → 30KB）。
- 磁盘缓存放在插件数据目录 `search_cache/`：`index.json` 记大小/时间，每键一个 JSON 文件；
  超限按最久未使用淘汰。**关闭缓存时不能只跳过写盘**——内存缓存也要一起跳过，否则“关了还在命中”。
- 缓存键要包含所有影响结果的维度（关键词 + 大类 + 站点 + 免费筛选），否则会串结果。
- `refresh=1` 用于「刷新」按钮强制绕过缓存，否则用户没法拿到新种子。

---

## 6. 打包

- `dist/` 里只放 `backend/ frontend/ manifest.json`（+ 可选 README）；测试脚本、缓存、`__pycache__` 别打进去。
- `manifest.json` 的 `min_app_version` 会被宿主做版本比较（`5.14.0 ≤ 5.14.3` 通过），写小了会在旧版宿主上用到不存在的 API。
- 同版本重装也可以，宿主会备份旧目录（`<dir>.bak-<hash>`）再替换，失败自动回滚。
