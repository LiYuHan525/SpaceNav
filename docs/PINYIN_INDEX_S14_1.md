# SpaceNav S14.1 — 拼音索引本地持久化与按需加载

日期：2026-10-29。S14 搜索匹配与排名保持不变，索引改为独立本地派生缓存，完成持久化、按需加载、竞态和损坏恢复验证。

## 1. 存储结构与算法版本

Chrome 扩展使用 `chrome.storage.local` 的独立 Key：`spacenav:pinyin-index`。预览环境沿用项目现有 localStorage fallback，正式扩展使用原生 API；不使用 IndexedDB 搜索数据库。

```ts
{
  version: 1,
  entries: {
    '["spaceId","bookmarkId"]': {
      sourceName, normalizedName, fullPinyin, initials, syllableOffsets,
      integrity
    }
  }
}
```

复合 Key 绑定 Space + Bookmark ID；不修改实际 ID、排序或 NavData。`version=1` 绑定 S14 规范化、音节算法及固定 `pinyin-pro@3.29.5`，未来算法 / 读音规则变化应同步升版。integrity 是包含版本、身份和各字段的轻量 FNV-1a 损坏校验，**不是安全签名**。

复用前检查版本、复合身份、sourceName 精确一致、normalizedName 等于现名称小写、字符串类型和长度、规范化格式、偏移整数 / 范围 / 严格递增 / 首位 0，以及校验值。0 偏移保留。类型合法但内容被改的字符串也可通过校验值发现。损坏项不进入搜索。

索引没有 updatedAt；名称是否变化不依赖业务时间戳。完整缓存可读时只读一次缓存，不转换、不动态导入、不保存索引；原项目 Nav 初始化事务保持原样。

## 2. 动态加载和查询隔离

- `pinyinIndex.ts` 只保留类型、键 / 规范化和原匹配逻辑，不静态导入 pinyin-pro。
- `pinyinGenerator.ts` 将名称转换与查询分离，缺少中文条目时才调用 `import('pinyin-pro')`。同页 Promise / 已加载模块复用；失败清除 rejected Promise，允许后续显式维护重试。
- 只有缓存维护能要求生成；纯英文索引无需加载词典。转换仍为一次完整词组 API，全拼与首字母来源不变。
- `searchBookmarks` 只读已传入的内存 Map；未传 / 缺项时保留原文、URL 和 Tag 搜索，不隐式建索引，不 I/O、不生成任务。
- 生成完成后的内存更新自动反映到现有搜索浮层；新增结果改变位置时清除过时的显式选择，防止原先选中的引擎位置变成其他书签。无新 UI 或模式开关。

最终 HTML 只引用主 JS；词典在独立扩展本地 chunk。没有 CDN、远端执行代码或新权限。

## 3. 初始化与增量维护

`usePinyinIndex` 在 Nav ready 后异步读取缓存；不阻塞书签先显示。有效部分先交给搜索，后台补缺项。名称新增 / 实际改名生成对应项；URL、Tag、排序或切换目录不改变名称，不生成拼音。删除项从内存和下一份持久化缓存淘汰。

完整缓存路径没有生成操作。缺失 / 版本不兼容 / 单项损坏时，仅生成受影响项。WebDAV 新增 / 改名应用到现有导航状态后，由同一书签变化订阅维护，无第二套同步索引机制。

失败行为：

- 缓存读取失败不当作空缓存写回，保留已读内存状态。
- 字典加载失败时保留有效部分，英文缺项仍可生成；部分条目失败时已成功项可保存。
- 写入失败不影响原始书签，已生成的内存结果仍可用。
- 后续 focus / online / 书签变化 / 外部缓存变化继续修复；无持续轮询或无限定时重试。hook 合并运行中事件，卸载后停止状态更新并移除监听器。

## 4. 多标签页事务保护

在原 storage.ts 增加短只读 `withNavigationSnapshot` 回调，复用 `spacenav:navigation-data` Web Lock 和现有 fallbackQueue。

