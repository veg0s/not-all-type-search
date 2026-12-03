/**
 * （不太）全类型搜索 · 前端页面（1.5.4）
 *
 * 视觉方向：工业化仪表盘 / 瑞士栅格 —— 细线分层、等宽数字、无阴影无渐变。
 * 只依赖宿主注入的 naive-ui 组件，样式用自建 <style> 注入（离线环境，不引外部字体）。
 * 所有投递仍走宿主 /download/tasks/add_link，不进入核心搜索/转移管线。
 */
export default function (host) {
  const { h, ref, reactive, computed, onMounted } = host.Vue;
  const {
    NButton,
    NDataTable,
    NDrawer,
    NDrawerContent,
    NInput,
    NInputNumber,
    NSelect,
    NSwitch,
    NTag,
    NTooltip,
  } = host.NaiveUI;
  const IconifyIcon = host.IconifyIcon;

  const PLUGIN_ID = 'alltypes_search';
  const API_BASE = `/plugin-framework/plugins/${PLUGIN_ID}/api`;
  const CONFIG_URL = `/plugin-framework/plugins/${PLUGIN_ID}/config`;
  const PAGE_SIZE = 20;
  const CONCURRENCY = 3;
  const STYLE_ID = 'alltypes-search-style';

  const DEFAULTS = {
    jackett_url: 'http://192.168.1.10:9117',
    api_key: '',
    download_setting: 'all-types',
    cat_setting_map: '',
    cats: ['1000', '3000', '4000', '6000', '7000', '8000'],
    dir_console: '/downloads/all_types/console',
    dir_audio: '/downloads/all_types/audio',
    dir_pc: '/downloads/all_types/pc',
    dir_xxx: '/downloads/all_types/xxx',
    dir_books: '/downloads/all_types/books',
    dir_other: '/downloads/all_types/other',
    qb_prefix: '/downloads',
    local_prefix: '/media',
    cache_enabled: true,
    cache_max_mb: 5,
    cache_ttl_min: 60,
    site_timeout: 8,
    site_workers: 10,
    per_site_limit: 100,
  };

  const CAT_ITEMS = [
    { cat: '1000', label: '游戏主机', dirKey: 'dir_console' },
    { cat: '3000', label: '音频', dirKey: 'dir_audio' },
    { cat: '4000', label: '电脑/软件', dirKey: 'dir_pc' },
    { cat: '6000', label: '成人', dirKey: 'dir_xxx' },
    { cat: '7000', label: '图书', dirKey: 'dir_books' },
    { cat: '8000', label: '其他', dirKey: 'dir_other' },
  ];
  const CAT_OPTIONS = CAT_ITEMS.map((item) => ({ label: item.label, value: item.cat }));

  const DIR_HELP =
    'qBittorrent 进程看到的绝对路径（不是 nexus 容器内路径）。点「选择」从宿主目录树挑选，选完按前缀自动换回 qB 侧。';
  const HELP = {
    'Jackett 地址': 'Jackett 的 HTTP 地址，只填到端口，例如 http://192.168.1.10:9117（换成你的 Jackett 地址）；插件只走 torznab 接口，不需要登录密码。',
    'API Key': 'Jackett 控制台右上角「Copy API Key」，只存在插件配置里。',
    启用大类: '只有勾选且目录非空的大类才参与搜索；电影(2000)/剧集(5000，含动漫)走系统内建流程。',
    游戏主机: DIR_HELP,
    音频: DIR_HELP,
    '电脑/软件': DIR_HELP,
    成人: DIR_HELP,
    图书: DIR_HELP,
    其他: DIR_HELP,
    路径前缀: '同一目录在 qB 侧与容器内的不同前缀，仅用于自检换算，例如 /downloads → /media。',
    默认下载设置: '投递用的下载设置。宿主 dl_setting 认 ID，下拉里已经是 ID。',
    大类专属设置: '可选：给某大类单独指定下载设置，格式「大类=设置ID」，逗号分隔，例如 3000=5,7000=2。',
    启用缓存: '同关键词 + 大类 + 站点 + 免费筛选的结果落盘缓存，命中时秒出。',
    缓存: '同关键词 + 大类 + 站点 + 免费筛选的结果落盘缓存，命中时秒出。',
    有效期: '超过该时长的缓存不再使用（会重新搜索）。',
    单站上限: '每个站点最多取多少条，Jackett 单站上限通常 100。',
    缓存上限: '缓存总大小上限，超出按最久未使用淘汰；5MB 约 20–30 次搜索。',
    缓存有效期: '超过该时长的缓存不再使用（会重新搜索）。',
    单站超时: '单个索引器请求超时，超时跳过该站，不影响其它站点。',
    并发站点数: '同时请求多少站点，8–12 比较稳。',
    单站返回上限: '每个站点最多取多少条，Jackett 单站上限通常 100。',
    关键词: '回车或点「搜索」；多个词用空格分隔，命中任一即保留。',
    大类: '不选等于全部已启用大类；结果按真实大类落到各自目录。',
    站点: '不选等于全部站点；只搜几个站能显著缩短耗时。',
    仅看免费: '只保留 FREE / 免费（downloadvolumefactor=0）的种子。',
    下载设置: '本次投递用的下载设置；大类若配了专属设置则以专属为准。',
  };

  const CSS = `
.at-page{display:flex;flex-direction:column;gap:12px;padding:14px 16px 18px;font-size:13px;line-height:1.45;font-family:ui-sans-serif,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.at-mono{font-family:ui-monospace,"JetBrains Mono","Cascadia Code",Consolas,monospace;font-variant-numeric:tabular-nums}
.at-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.at-title{display:flex;align-items:baseline;gap:8px;min-width:0}
.at-title b{font-size:15px;font-weight:600;letter-spacing:.01em}
.at-title .at-dim{font-size:11.5px}
.at-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.at-chip{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:11.5px;border:1px solid color-mix(in oklab,currentColor 15%,transparent);white-space:nowrap}
.at-chip .dot{width:6px;height:6px;border-radius:50%;background:currentColor}
.at-chip.ok{color:#2f9e5f}
.at-chip.warn{color:#c08417}
.at-chip.err{color:#d0453f}
.at-chip.mute{opacity:.62}
.at-card{border:1px solid var(--at-line,rgba(15,23,42,.09));border-radius:10px;background:var(--at-card-bg,#fff);overflow:hidden}
.at-filters{display:grid;grid-template-columns:minmax(180px,1.15fr) minmax(150px,1.1fr) minmax(150px,1.05fr) 132px 92px;gap:10px;padding:12px 12px 10px;align-items:start}
.at-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.at-field>label{display:flex;align-items:center;gap:4px;height:15px;line-height:15px;font-size:11px;letter-spacing:.05em;opacity:.55;white-space:nowrap}
.at-field>label .q{cursor:help;display:inline-flex;opacity:.7}
.at-switch{display:flex;flex-direction:column;gap:4px;align-items:flex-start}
.at-switch>label{display:flex;align-items:center;gap:4px;height:15px;line-height:15px;font-size:11px;letter-spacing:.05em;opacity:.55}
.at-switch>.at-switch-body{height:28px;display:flex;align-items:center}
.at-actbar{display:flex;align-items:center;gap:8px;padding:0 12px 12px;flex-wrap:wrap}
.at-spacer{flex:1}
.at-meta{font-size:11.5px;opacity:.6;font-variant-numeric:tabular-nums}
.at-resbar{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--at-line,rgba(15,23,42,.09));flex-wrap:wrap}
.at-resbar .at-strong{font-weight:600}
.at-tbl{display:block}
.at-empty{padding:38px 12px;text-align:center;opacity:.5;font-size:12.5px}
.at-pager{display:flex;align-items:center;justify-content:center;gap:2px;padding:10px 12px;border-top:1px solid var(--at-line,rgba(15,23,42,.09));flex-wrap:wrap}
.at-pg{min-width:30px;height:28px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;cursor:pointer;font-variant-numeric:tabular-nums;transition:background .15s ease,color .15s ease}
.at-pg:hover:not(:disabled):not(.active){background:var(--at-soft,rgba(15,23,42,.05))}
.at-pg.active{border-color:var(--at-accent,#2f6fed);color:var(--at-accent,#2f6fed);font-weight:600;cursor:default}
.at-pg:disabled{opacity:.32;cursor:default}
.at-pg-gap{min-width:20px;text-align:center;opacity:.4;font-size:12px}
.at-err{margin-top:2px;padding:8px 10px;border-radius:8px;font-size:12px;border:1px solid color-mix(in oklab,#c08417 40%,transparent);background:color-mix(in oklab,#c08417 8%,transparent)}
.at-cfg{display:flex;flex-direction:column;padding-bottom:8px}
.at-sec{padding:12px 0;border-bottom:1px solid color-mix(in oklab,currentColor 10%,transparent)}
.at-sec:last-of-type{border-bottom:0}
.at-sec>h4{margin:0 0 8px;font-size:11px;font-weight:600;letter-spacing:.09em;opacity:.5}
.at-g2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.at-g3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
.at-dir{display:grid;grid-template-columns:74px 1fr auto;gap:8px;align-items:center;margin-bottom:6px}
.at-dir>span{font-size:11.5px;opacity:.6;display:flex;align-items:center;gap:4px}
.at-dir>span .q{cursor:help;display:inline-flex;opacity:.7}
.at-hint{font-size:11.5px;opacity:.5;line-height:1.5;margin-top:2px}
.at-dir .n-input__input-el,.at-dir .n-input__placeholder{font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:12px}
.at-save{position:sticky;bottom:0;display:flex;gap:8px;padding:10px 0 2px;background:linear-gradient(to top,color-mix(in oklab,currentColor 3.5%,transparent) 60%,transparent)}
@media (max-width:1180px){.at-filters{grid-template-columns:1fr 1fr}}
@media (max-width:760px){.at-filters{grid-template-columns:1fr}.at-g2,.at-g3{grid-template-columns:1fr}}
`;

  function ensureStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }

  function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = value;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
  }

  const SearchPage = {
    name: 'AllTypesSearchPage',
    setup() {
      ensureStyle();

      const keyword = ref('');
      const selectedCats = ref([]);
      const selectedSites = ref([]);
      const freeOnly = ref(false);
      const status = ref(null);
      const loading = ref(false);
      const items = ref([]);
      const errors = ref([]);
      const elapsed = ref(0);
      const filtered = ref(0);
      const totalAll = ref(0);
      const page = ref(0);
      const cacheHit = ref(false);
      const searched = ref(false);
      const checkedKeys = ref([]);
      const dlState = reactive({});
      const settingOptions = ref([]);
      const selectedSetting = ref('');
      const submitting = ref(false);
      const progress = reactive({ done: 0, total: 0 });

      const cfgVisible = ref(false);
      const cfg = reactive({ ...DEFAULTS });
      const cfgSaving = ref(false);
      const cfgLoading = ref(false);
      const picker = reactive({ show: false, key: '', title: '' });
      const dark = ref(false);

      function syncTheme() {
        try {
          const el = document.documentElement;
          const classDark = el.classList.contains('dark') || document.body.classList.contains('dark');
          const bg = getComputedStyle(el).backgroundColor || '';
          const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
          if (m) {
            const lum = 0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3];
            dark.value = lum < 128;
          } else {
            dark.value = classDark;
          }
        } catch (error) {
          dark.value = false;
        }
      }

      const themeVars = computed(() =>
        dark.value
          ? {
              '--at-card-bg': 'rgba(255,255,255,0.045)',
              '--at-line': 'rgba(255,255,255,0.10)',
              '--at-soft': 'rgba(255,255,255,0.06)',
              '--at-accent': '#6ea8ff',
            }
          : {
              '--at-card-bg': '#ffffff',
              '--at-line': 'rgba(15,23,42,0.09)',
              '--at-soft': 'rgba(15,23,42,0.04)',
              '--at-accent': '#2f6fed',
            },
      );

      function pageItems(current, total) {
        const out = [];
        if (total <= 7) {
          for (let i = 1; i <= total; i += 1) out.push(i);
          return out;
        }
        const left = Math.max(2, current - 2);
        const right = Math.min(total - 1, current + 2);
        out.push(1);
        if (left > 2) out.push('…');
        for (let i = left; i <= right; i += 1) out.push(i);
        if (right < total - 1) out.push('…');
        out.push(total);
        return out;
      }

      const enabledCats = computed(() => (status.value?.cats || []).filter((cat) => cat.enabled));
      const catOptions = computed(() =>
        enabledCats.value.map((cat) => ({ label: `${cat.cat} ${cat.label}`, value: cat.cat })),
      );
      const siteOptions = computed(() =>
        (status.value?.indexers || []).map((item) => ({ label: item.name || item.id, value: item.id })),
      );
      const missingDirs = computed(() =>
        enabledCats.value.filter((cat) => !cat.dir_exists).map((cat) => `${cat.cat} ${cat.label}`),
      );
      const catSettings = computed(() => status.value?.cat_settings || {});
      const cacheStats = computed(() => status.value?.cache || {});
      const catCount = computed(() => enabledCats.value.length);
      const totalPages = computed(() => Math.max(1, Math.ceil((totalAll.value || 0) / PAGE_SIZE)));
      const emptyText = computed(() => {
        if (loading.value) return '搜索中…';
        if (!keyword.value.trim()) return '输入关键词开始搜索';
        if (filtered.value) return `没有命中：站点返回了 ${filtered.value} 条不含关键词的结果（多为站点不支持中文检索）`;
        return '没有命中：换个关键词或英文名试试';
      });

      function settingFor(item) {
        return catSettings.value[String((item && item.cat) || '')] || selectedSetting.value || '';
      }

      function tip(text) {
        if (!text) return null;
        return h(
          NTooltip,
          { trigger: 'hover', style: { maxWidth: '320px' } },
          {
            trigger: () => h(IconifyIcon, { icon: 'lucide:circle-help', class: 'q', style: { fontSize: '11px' } }),
            default: () => text,
          },
        );
      }

      function helpFor(label) {
        if (HELP[label]) return HELP[label];
        const base = String(label).split('（')[0].split(' · ')[0].trim();
        return HELP[base] || '';
      }

      function field(label, control, help) {
        return h('div', { class: 'at-field' }, [
          h('label', {}, [label, tip(help || helpFor(label))]),
          control,
        ]);
      }

      async function loadSettingsList() {
        try {
          const list = await host.api.post('/download/settings', {});
          const rows = Array.isArray(list) ? list : (list && list.items) || [];
          settingOptions.value = rows
            .filter((item) => String(item.id) !== '-1')
            .map((item) => ({
              label: `${item.name}${item.is_default ? '（默认）' : ''}`,
              value: String(item.id),
            }));
          return rows;
        } catch (error) {
          settingOptions.value = [];
          return [];
        }
      }

      async function loadStatus(attempt = 0) {
        try {
          status.value = await host.api.get(`${API_BASE}/status`);
          if (!selectedCats.value.length) {
            selectedCats.value = enabledCats.value.map((cat) => cat.cat);
          }
          const rows = await loadSettingsList();
          const wanted = String(status.value?.download_setting || '');
          const hit = rows.find((item) => String(item.id) === wanted || item.name === wanted);
          const fallback = rows.find((item) => item.is_default) || rows[0];
          selectedSetting.value = String((hit || fallback || {}).id || '');
          const preset = new URLSearchParams(window.location.search).get('q');
          if (preset && !keyword.value) {
            keyword.value = preset;
            await doSearch();
          }
        } catch (error) {
          // 插件刚启用/重载时接口可能还没挂上，退避重试两次
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 1200));
            return loadStatus(attempt + 1);
          }
          status.value = { jackett_ok: false, message: `自检失败：${error?.message || error}` };
        }
      }

      async function fetchPage(targetPage, append, force) {
        const q = keyword.value.trim();
        if (!q) {
          host.message.warning('请输入关键词');
          return;
        }
        loading.value = true;
        if (!append) {
          checkedKeys.value = [];
          items.value = [];
          errors.value = [];
        }
        try {
          const payload = await host.api.get(`${API_BASE}/search`, {
            params: {
              q,
              cats: selectedCats.value.join(','),
              sites: selectedSites.value.join(','),
              free: freeOnly.value ? 1 : 0,
              page: targetPage,
              page_size: PAGE_SIZE,
              refresh: force ? 1 : 0,
            },
          });
          const rows = (payload && payload.items) || [];
          items.value = append ? [...items.value, ...rows] : rows;
          errors.value = (payload && payload.errors) || [];
          elapsed.value = (payload && payload.elapsed) || 0;
          filtered.value = (payload && payload.filtered) || 0;
          totalAll.value = (payload && payload.total) || items.value.length;
          page.value = targetPage;
          cacheHit.value = Boolean(payload && payload.cached);
          searched.value = true;
          if (!append && !rows.length) host.message.info('没有搜索到结果');
        } catch (error) {
          host.message.error(`搜索失败：${error?.message || error}`);
        } finally {
          loading.value = false;
        }
      }

      function doSearch() {
        return fetchPage(0, false, false);
      }

      function refreshSearch() {
        return fetchPage(0, false, true);
      }

      function goPage(target) {
        const next = Math.min(Math.max(1, target), totalPages.value) - 1;
        if (next === page.value && items.value.length) return;
        return fetchPage(next, false, false);
      }

      function postOne(item) {
        return host.api.post('/download/tasks/add_link', {
          site: item.site || '',
          enclosure: item.magnet,
          title: item.title || '',
          description: '',
          page_url: item.page_url || '',
          size: String(item.size || 0),
          seeders: String(item.seeders || 0),
          peers: String(item.peers || 0),
          uploadvolumefactor: String(item.upload_volume_factor ?? 1),
          downloadvolumefactor: String(item.download_volume_factor ?? 1),
          dl_dir: item.dl_dir,
          dl_setting: settingFor(item),
        });
      }

      async function submit(rows, confirmed) {
        const targets = (rows || []).filter((item) => item.magnet);
        if (!targets.length || submitting.value) return;
        if (!confirmed && targets.length > 3) {
          host.dialog.warning({
            title: '批量投递确认',
            content: `即将提交 ${targets.length} 个任务到下载器，确认继续？`,
            positiveText: '提交',
            negativeText: '取消',
            onPositiveClick: () => submit(rows, true),
          });
          return;
        }

        submitting.value = true;
        progress.done = 0;
        progress.total = targets.length;
        const queue = [...targets];
        let ok = 0;

        const worker = async () => {
          while (queue.length) {
            const item = queue.shift();
            if (!item.dl_dir) {
              host.message.warning(`${item.title}：该大类未配置目录`);
              dlState[item.key] = 'err';
              progress.done += 1;
              continue;
            }
            dlState[item.key] = 'pending';
            try {
              await postOne(item);
              dlState[item.key] = 'ok';
              ok += 1;
            } catch (error) {
              dlState[item.key] = 'err';
              host.message.error(`提交失败 ${item.title}：${error?.message || error}`);
            }
            progress.done += 1;
          }
        };

        try {
          await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () => worker()));
        } finally {
          submitting.value = false;
        }
        if (ok) {
          checkedKeys.value = checkedKeys.value.filter((key) => dlState[key] !== 'ok');
          host.message.success(`已提交 ${ok} 个任务，下载结果请看消息中心`);
        }
      }

      function rowByKey(key) {
        return items.value.find((item) => item.key === key);
      }

      async function openConfig() {
        cfgVisible.value = true;
        cfgLoading.value = true;
        try {
          const res = await host.api.get(CONFIG_URL);
          const saved = (res && res.config) || {};
          Object.keys(DEFAULTS).forEach((key) => {
            const value = saved[key];
            cfg[key] = value === undefined || value === null ? DEFAULTS[key] : value;
          });
          if (!Array.isArray(cfg.cats)) cfg.cats = DEFAULTS.cats;
          await loadSettingsList();
        } catch (error) {
          host.message.error(`读取配置失败：${error?.message || error}`);
        } finally {
          cfgLoading.value = false;
        }
      }

      async function saveConfig() {
        cfgSaving.value = true;
        try {
          await host.api.put(CONFIG_URL, { plugin_id: PLUGIN_ID, config: { ...cfg } });
          host.message.success('配置已保存');
          cfgVisible.value = false;
          await loadStatus();
          if (keyword.value.trim()) await refreshSearch();
        } catch (error) {
          host.message.error(`保存失败：${error?.message || error}`);
        } finally {
          cfgSaving.value = false;
        }
      }

      async function clearCache() {
        try {
          await host.api.post(`${API_BASE}/cache/clear`, {});
          host.message.success('缓存已清空');
          await loadStatus();
        } catch (error) {
          host.message.error(`清空失败：${error?.message || error}`);
        }
      }

      function toQbPath(path) {
        const local = String(cfg.local_prefix || '').replace(/\/+$/, '');
        const qb = String(cfg.qb_prefix || '').replace(/\/+$/, '');
        if (local && qb && path && path.startsWith(local)) return qb + path.slice(local.length);
        return path;
      }

      function openPicker(key, title) {
        picker.key = key;
        picker.title = title;
        picker.show = true;
      }

      const columns = [
        { type: 'selection' },
        { title: '标题', key: 'title', minWidth: 330, ellipsis: { tooltip: true } },
        { title: '站点', key: 'site', width: 128, ellipsis: { tooltip: true } },
        {
          title: '大类',
          key: 'cat',
          width: 92,
          render: (item) =>
            h(
              NTag,
              { size: 'small', type: item.cat === '6000' ? 'error' : 'default', bordered: false },
              { default: () => item.cat_label || item.cat },
            ),
        },
        {
          title: '大小',
          key: 'size',
          width: 88,
          render: (item) => h('span', { class: 'at-mono' }, formatSize(item.size)),
        },
        {
          title: '做种',
          key: 'seeders',
          width: 68,
          render: (item) => h('span', { class: 'at-mono' }, String(item.seeders || 0)),
        },
        {
          title: '促销',
          key: 'free',
          width: 74,
          render: (item) =>
            item.free
              ? h(NTag, { size: 'small', type: 'success', bordered: false }, { default: () => 'FREE' })
              : h('span', { class: 'at-dim', style: { opacity: 0.35 } }, '—'),
        },
        {
          title: '操作',
          key: 'action',
          width: 92,
          render: (item) => {
            const state = dlState[item.key];
            if (state === 'ok') {
              return h(NTag, { size: 'small', type: 'success', bordered: false }, { default: () => '已提交' });
            }
            return h(
              NButton,
              {
                size: 'tiny',
                type: 'primary',
                loading: state === 'pending',
                disabled: submitting.value,
                onClick: () => submit([item]),
              },
              { default: () => (state === 'err' ? '重试' : '下载') },
            );
          },
        },
      ];

      function renderConfig() {
        const sec = (title, body) => h('div', { class: 'at-sec' }, [h('h4', {}, title), body]);

        return h(
          NDrawer,
          {
            show: cfgVisible.value,
            width: 540,
            placement: 'right',
            'onUpdate:show': (value) => (cfgVisible.value = value),
          },
          {
            default: () =>
              h(
                NDrawerContent,
                { title: '（不太）全类型搜索 · 配置', closable: true, 'onUpdate:show': (v) => (cfgVisible.value = v) },
                {
                  default: () =>
                    h('div', { class: 'at-cfg' }, [
                      sec(
                        '连接',
                        h('div', { class: 'at-g2' }, [
                          field(
                            'Jackett 地址',
                            h(NInput, {
                              size: 'small',
                              value: cfg.jackett_url,
                              'onUpdate:value': (v) => (cfg.jackett_url = v),
                              placeholder: 'http://192.168.1.10:9117',
                            }),
                          ),
                          field(
                            'API Key',
                            h(NInput, {
                              size: 'small',
                              value: cfg.api_key,
                              'onUpdate:value': (v) => (cfg.api_key = v),
                              type: 'password',
                              showPasswordOn: 'click',
                              placeholder: 'Jackett Copy API Key',
                            }),
                          ),
                        ]),
                      ),
                      sec(
                        '大类与目录',
                        h('div', {}, [
                          field(
                            '启用大类',
                            h(NSelect, {
                              size: 'small',
                              value: cfg.cats,
                              'onUpdate:value': (v) => (cfg.cats = v),
                              multiple: true,
                              options: CAT_OPTIONS,
                              maxTagCount: 4,
                            }),
                          ),
                          h('div', { style: { height: '8px' } }),
                          ...CAT_ITEMS.map((item) =>
                            h('div', { class: 'at-dir' }, [
                              h('span', {}, [item.label, tip(DIR_HELP)]),
                              h(NInput, {
                                size: 'small',
                                class: 'at-path',
                                value: cfg[item.dirKey],
                                'onUpdate:value': (v) => (cfg[item.dirKey] = v),
                                placeholder: 'qB 侧绝对路径',
                              }),
                              h(NButton, { size: 'tiny', onClick: () => openPicker(item.dirKey, `选择 ${item.label} 目录`) }, {
                                default: () => '选择',
                              }),
                            ]),
                          ),
                          h('div', { class: 'at-g2', style: { marginTop: '8px' } }, [
                            field(
                              '路径前缀 · qB 侧',
                              h(NInput, {
                                size: 'small',
                                value: cfg.qb_prefix,
                                'onUpdate:value': (v) => (cfg.qb_prefix = v),
                                placeholder: '/downloads',
                              }),
                            ),
                            field(
                              '路径前缀 · 容器内',
                              h(NInput, {
                                size: 'small',
                                value: cfg.local_prefix,
                                'onUpdate:value': (v) => (cfg.local_prefix = v),
                                placeholder: '/media',
                              }),
                            ),
                          ]),
                        ]),
                      ),
                      sec(
                        '下载与缓存',
                        h('div', {}, [
                          h('div', { class: 'at-g2' }, [
                            field(
                              '默认下载设置',
                              h(NSelect, {
                                size: 'small',
                                value: String(cfg.download_setting || ''),
                                'onUpdate:value': (v) => (cfg.download_setting = v),
                                options: settingOptions.value,
                                placeholder: '选择下载设置',
                              }),
                            ),
                            field(
                              '大类专属设置',
                              h(NInput, {
                                size: 'small',
                                value: cfg.cat_setting_map,
                                'onUpdate:value': (v) => (cfg.cat_setting_map = v),
                                placeholder: '3000=5,7000=2',
                              }),
                            ),
                          ]),
                          h(
                            'div',
                            { class: 'at-hint' },
                            '格式：大类=下载设置ID，逗号分隔；留空则全部用上面的默认设置',
                          ),
                          h('div', { style: { height: '8px' } }),
                          h('div', { class: 'at-g3' }, [
                            field(
                              '缓存',
                              h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
                                h(NSwitch, {
                                  size: 'small',
                                  value: cfg.cache_enabled,
                                  'onUpdate:value': (v) => (cfg.cache_enabled = v),
                                }),
                                h('span', { class: 'at-meta' }, `${cacheStats.value.entries || 0} 条 / ${formatSize(cacheStats.value.bytes)}`),
                              ]),
                            ),
                            field(
                              '缓存上限（MB）',
                              h(NInputNumber, {
                                size: 'small',
                                value: cfg.cache_max_mb,
                                'onUpdate:value': (v) => (cfg.cache_max_mb = v || 5),
                                min: 1,
                                max: 200,
                              }),
                            ),
                            field(
                              '有效期（分钟）',
                              h(NInputNumber, {
                                size: 'small',
                                value: cfg.cache_ttl_min,
                                'onUpdate:value': (v) => (cfg.cache_ttl_min = v || 60),
                                min: 1,
                                max: 10080,
                              }),
                            ),
                          ]),
                          h('div', { style: { marginTop: '8px' } }, [
                            h(NButton, { size: 'tiny', onClick: clearCache }, { default: () => '清空缓存' }),
                          ]),
                        ]),
                      ),
                      sec(
                        '检索参数',
                        h('div', { class: 'at-g3' }, [
                          field(
                            '单站超时（秒）',
                            h(NInputNumber, {
                              size: 'small',
                              value: cfg.site_timeout,
                              'onUpdate:value': (v) => (cfg.site_timeout = v || 8),
                              min: 3,
                              max: 60,
                            }),
                          ),
                          field(
                            '并发站点数',
                            h(NInputNumber, {
                              size: 'small',
                              value: cfg.site_workers,
                              'onUpdate:value': (v) => (cfg.site_workers = v || 10),
                              min: 1,
                              max: 32,
                            }),
                          ),
                          field(
                            '单站上限',
                            h(NInputNumber, {
                              size: 'small',
                              value: cfg.per_site_limit,
                              'onUpdate:value': (v) => (cfg.per_site_limit = v || 100),
                              min: 10,
                              max: 100,
                            }),
                          ),
                        ]),
                      ),
                      h('div', { class: 'at-save' }, [
                        h(NButton, { type: 'primary', size: 'small', loading: cfgSaving.value, onClick: saveConfig }, {
                          default: () => '保存',
                        }),
                        h(NButton, { size: 'small', onClick: () => (cfgVisible.value = false) }, { default: () => '取消' }),
                        cfgLoading.value ? h('span', { class: 'at-meta' }, '加载中…') : null,
                      ]),
                    ]),
                },
              ),
          },
        );
      }

      onMounted(() => {
        syncTheme();
        try {
          const observer = new MutationObserver(() => syncTheme());
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
        } catch (error) {
          /* ignore */
        }
        return loadStatus();
      });

      return () => [
        h('div', { class: 'at-page', style: themeVars.value }, [
          h('div', { class: 'at-head' }, [
            h('div', { class: 'at-title' }, [
              h('b', {}, '（不太）全类型搜索'),
              h(
                'span',
                { class: 'at-dim' },
                `${catCount.value} 类 · ${status.value?.indexer_count || 0} 站（不含电影、剧集、番剧）`,
              ),
            ]),
            h('div', { class: 'at-chips' }, [
              h(
                'span',
                { class: `at-chip ${status.value?.jackett_ok ? 'ok' : 'err'}` },
                [h('i', { class: 'dot' }), status.value?.jackett_ok ? 'Jackett 在线' : 'Jackett 异常'],
              ),
              h('span', { class: 'at-chip mute' }, `缓存 ${cacheStats.value.enabled ? '开' : '关'} ${cacheStats.value.entries || 0} 条`),
              missingDirs.value.length
                ? h('span', { class: 'at-chip warn' }, `目录缺失 ${missingDirs.value.length}`)
                : null,
              h(NButton, { size: 'small', type: 'primary', ghost: true, onClick: openConfig }, { default: () => '配置' }),
            ]),
          ]),

          h('section', { class: 'at-card' }, [
            h('div', { class: 'at-filters' }, [
              field(
                '关键词',
                h(NInput, {
                  size: 'small',
                  value: keyword.value,
                  'onUpdate:value': (value) => (keyword.value = value),
                  placeholder: '输入关键词',
                  clearable: true,
                  onKeyup: (event) => {
                    if (event.key === 'Enter') doSearch();
                  },
                }),
              ),
              field(
                '大类',
                h(NSelect, {
                  size: 'small',
                  value: selectedCats.value,
                  'onUpdate:value': (value) => (selectedCats.value = value),
                  multiple: true,
                  options: catOptions.value,
                  placeholder: '默认全部',
                  maxTagCount: 2,
                  consistentMenuWidth: false,
                }),
              ),
              field(
                '站点',
                h(NSelect, {
                  size: 'small',
                  value: selectedSites.value,
                  'onUpdate:value': (value) => (selectedSites.value = value),
                  multiple: true,
                  filterable: true,
                  options: siteOptions.value,
                  placeholder: '默认全部站点',
                  maxTagCount: 1,
                  consistentMenuWidth: false,
                }),
              ),
              field(
                '下载设置',
                h(NSelect, {
                  size: 'small',
                  value: selectedSetting.value,
                  'onUpdate:value': (value) => (selectedSetting.value = value),
                  options: settingOptions.value,
                  placeholder: '选择下载设置',
                }),
              ),
              h('div', { class: 'at-switch' }, [
                h('label', {}, ['仅看免费', tip(HELP['仅看免费'])]),
                h('div', { class: 'at-switch-body' }, [
                  h(NSwitch, {
                    size: 'small',
                    value: freeOnly.value,
                    'onUpdate:value': (value) => (freeOnly.value = value),
                  }),
                ]),
              ]),
            ]),
            h('div', { class: 'at-actbar' }, [
              h(NButton, { type: 'primary', size: 'small', loading: loading.value, disabled: submitting.value, onClick: doSearch }, {
                default: () => '搜索',
              }),
              h(NButton, { size: 'small', disabled: loading.value || submitting.value, onClick: refreshSearch }, {
                default: () => '刷新',
              }),
              h(
                NButton,
                {
                  size: 'small',
                  secondary: true,
                  disabled: !checkedKeys.value.length || submitting.value,
                  onClick: () => submit(checkedKeys.value.map(rowByKey).filter(Boolean)),
                },
                { default: () => `下载选中 ${checkedKeys.value.length || ''}`.trim() },
              ),
              h('span', { class: 'at-spacer' }),
              errors.value.length
                ? h('span', { class: 'at-chip warn', style: { cursor: 'help' } }, [
                    h('i', { class: 'dot' }),
                    `${errors.value.length} 站失败`,
                    tip(errors.value.join('；')),
                  ])
                : null,
              submitting.value
                ? h('span', { class: 'at-meta' }, `提交中 ${progress.done}/${progress.total}`)
                : null,
            ]),
          ]),

          h('section', { class: 'at-card' }, [
            h('div', { class: 'at-resbar' }, [
              h(
                'span',
                { class: 'at-meta' },
                totalAll.value
                  ? `第 ${page.value + 1} / ${totalPages.value} 页 · 共 ${totalAll.value} 条 · ${elapsed.value}s`
                  : searched.value
                    ? `无匹配结果 · ${elapsed.value}s`
                    : '尚未搜索',
              ),
              filtered.value && totalAll.value
                ? h('span', { class: 'at-chip mute' }, `过滤 ${filtered.value}`)
                : null,
              !totalAll.value && filtered.value
                ? h('span', { class: 'at-chip warn', style: { cursor: 'help' } }, [
                    h('i', { class: 'dot' }),
                    `已过滤 ${filtered.value} 条噪声`,
                    tip('这些站点不支持中文检索，会把"周杰伦"当成空条件返回默认列表，插件按标题关键词把它们全部滤掉了'),
                  ])
                : null,
              cacheHit.value ? h('span', { class: 'at-chip ok' }, '缓存命中') : null,
            ]),
            h('div', { class: 'at-tbl' }, [
              h(NDataTable, {
                columns,
                data: items.value,
                loading: loading.value,
                rowKey: (item) => item.key,
                checkedRowKeys: checkedKeys.value,
                'onUpdate:checked-row-keys': (keys) => (checkedKeys.value = keys),
                pagination: false,
                size: 'small',
                maxHeight: 470,
                scrollX: 860,
                empty: emptyText.value,
              }),
            ]),
            totalAll.value > PAGE_SIZE
              ? h('div', { class: 'at-pager' }, [
                  h(
                    'button',
                    {
                      class: 'at-pg',
                      disabled: page.value === 0 || loading.value,
                      onClick: () => goPage(page.value),
                    },
                    '‹ 上一页',
                  ),
                  ...pageItems(page.value + 1, totalPages.value).map((item) =>
                    item === '…'
                      ? h('span', { class: 'at-pg-gap' }, '…')
                      : h(
                          'button',
                          {
                            class: `at-pg${item === page.value + 1 ? ' active' : ''}`,
                            disabled: loading.value,
                            onClick: () => goPage(item),
                          },
                          String(item),
                        ),
                  ),
                  h(
                    'button',
                    {
                      class: 'at-pg',
                      disabled: page.value + 1 >= totalPages.value || loading.value,
                      onClick: () => goPage(page.value + 2),
                    },
                    '下一页 ›',
                  ),
                ])
              : null,
          ]),
        ]),
        renderConfig(),
        h(host.PathPickerModal, {
          show: picker.show,
          title: picker.title,
          initialPath: cfg[picker.key] || '',
          'onUpdate:show': (value) => (picker.show = value),
          onConfirm: (path) => {
            if (picker.key) cfg[picker.key] = toQbPath(String(path || ''));
            picker.show = false;
          },
        }),
      ];
    },
  };

  return { SearchPage };
}
