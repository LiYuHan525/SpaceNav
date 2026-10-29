# SpaceNav S14 — 中文拼音与首字母智能搜索

日期：2026-10-29。已完成搜索扩展和隔离验收，不修改页面布局、持久化模型、迁移、权限或 WebDAV 协议。

## 依赖与实际 API

新增唯一依赖 `pinyin-pro@3.29.5`（MIT，package / lockfile 固定版本）。开发前 npm ls 确认未有拼音库，npm registry 查询版本及发布体积，检查安装包实际 types / ESM API。

来源：[官方 pinyin API](https://pinyin-pro.cn/use/pinyin.html)、[项目源码](https://github.com/zh-lx/pinyin-pro)。实际调用 `pinyin(完整名称, { type: 'all', toneType: 'none', nonZh: 'consecutive', v: true })`。整句转换一次，从同一 token 的拼音生成首字母，不逐字符分别查询，也不生成多音组合。纯英文名称不调用转换器。词典和运行代码打包在扩展本地，不请求在线服务，不发送名称。

重庆、长沙、厦门、长乐均由固定库版本直接产生正确常用地名读音，无新增纠错表。专有名词、人名和少见多音词依赖库词组识别能力，不保证所有语境完全正确。

## 内存索引与生命周期

新增 `pinyinIndex.ts`，索引条目仅有 `sourceName`、`normalizedName`、`fullPinyin`、`initials`、`syllableOffsets`。Map 键为 JSON 编码的 `[spaceId, bookmarkId]`，避免同 ID 跨 Space 串用。条目不持有 Bookmark 或旧所属目录。

App 在独立 `useMemo([bookmarks])` 中生成 Map，复用上一 Map 内同键、同名称的条目。新建和改名才转换；删除项从新 Map 淘汰；URL、顺序等变更即使产生新书签对象也复用名称条目。单次更新扫描 O(N)，不是重算全部拼音；不使用无限增长的模块全局缓存。

查询结果继续由原 `searchBookmarks` 计算，单独依赖 query / scope / spaceId / folderId / tags / 当前索引。移动后范围按当前 Bookmark 筛选；改名、删除和 WebDAV 订阅导致书签数组更新时索引随之更新。Tag 更新重算原匹配，不做 Tag 拼音转换。

索引不进入 Bookmark、NavData、chrome.storage.local、IndexedDB 或同步 JSON。没有建立第二套搜索状态、持久化或同步流程。旧调用不传 index 时仍可搜索；主界面每次输入明确复用已有 index，不走临时构建。

## 规范化、边界和匹配

- 原名称仍按现有小写文本做完全 / 前缀 / 任意位置连续包含匹配，不降低中文原文优先级。
- 拼音与首字母小写化，拼接空白、下划线、常见连字符 / 破折号和撇号分隔；英文和数字整段保留。`成都 EMQX → chengduemqx / cdemqx`，`新疆阿克苏 K8S → xinjiangakesuk8s / xjaksk8s`。
- 每个中文音节或连续非中文 token 的起点存入 `syllableOffsets`。全拼先检查完全 / 前缀，再检查音节起点的连续子串。结束位置无需音节完整，所以 chu、chux、bianj 可逐步命中；ianjian、iangmu 不从音节中间起搜。
- 首字母使用字符串完全 / 前缀 / 连续包含，bj、bjxm、xm 可命中珠海边检项目；zjxm 不因跳过字符而命中。
- 不做音调匹配、跳跃首字母、拼写纠错或全 Space 搜索。`v: true` 使用 lv 等无声调键表示 ü。
- 非中文 token 的内部仍可按原始名称子串搜索；与中文拼音组合时以该连续 token 起点作为边界。不额外穷举英文 token 内部所有组合。

## 相关性与原有行为

原 `getBookmarkMatchPriority` 的 1～6 兼容接口保留。`searchBookmarks` 在原名称和 URL 之间插入新排名：

| 内部排名 | 命中方式 |
| --- | --- |
| 1 / 2 / 3 | 原名称完全 / 前缀 / 包含 |
| 4 / 5 / 6 | 全拼完全 / 前缀 / 音节边界包含 |
| 7 / 8 / 9 | 首字母完全 / 前缀 / 连续包含 |
| 10 / 11 | URL / Tag，保留原 URL 优先于 Tag 的语义 |

每个书签仅计算一个最佳排名并返回一次，相同排名按输入序号稳定排序；不排序原数组或写入真实 order。自动化覆盖十一层实际完整搜索排序，浏览器确认 cx 的楚雄平台、bj 的珠海边检项目先于 URL 对照项。

`resolveDirectUrl`、`resolveEnterAction` 及键盘处理函数未修改。网址识别与匹配解耦；没有显式选择时 chuxiong 回到原默认引擎行为，不当作网址。显式选择、Alt+Enter、Ctrl+K、/、IME 保护和查询改动清除选择继续使用原实现。

## 自动化验收

`npm test`：**337/337 通过**，0 失败、0 跳过（原 313 + 新增 24 个测试）。

- `pinyin-examples.test.mjs`：用户规定的全部核心名称、地名、混合文本共 56 个正例断言；音节中间与跳跃首字母负例；十一层排名与原数组不变。
- `pinyin-search.test.mjs`：词组读音、项目已有名称、稳定顺序与去重、Folder / Space / Tag 范围、增删改移动、跨 Space 同 ID、smartMerge 远端改名及无持久化索引、输入不可变。
- `pinyin-index-cache.test.mjs`：实际源码在依赖边界统计转换次数，100 条首次转换 100 次；连续查询零次转换，重排 / 改 URL 零次，单条改名增加一次，删除不增加转换并移除缓存。
- 原 URL / Enter / Alt+Enter / IME、标签、分组、排序、存储、WebDAV、主题壁纸等现有回归全部继续通过。

## 性能测量

实际 Windows 本地 Node v24.22.1 运行编译后的真实索引 / searchBookmarks。100 / 500 / 1000 / 3000 条使用八种中文 / 中英名称加编号；单次查询 bj 做 50 次热查询；连续输入 15 个不同查询；修改一个名称后重建并统计条目复用。排序时间单独截取真实搜索中的 Array.sort（查询“平台”，50 次）；仅独立基准进程临时计时，生产代码无计时或全局 monkey patch。

单位 ms：

| 书签 | 首次构建 | 查询中位 | 查询最大 | 连输15次总计 | 改一个名称 | 实际排序中位 | 复用条目 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 | 9.741 | 0.051 | 0.399 | 1.003 | 0.106 | 0.0008 | 99 |
| 500 | 8.698 | 0.159 | 0.354 | 2.585 | 0.172 | 0.0026 | 499 |
| 1000 | 11.569 | 0.318 | 0.749 | 4.867 | 0.202 | 0.0049 | 999 |
| 3000 | 33.820 | 0.998 | 1.654 | 15.317 | 0.505 | 0.0142 | 2999 |

同一进程依次测试，首轮含冷路径与 JIT，后续有热身，所以规模与耗时不必严格单调。这是业务函数测量，不包含 DOM 渲染、Chrome 冷启动、GPU 或网络，不能据此声称首屏打开时间完全不变。

结果见 [performance.json](../qa/s14/performance.json)。复测：先 `npm test` 生成 .test-build，再 `node qa/s14/benchmark.mjs`；复测会更新测量 JSON。

### 构建体积

| 主 JS | 修改前 | 修改后 | 增量 |
| --- | --- | --- | --- |
| 原始字节 | 322847 | 627233 | +304386 |
| gzip 字节 | 98769 | 240029 | +141260 |

npm 包解压体积 950223 bytes 包含 ESM / CJS / types，不等同于生产增量；Vite 仅打包一次使用到的 ESM 词典。CSS 未改。

已评估按需加载：当前选择一次性同步加载，确保首次查询的匹配和原键盘导航时序不需引入异步加载状态；实测 3000 条构建约 34ms，查询约 1ms。代价是首屏 JS 增大，Vite 提示主 chunk >500kB；本轮保留真实警告，没有抬高阈值隐藏它，也不宣称完全没有初始化成本。未为理论优化引入 Worker、WASM 或复杂异步缓存。

## 隔离浏览器验证

使用 ego-browser 复用 Space2（ID 1），新建本轮 p1 / p2，仅操作独立 origin `http://127.0.0.1:4314` 的合成书签与标签。未操作用户原插件标签、正式书签或生产 WebDAV。结束时已关闭两个验收标签，原用户标签保留。

- 15 个查询实测：楚雄 / chuxiong / cx、边检 / bianjian / bj、阿克苏 / akesu / aks、cdemqx、cq / cs / xm / cl、中文 Tag。中间首字母和折叠 Group 正常，结果无重复且不泄漏隔离 Space。
- 当前 Folder 搜索 bj 仅返回珠海项目，cd 无跨文件夹结果；原 Space 范围保留对应结果。
- ArrowDown 选中后更改查询，aria-selected 清零；重新选中 aks 按 Enter 在当前标签导航到合成本地书签 URL。
- 用真实 smartMerge / extractSyncPayload 计算合成远端改名，通过第二个隔离页面写入触发真实 storage 事件，主页面旧拼音失效、新拼音即时生效；随后删除也移除结果。**未连接真实 WebDAV 服务器**，这证明合并 / 订阅 / 索引链路，不代表跨设备服务器验收。
- 显式 URL 输入 Enter 保持本地直达；Ctrl+K、/ 正常。Enter 搜索 chuxiong 及已选中书签后的 Alt+Enter 分别生成预期引擎 URL，仅拦截 window.open 边界，无向外部引擎发送测试查询。
- 合成 isComposing KeyboardEvent 执行实际监听器，未导航或拦截候选输入。不是操作系统 IME 候选面板验收。
- 连续查询 / 按键验证阶段记录导航存储写入=0、页面 fetch=0，索引没有触发保存或同步。

截图：[cx](../qa/s14/search-cx-1440.png)、[bj](../qa/s14/search-bj-1440.png)、[aks](../qa/s14/search-aks-1440.png)，均为 1440×900 CSS 视口。人工检查 bj 图；其他两张保存为证据。浏览器结果 JSON 同目录。

## 修改文件

- `package.json` / `package-lock.json`：唯一新增依赖及锁版本。
- `src/pinyinIndex.ts`：轻量内存索引与拼音匹配。
- `src/search.ts`：在原匹配链路中插入评分，保留原匹配 API。
- `src/App.tsx`：独立按书签变化维护索引，传入现有 searchBookmarks。
- `tests/pinyin-examples.test.mjs`、`tests/pinyin-search.test.mjs`、`tests/pinyin-index-cache.test.mjs`：回归测试。
- `qa/s14/`：基准脚本 / 数据、隔离浏览器结果及截图。
- `docs/PINYIN_SEARCH_S14.md`：本报告。

未修改 Bookmark / Space / Folder / Group 类型、迁移、持久化、WebDAV 源码、主题壁纸、CSS、拖拽、右键菜单或导航策略。用户原有 `qa/s1123/test-lock.mjs` 不纳入本阶段提交。

## 最终检查与限制

- npm test、npm run typecheck、npm run build、npm run verify:build、git diff --check：通过。
- 构建警告：JS 单 chunk >500kB（上文已量化）。
- 多音专有名词不能保证全语境准确；不支持跳跃首字母 / 音调 / 拼写纠错。
- 未进行真实 WebDAV 双设备、OS 级 IME、Google / Bing 实际联网结果或重新加载正式 Chrome 插件的实测；MV3 做静态产物验证，浏览器为隔离 Chromium/Vite preview。

本轮仅完成 S14。