1. 读取缓存、检查缺失项。
2. **锁外**动态加载词典、生成候选。
3. 锁内重读最新 Nav + 最新缓存。
4. 保留另一标签已保存且仍有效的条目。
5. 候选必须与当前身份、当前 sourceName 一致才可补入；旧 A/B 结果不覆盖 C，也不恢复被删项。
6. 清理无效项，只写独立缓存 Key；无变化不写。

锁内无网络、词典导入或拼音转换，也不嵌套 loadNavigation / transactNavigation。缓存短 I/O 与导航编辑共享序列；生成不持锁。

**Chrome 字段顺序修复**：Chrome 可重排对象字段，不能用整对象 JSON 字符串直接判断变化。最终版本逐字段及 offset 数组比较，避免长期加载失败的部分缓存反复写入、自触发 storage 事件。记录顺序不受书签拖拽排序影响。

`chrome.storage.onChanged` 仅监听缓存 Key；原 subscribeNavigation 只监听 spaceNavData，因此缓存保存不会触发导航订阅 / 自动 WebDAV 内容签名更新。完整缓存 restore 的快速路径也不因属性顺序不同而重写。

## 5. WebDAV 和原数据隔离

NavData、Bookmark、preferences 和迁移结构未新增索引字段。缓存不进入 extractSyncPayload、smartMerge 的远端 JSON、PUT、备份或壁纸资源；不修改 Nav 的 updatedAt。

自动化执行真实 `smartMerge → transactNavigation → refreshPinyinIndex → searchBookmarks`，验证远端改名、新增后新拼音生效，旧拼音失效，维护前后 Nav JSON 完全一致，最后一次写入仅有缓存 Key。未运行本轮真实 WebDAV 服务器双设备网络集成；现有全部同步回归继续通过，协议源码未修改。

## 6. 自动化测试与构建

- `npm test`：**357/357 通过**，0 失败、0 跳过（原 342 + 新增 15）。
- `npm run typecheck`：通过。
- `npm run build`：通过，87 modules，无此前 >500KB 单 chunk 警告。
- `npm run verify:build`：通过，MV3、storage / favicon 权限与 CSP 保持原值。
- `git diff --check`：通过。

新增：

- `pinyin-persistence.test.mjs`（9）：真实现有事务锁 + 模拟 Chrome API，覆盖首次 / 完整缓存、字段和版本、删除 / 多 Space 同 ID、读写失败、Nav / WebDAV 隔离、并发合并、延迟 A→B→C、Chrome 字段重排和部分失败零重写。
- `pinyin-lazy.test.mjs`（5）：真实源码在模块边界计数，验证按需导入、同页复用、失败后重试、查询无生成 / I/O、降级英文缓存、异步结果选择安全。
- `pinyin-webdav-cache.test.mjs`（1）：实际同步合并与本地缓存完整链路。

原 S14 测试仅调整显式初始化和转换模块导入位置，保留全部 56 个正例、边界负例、十一层排序、URL / Tag / scope / IME / Enter 等断言。转换 helper 需要显式 await loadPinyinModule；查询从不调用它。

## 7. 体积与性能

### 构建 JS

| 产物 | S14 基线 | S14.1 最终 |
| --- | --- | --- |
| 主 JS 原始 bytes | 627233 | 328942 |
| 主 JS gzip bytes | 240029 | 101122 |
| 按需词典 chunk 原始 / gzip | 主包内 | 313775 / 143085 |

主入口 gzip 减少 138907 bytes，约 57.9%。首次迁移仍需要额外词典代码；这属于延后加载，不是删除字典成本。最终主入口 index-BF3KQd9m.js，词典 index-DGLEpTeg.js。

### 实际业务函数基准

