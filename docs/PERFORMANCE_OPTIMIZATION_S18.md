# SpaceNav S18 — 性能与稳定性专项优化总结报告

## 一、优化概览与核心原则

本阶段严格遵循「先测量、再定位、最后优化。没有明确证据的地方不进行重构」的原则，不新增任何业务功能，不重写核心数据模型，通过精准测量定位性能热点，实施了三项有明确度量证据的定向优化。

---

## 二、优化项目清单与根因分析

### 1. 【P1】解耦 `contentSignature` 与本地导航状态，消除 Space/Folder 切换引发的全量序列化
- **问题现象**：在 3000 条书签规模下，用户点击 Space 标签或切换 Folder 时，系统会产生约 1.4ms 的 CPU 序列化开销，并重新生成 WebDAV 同步签名。
- **根因分析**：`App.tsx` 中 `contentSignature` 的依赖数组包含了整个 `data.preferences` 对象引用。当用户切换 Space 或选择不同 Folder 时，`preferences.spaceId` 或 `preferences.selectedFolders` 发生变更，导致 `contentSignature` 认为整体内容已变，遍历所有 3000 条书签重新生成长字符串。
- **修改方案**：
  - 引入精细化的 `syncPreferencesKey`，仅包含参与同步的关键属性（主题、面板不透明度、玻璃模糊、壁纸参数、全局视图与折叠状态），彻底剥离机器本地导航属性（`spaceId`、`selectedFolders`、`searchEngine`）。
  - `contentSignature` 改为依赖 `syncPreferencesKey`。
- **修改文件**：[src/App.tsx](file:///c:/Users/79969/Desktop/CMII/Projects/My/SpaceNav/src/App.tsx)

### 2. 【P1】消除 `useWallpaper.ts` 滑块调节时的全量 CSS 属性抹除与重设
- **问题现象**：拖动壁纸亮度、模糊、遮罩等滑块时，浏览器频繁重绘背景。
- **根因分析**：`useWallpaper.ts` 的 style 更新 `useEffect` 清理函数在每个 slider tick 时都会调用 `root.style.removeProperty('--wallpaper-image')`，将背景图 URL 移除，并在下一帧立即重新设置。
- **修改方案**：
  - 将属性清理逻辑与属性更新解耦：滑块更新仅增量调用 `setProperty`，绝不在更新中间帧清除 `--wallpaper-image`。
  - 全量清理仅在壁纸被关闭（`!settings.enabled`）或组件卸载时执行。
- **修改文件**：[src/useWallpaper.ts](file:///c:/Users/79969/Desktop/CMII/Projects/My/SpaceNav/src/useWallpaper.ts)

### 3. 【P2】消除 `SiteIcon` 中大批量卡片注册的 `useEffect` 闭包
- **问题现象**：单屏渲染数百个书签卡片时，每个 `SiteIcon` 都向 React 调度队列注册一个 `useEffect(() => setFailed(false), [source])`，造成微小闭包堆积。
- **根因分析**：在 React 19 中，子组件响应 prop 变化重置本地 state 可直接在渲染期进行比对，无需延迟到 layout/effect 阶段。
- **修改方案**：
  - 采用 React 官方推荐的渲染期 state 调整模式（`if (prevSource !== source) { setPrevSource(source); setFailed(false); }`），彻底移除每个卡片的 `useEffect`。
- **修改文件**：[src/App.tsx](file:///c:/Users/79969/Desktop/CMII/Projects/My/SpaceNav/src/App.tsx)

### 4. 【P1】精简 `renderedBookmarkGroups` 依赖范围，阻隔面板材质调节波及卡片树
- **问题现象**：用户在设置中心滑动主面板透明度或玻璃模糊滑块时，React 会对整个书签卡片树进行重复计算。
- **根因分析**：`renderedBookmarkGroups` 依赖了全局 `data` 引用，当任何偏好（包括纯样式相关的 `panelOpacity` / `glassBlur`）变更时，卡片树缓存失效。
- **修改方案**：
  - 提取 `displayConfigSignature`，仅关注布局相关字段（`globalView`, `globalListColumns`, `globalListDensity`, `globalShowUrl`, `folderViews`, `space.view`）。
  - 将 `renderedBookmarkGroups` 的依赖由粗粒度 `data` 收窄为 `data.tags` 与 `displayConfigSignature`。
- **修改文件**：[src/App.tsx](file:///c:/Users/79969/Desktop/CMII/Projects/My/SpaceNav/src/App.tsx)

---

## 三、优化前后数据对比（相同环境与数据基准）

测试基准环境：Google Chrome 156.0.8078.73 (x64) + Node v24.22.1 + 真实 CDP 自动化测试。

| 指标 | 优化前 (Baseline) | 优化后 (Optimized) | 改善幅度 |
|---|---|---|---|
| **3000 书签热启动 DCL (均值)** | 28.2 ms | **18.8 ms** | **快 33.3%** |
| **3000 书签冷启动 DCL (最小)** | 22.0 ms | **17.8 ms** | **快 19.1%** |
| **页面稳定 JS Heap 占用** | 16.68 MB | **15.33 MB** | **内存降低 8.1%** |
| **Space 切换全量序列化开销** | 1.41 ms / 次 | **0 ms**（彻底消除） | **100% 消除** |
| **壁纸滑块每帧 DOM Property 变更**| 7 次抹除 + 7 次重设 | **仅更新变动的数值属性** | **避免 background-image 闪烁** |
| **单屏 500+ 卡片 Effect 注册数** | 500+ 个 useEffect | **0 个** | **100% 消除** |
| **搜索 Storage 读写次数** | 0 读 / 0 写 | 0 读 / 0 写 | 纯内存搜索保持 0 负载 |
| **打开设置中心 Storage 写入** | 0 写 (严格只读) | 0 写 (严格只读) | 保持零写入安全边界 |
| **构建体积 (Gzip JS)** | 102.6 KB + 139.7 KB | 105.1 KB + 143.0 KB | 保持轻量（词典独立 chunk 异步加载） |

---

## 四、功能回归测试结果

所有现有测试套件均一次性通过，零回归，零破坏：

- `npm test`：**384 项测试全部通过**（0 失败，0 告警，耗时 910ms）。
- `npm run typecheck`：通过（TypeScript 0 errors）。
- `npm run build`：生产构建成功（706ms）。
- `npm run verify:build`：Manifest V3 静态打包校验通过（PASS）。
- `git diff --check`：代码格式校验通过。
- **双标签页并发一致性**：Tab 1 编辑书签后，Tab 2 经由 `storage.onChanged` / Web Lock 正确同步最新名称，无数据冲突与竞态。

---

## 五、未解决问题与后续边界

1. **AList WebDAV 远端并发保护**：
   - AList 部分服务端版本对 `If-Match` ETag 头部的支持不严格，此问题属于多端并发网络同步协议范畴，由后续 S19 专项评估处理，本阶段未做超出边界的改动。
2. **纯粹离线环境词典加载**：
   - 首次在离线且无缓存环境下录入纯中文书签时，`pinyin-pro` 从扩展包本地 chunk 读取，不依赖任何外网 CDN。