Windows / Node v24.22.1，真实编译后的维护、校验、存储事务和查询逻辑；Chrome get/set 边界以内存对象克隆模拟。每种场景使用全新 generator 实例统计 import / 转换，词典真实 Node 导入时间单列约 22ms，不计入每行生成时间。不是原生 IPC 或浏览器首屏基准。

ms：

| 书签 | 首次迁移 | 完整缓存恢复 | 坏一项修复 | 改一名总维护 | 新增一项总维护 | 热查询中位 | 连输15次总计 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 | 13.362 | 0.729 | 1.882 | 1.181 | 1.097 | 0.042 | 0.674 |
| 500 | 10.509 | 1.216 | 4.508 | 4.505 | 4.125 | 0.231 | 2.520 |
| 1000 | 14.147 | 2.300 | 8.479 | 7.712 | 8.134 | 0.323 | 4.920 |
| 3000 | 47.520 | 9.998 | 25.476 | 22.970 | 24.552 | 0.991 | 15.385 |

各规模：首次 N 次转换 / 1 次 import；完整缓存 0 转换 / 0 import / 1 次读 / 0 次写；坏一项、改单名、新增各只转换 1 次；连续搜索存储读写均为 0。热查询采样 50 次，同进程 JIT / 热身导致数据不必严格单调，单次迁移 / 修改是点测值，不是 P95。

3000 条缓存约 628385 bytes。完整恢复约 10ms，对比 S14 纯内存全建约 34ms，正常路径还免去加载 / 解析词典。单个改名的拼音转换约 0.05ms，但整份缓存读改写 / 校验 / 序列化总计约 23ms，不能把它与 S14 的纯内存单项更新 0.5ms 当作相同口径。首次迁移约 48ms，含持久化维护成本，允许首次异步执行。

[performance.json](../qa/s141/performance.json)、[benchmark.mjs](../qa/s141/benchmark.mjs)。复测先 npm test，再 node qa/s141/benchmark.mjs；脚本仅用模拟存储，更新自己的测量 JSON。

### 真实扩展新标签页测量

原生 chrome.storage.local、真实 Web Locks / storage.onChanged，测试缓存预先保存于独立前缀。新 Page / 新 JS 模块上下文，不是清空浏览器文件缓存或重启 Chrome 进程。当前目录保持无卡片，以隔离启动成本；首次 bj 查询实际渲染对应结果。

| 书签 | 数据按钮 DOM ready(ms) | 原生缓存读(ms) | 首次查询渲染(ms) | 实际结果 | 词典解析 |
| --- | --- | --- | --- | --- | --- |
| 100 | 77.8 | 31.5 | 2.6 | 13 | 0 |
| 500 | 82.8 | 33.4 | 4.5 | 63 | 0 |
| 1000 | 93.6 | 10.5 | 6.5 | 125 | 0 |
| 3000 | 142.0 | 19.0 | 10.5 | 375 | 0 |

数据 ready 由页内 MutationObserver 标记，先于异步缓存完成；不是由自动化工具往返耗时冒充启动时间。查询在内存恢复后由原 input setter + input 事件执行真实 React 链路。读取 / 调度点测值受浏览器调度影响，不保证数量单调；未给出 OS / Chrome 进程冷启动结论。

[native-performance.json](../qa/s141/native-performance.json) 记录读取前后计数、真实脚本解析证据和测试 Key 清理结果。所有规模查询无额外缓存写入，完整路径无词典脚本解析。

## 8. 浏览器与真实存储验证

复用 ego Space2（ID 1），不操作 work / Space1。预览用独立 4315 origin；原生扩展验证在新建 Page 的 JS 边界将所有 Chrome 存储 Key 映射到 `__spacenav_s141_20261029_qa17__...` 私有前缀，原生产键不读写。Nav 和缓存都是合成数据，无生产 WebDAV 配置。

- 首次旧数据生成并保存 3 条，楚雄 / cx、珠海 / bj、新疆阿克苏 / aks 正常。
- 关闭再创建新标签页，已有缓存直接恢复，主 JS 之外没有词典请求。
- 原生不同标签页同时修改不同书签，缓存并集保留；快速改名最终仅保留“重庆丙”，另一条“长沙边检”保留。
- 最终版本 CDP Network + Debugger 对照：完整缓存只解析主 JS；缓存缺失才请求 / 解析词典一次。扩展 Resource Timing 为空时没有把空列表当作充分证据，另用真实脚本解析事件验证。
- 单项 offset 损坏后后台修复一次，旧 Nav JSON 不变，修复后缓存等于原有效缓存；新增结果清除旧位置选择。
- 最终原生失败场景阻断本地词典请求，保留 2 个有效条目，中文原文仍可搜；本次观察到 4 次被阻断的加载（含原生焦点及两次显式 focus 唤醒），缓存写入 **0**、Nav 不变，没有缓存写事件自触发循环。
- 所有测试页面均关闭，原用户标签保留。最终加载 / 规模 / 失败验证精确删除测试前缀下已知 Key，确认 cleanupRemaining=[]；没有调用 profile clear 或清空原始书签。

分阶段记录：初轮并发 / 关闭重开 / 预览修复是在 index-BN7HU9BZ.js；最终 index-BF3KQd9m.js 补字段顺序等价比较后，已重测原生完整 / 缺失加载、四规模和失败路径，最终自动化并发测试全部通过。并发锁与候选合并规则未改变。

证据：[native-results.json](../qa/s141/native-results.json)、[native-load-proof.json](../qa/s141/native-load-proof.json)、[native-failure.json](../qa/s141/native-failure.json)、[repair-ui-results.json](../qa/s141/repair-ui-results.json)。隔离适配器仅在 qa 下，不进入扩展产物。

## 9. 修改文件

- src/pinyinIndex.ts：纯内存匹配与类型。
- src/pinyinGenerator.ts：独立生成、延后加载和 Promise 复用。
- src/pinyinIndexStorage.ts：独立 Key、版本 / 校验、增量生成、事务合并、订阅。
- src/usePinyinIndex.ts：异步恢复和维护生命周期。
- src/search.ts / src/App.tsx：只查询内存，防止异步结果的过时选择。
- src/storage.ts：复用原 Web Lock 的短只读快照入口。
- tsconfig.test.json：纳入新缓存 / hook 编译。
- tests/pinyin-persistence.test.mjs、tests/pinyin-lazy.test.mjs、tests/pinyin-webdav-cache.test.mjs：新增测试。
- tests/pinyin-search.test.mjs、tests/pinyin-examples.test.mjs、tests/pinyin-index-cache.test.mjs：原断言的显式模块初始化适配。
- qa/s14/benchmark.mjs：旧基准导入位置兼容，旧测量结果保持不变。
- qa/s141/：本轮基准与真实扩展隔离验证记录。
- docs/PINYIN_INDEX_S14_1.md：本报告。

无依赖 / 权限变更，不改 Bookmark / NavData / WebDAV 协议、布局、主题壁纸或排序规则。原有未跟踪 qa/s1123/test-lock.mjs 不纳入提交。

## 10. 已知边界

1. 首次迁移 / 单项缓存失效仍需解析一次本地字典；缓存读取失败时先降级为原文 / URL / Tag，缓存可用部分保留，后续自动唤醒修复。
2. 单 Key 持久化意味着单项变化也要提交最新完整缓存；已保证安全读改写，但不把约 628KB 的 3000 项写入成本描述成零成本。
3. Web Locks 目标 Chrome 已实测；缺少 Web Locks 的非目标环境沿用现有单上下文 fallback，未验证其跨标签页原子性。
4. 未重启整个 Chrome 进程或实际断电恢复；已关闭并新建标签页，真实持久化和零词典加载通过。
5. 未连接真实 WebDAV 服务器重做本轮跨设备网络测试；实际合并 / 本地维护链路和原同步回归通过。

本轮仅实现 S14.1。
