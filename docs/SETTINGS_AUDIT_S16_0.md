# SpaceNav S16.0 — 设置系统审计与信息架构报告

## 一、审计概述

SpaceNav 经过 S1~S15.3 的迭代演进，形成了涵盖主题外观、壁纸背景、面板材质、书签多级继承展示、搜索引擎配置以及 WebDAV 云同步的完整配置体系。
本次 S16.0 审计严格基于项目真实代码（`App.tsx`, `DisplaySettings.tsx`, `DisplaySettingsPopover.tsx`, `WallpaperControls.tsx`, `PanelOpacityControls.tsx`, `GlassBlurControls.tsx`, `WebDavDialog.tsx`, `data.ts`, `model.ts`, `webdav.ts`, `storage.ts`, `pinyinIndexStorage.ts` 等），全面清点所有用户可见及底层生效的设置项，分析其存储位置、同步边界、继承机制与交互体验问题，为 S16.1 设置中心整理提供清晰的架构指导。

---

## 二、完整设置清单

| 设置项名称 | 当前入口 | 当前渲染组件 | 所属类别 | 生效范围 | 默认值 | 持久化位置 | WebDAV同步 | 继承层级 | 重置行为 | 当前存在的问题 |
|---|---|---|---|---|---|---|---|---|---|---|
| 主题选择 (Theme) | 顶部齿轮下拉面板 | `App.tsx` 内嵌单选卡片组 | 外观 | 全局 | `ocean-glass` | `NavData.preferences.theme` | 是 (带时间戳) | 无 | 无 (总是存在激活主题) | 与壁纸、面板混杂在同一个极长单列中 |
| 主面板底色不透明度 (Panel Opacity) | 顶部齿轮下拉面板 | `PanelOpacityControls.tsx` | 外观 | 全局 | `undefined` (沿用主题预设 0.62~1.0) | `NavData.preferences.panelOpacity` | 是 (带时间戳) | 无 | "恢复默认" 清空为 `undefined` | 控件与壁纸参数交错，语义易混淆 |
| 主面板玻璃模糊 (Glass Blur) | 顶部齿轮下拉面板 | `GlassBlurControls.tsx` | 外观 | 全局 | `8px` (`undefined` 时沿用默认) | `NavData.preferences.glassBlur` | 是 (带时间戳) | 无 | "恢复默认" 清空为 `undefined` | 紧邻面板不透明度但与壁纸模糊割裂 |
| 启用背景图片 (Wallpaper Enabled) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局 | `false` | `NavData.preferences.wallpaper.enabled` | 是 (安全发布快照) | 无 | 取消勾选 | 与主题背景并存，状态逻辑较复杂 |
| 壁纸图片选择/更换 (Wallpaper Asset) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局/本机 | `undefined` | 本机 Blob 缓存 + WebDAV 二进制同步 | 是 (独立二进制流) | 无 | 无直接清空文件按钮 | 需通过关闭壁纸或覆盖上传 |
| 壁纸填充方式 (Wallpaper Fit) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局 | `'cover'` | `NavData.preferences.wallpaper.fit` | 是 | 无 | "恢复默认显示" 恢复 cover | 放在单列长列表深处，难以快速寻得 |
| 壁纸位置 (Position X / Y) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局 | X: 50%, Y: 50% | `NavData.preferences.wallpaper.positionX/Y` | 是 | 无 | "恢复默认显示" 设为 50%/50% | 独立占用两个滑块，占用高度多 |
| 壁纸背景亮度 (Wallpaper Brightness) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局 | `1.0` (100%) | `NavData.preferences.wallpaper.brightness` | 是 | 无 | 无独立重置 | 滑块密集，数值在 label 内嵌展示 |
| 壁纸自身模糊 (Wallpaper Blur) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局 | `0px` | `NavData.preferences.wallpaper.blur` | 是 | 无 | 无独立重置 | 容易与「玻璃模糊」产生名称混淆 |
| 壁纸遮罩强度 (Wallpaper Overlay) | 顶部齿轮下拉面板 | `WallpaperControls.tsx` | 外观 | 全局 | `0.0` (0%) | `NavData.preferences.wallpaper.overlay` | 是 | 无 | "恢复主题默认背景" (连带禁用壁纸) | 重置文案与上一重置按钮混淆 |
| 默认搜索引擎 (Search Engine) | 顶部齿轮下拉面板 | `App.tsx` 内嵌单选卡片组 | 搜索 | 本机 | `'google'` | `NavData.preferences.searchEngine` | **否** (本机专属) | 无 | 无独立重置 | 夹在外观与展示设置中间，分类不明确 |
| 搜索快捷键说明 (Search Shortcuts) | 搜索下拉候选菜单底部 | `App.tsx` 动态提示 | 搜索 | 本机 | 静态能力 | 无 | 否 | 无 | 静态 | 仅在输入搜索词后可见，无统一查看处 |
| 全局展示模式 (Global View Mode) | 顶部齿轮下拉面板 | `DisplaySettings.tsx` (全局默认) | 书签显示 | 全局默认 | `'grid'` | `NavData.preferences.globalView` | 是 | 继承根节点 | 不可恢复继承 (根节点) | 与 Space 展示设置垂直排列，标题过长 |
| 全局列表列数 (Global List Columns) | 顶部齿轮下拉面板 | `DisplaySettings.tsx` (全局默认) | 书签显示 | 全局默认 | `'auto'` (最多4列) | `NavData.preferences.globalListColumns` | 是 | 继承根节点 | 不可恢复继承 | 下拉框样式与普通表单不够统一 |
| 全局列表密度 (Global List Density) | 顶部齿轮下拉面板 | `DisplaySettings.tsx` (全局默认) | 书签显示 | 全局默认 | `'standard'` | `NavData.preferences.globalListDensity` | 是 | 继承根节点 | 不可恢复继承 | 与其他作用域设置项完全同名，仅靠标题区分 |
| 全局 URL 显示 (Global Show URL) | 顶部齿轮下拉面板 | `DisplaySettings.tsx` (全局默认) | 书签显示 | 全局默认 | `true` | `NavData.preferences.globalShowUrl` | 是 | 继承根节点 | 不可恢复继承 | 同上 |
| Space 展示模式/列数/密度/URL | 顶部齿轮下拉面板 | `DisplaySettings.tsx` (Space · 工作) | 书签显示 | 当前 Space | `undefined` (继承全局) | `Space.view`, `Space.listColumns`, 等 | 是 | 继承自全局 | "全部恢复继承" 清除 Space 覆盖 | 仅展示当前 Space，无法直观查看其他 Space |
| Folder 展示模式/列数/密度/URL | 目录顶栏滑块图标按钮 | `DisplaySettingsPopover.tsx` | 书签显示 | 当前 Folder | `undefined` (继承当前 Space) | `NavData.preferences.folderViews[folderKey]` | 是 | 继承自当前 Space | "全部恢复继承" 清除 Folder 覆盖 | 入口分散在主内容区顶部工具条，脱离齿轮面板 |
| Group 展示模式/列数/密度/URL | 分组标题右侧 `⋯` 菜单 | `DisplaySettingsPopover.tsx` | 书签显示 | 当前 Group | `undefined` (继承当前 Folder) | `Group.view`, `Group.listColumns`, 等 | 是 | 继承自当前 Folder | "全部恢复继承" 清除 Group 覆盖 | 入口隐藏在分组上下文二级菜单中 |
| WebDAV 服务器地址与凭据 | 顶部云图标 / 齿轮底部按钮 | `WebDavDialog.tsx` | 数据与同步 | 本机 | 空 | `chrome.storage.local` / `localStorage` | **否** (本机专属) | 无 | 清空并保存即删除配置 | 存在两个入口 (顶栏独立云按钮与齿轮面板底) |
| 自动双向同步开关 (Auto Sync) | WebDAV 弹窗内 | `WebDavDialog.tsx` | 数据与同步 | 本机 | `false` | `WebDavConfig.autoSync` | **否** | 无 | 手动切换 | 入口深，只能打开 WebDAV 弹窗配置 |
| 立即双向同步 (Manual Sync) | WebDAV 弹窗内 | `WebDavDialog.tsx` | 数据与同步 | 运行时操作 | 动作 | 无 | 触发网络同步 | 无 | 动作 | 顶栏云图标只打开弹窗，没有快捷状态感知 |
| 网络模式 (Internal/External) | 顶部导航栏内/外切换按钮 | `App.tsx` 内联按钮组 | 核心导航 | 全局 | `'internal'` | `NavData.preferences.network` | 是 | 无 | 快速切换 | 属于主视图实时状态，非偏好设置 |

---

## 三、设置入口及依赖关系分析

```mermaid
graph TD
  Header[顶部导航栏] --> CloudBtn[WebDAV 云同步图标]
  Header --> NetBtn[内/外网切换按钮]
  Header --> SettingsGear[齿轮设置按钮 details.settings-info]
  
  ContentBar[文件夹工具栏] --> FolderSliderBtn[滑块图标: 文件夹展示设置]
  GroupBar[分组标题栏 ⋯ 菜单] --> GroupDisplayBtn[展示设置… 选项]

  CloudBtn --> WebDavModal[WebDavDialog 模态弹窗]
  SettingsGear --> SettingsPanel[300px 极长纵向滚动面板]

  FolderSliderBtn --> FolderPopover[DisplaySettingsPopover 浮层]
  GroupDisplayBtn --> GroupPopover[DisplaySettingsPopover 浮层]

  subgraph SettingsPanel 内容堆叠
    ThemeCards[外观与主题 卡片]
    OpacitySlider[主面板不透明度 滑块]
    GlassBlurSlider[玻璃模糊 滑块]
    EngineCards[默认搜索引擎 卡片]
    WallpaperBox[背景图片 控制组: 9个子控件]
    GlobalDisplay[全局默认展示设置: 4个下拉框 + 说明]
    SpaceDisplay[Space展示设置: 4个下拉框 + 恢复继承]
    WebDavLink[打开 WebDAV 云同步设置 按钮]
  end

  WebDavLink --> WebDavModal
```

### 依赖关系与调用链：
1. **即时保存类**：
   - 主题切换：直接调用 `setPreference({ theme, themeUpdatedAt, updatedAt })`，即时渲染并写入 NavData。
   - 搜索引擎：直接调用 `setPreference({ searchEngine, updatedAt })`，写入 NavData，不被 WebDAV 打包。
   - 默认展示设置：调用 `changeDisplay(scope, patch)`，写入 `updateDisplay` 领域逻辑。
2. **防抖缓冲类**：
   - 面板不透明度：`createPanelOpacityDraft` 维持本地 input 状态，200ms 防抖提交，生命周期事件即时 flush。
   - 玻璃模糊：`createGlassBlurDraft` 维持本地 input 状态，200ms 防抖提交，生命周期事件即时 flush。
   - 壁纸位置及显示参数：`useWallpaper` 的 `pendingDisplay` 结合 `changeDisplay` 及 `flushDisplay`。
3. **显式保存类**：
   - WebDAV 地址、密码、用户名：必须在 `WebDavDialog` 点击「保存配置」或「测试连接」成功后显式保存至 `chrome.storage.local`。

---

## 四、当前作用域与继承规则

SpaceNav 具备精密的 4 层级书签展示继承链：

$$\text{Global (全局默认)} \longrightarrow \text{Space (工作区覆盖)} \longrightarrow \text{Folder (文件夹覆盖)} \longrightarrow \text{Group (分组覆盖)}$$

### 1. 继承计算逻辑 (`resolveDisplay` in `src/model.ts`):
- **Global**: 由 `preferences.globalView`, `preferences.globalListColumns`, `preferences.globalListDensity`, `preferences.globalShowUrl` 决定（根级保证有 fallback 值：`view: 'grid'`, `listColumns: 'auto'`, `listDensity: 'standard'`, `showUrl: true`）。
- **Space**: 若 `space.view` 等未定义或为 `'inherit'`，回退至 Global；
- **Folder**: 从 `preferences.folderViews[folderKey(spaceId, folderId)]` 获取覆盖。若未定义，回退至 Space 的有效解析值；
- **Group**: 从 `group.view` 等获取覆盖。若未定义或为 `'inherit'`，回退至 Folder 的有效解析值。

### 2. 覆盖与重置规则：
- 任何层级只要显式定义了任意一项属性，即产生 `overrides`；
- 点击「全部恢复继承」时，将当前层级的所有 4 项属性置为 `null`，移除覆盖，重新与父级联动；
- 若父级被修改，子级中处于继承状态的项会同步响应变化；子级已显式覆盖的项不受父级修改影响。

---

## 五、本地与 WebDAV 同步边界

明确界定哪些配置进入 WebDAV 同步，哪些严格隔离在机器本地：

| 配置项 | 同步分类 | 隔离策略说明 |
|---|---|---|
| 主题 (`theme`, `themeUpdatedAt`) | **WebDAV 同步** | 跨设备保持统一视觉风格，基于时间戳合并 |
| 主面板不透明度 (`panelOpacity`, `updatedAt`) | **WebDAV 同步** | 跨设备材质统一，支持时间戳及默认兼容 |
| 主面板玻璃模糊 (`glassBlur`, `updatedAt`) | **WebDAV 同步** | 跨设备材质统一 |
| 背景图片设置 (`fit`, `blur`, `brightness`, `overlay`, `pos`) | **WebDAV 同步** | JSON 携带安全发布参数；图片二进制独立 PUT/GET 同步 |
| 壁纸本地发布证明 (`wallpaperPublished`, `destination`) | **本机专属** | 仅记录本机当前目标服务器同步状态，绝不同步 |
| 默认搜索引擎 (`searchEngine`) | **本机专属** | 本机浏览器习惯，`extractSyncPayload` 严格排除 |
| 拼音搜索索引 (`spacenav:pinyin-index`) | **本机专属** | 本机 `chrome.storage.local` 缓存，由客户端自行按需生成 |
| 当前激活 Space (`spaceId`) | **本机专属** | 本机停留视图，不同设备可处在不同工作区 |
| 当前激活 Folder (`selectedFolders`) | **本机专属** | 本机停留视图 |
| WebDAV 服务器 URL / 用户名 / 密码 | **本机专属** | 安全最高敏感项，只存 `chrome.storage.local`，绝不同步 |
| 同步状态与 ETag (`spaceNavSyncStatus`) | **本机专属** | 仅用于本地客户端同步协商 |

---

## 六、现有问题诊断与严重程度分级

### P0 级问题（功能错误 / 数据安全隐患）
- *本次审计无 P0 级严重数据损坏问题。现有数据流与并发锁保护健全。*

### P1 级问题（明显影响操作理解与可用性）
1. **设置入口极度分散与层级割裂**：
   - 全局和 Space 展示设置在齿轮下拉面板中；
   - Folder 展示设置只能在文件夹顶栏小滑块图标打开；
   - Group 展示设置隐藏在分组右侧折叠按钮深处；
   - WebDAV 在顶栏有独立云图标，但在齿轮面板最下方又有一个按钮；
   - 用户无法在一个集中界面内查看和切换不同作用域的展示状态。
2. **设置面板过长（纵向超 1200px）**：
   - 现有的 `settings-panel` 仅宽 300px，包含 7 大块控件、超过 15 个滑块和选择框；
   - 用户需要上下大幅滚动寻找设置，且容易触发滚轮穿透。
3. **低频设置与高频设置混杂**：
   - WebDAV 属于初始化配置的低频设置，却占据底端醒目按钮；
   - 搜索引擎仅两个选项，却夹在玻璃模糊与壁纸设置中间，逻辑断层。
4. **两套模糊与两套重置严重混淆**：
   - 「玻璃模糊」（面板磨砂）与「背景模糊」（壁纸虚化）名称极度相近，若无明确分栏，用户极难理解。
   - 「恢复默认显示」（重置壁纸位置）与「恢复主题默认背景」（禁用壁纸）文案相仿，极易误触。

### P2 级问题（视觉一致性与次要交互）
1. **控件视觉样式不统一**：
   - 列表列数、列表密度、URL 展示使用的是原生 `<select>` 标签；
   - 主题和搜索引擎使用的是自定义卡片 `<button role="radio">`；
   - 填充方式使用的是 `<button aria-pressed>` 分段按钮；
   - 滑块两侧的 label、数值 output 布局方式各异，间距不统一。
2. **窄屏 (800px) 下下拉菜单易被裁剪**：
   - 顶部绝对定位的 `details.settings-info` 在窗口窄至 800px 时，右侧贴边，若滚动条出现体验不佳。
3. **继承来源缺乏层级可视化**：
   - 当前在全局与 Space 之间虽有 `inherited` 属性传递，但在单列面板中两者并列，用户难以直观理解当前 Space 的值到底是从哪里继承而来的。

---

## 七、S16.1 推荐信息架构设计

将现有设置弹窗升级为统一的**「设置中心」**模态面板，设置 4 个清晰的一级分类导航：

```
┌────────────────────────────────────────────────────────────────────────┐
│ 设置                                                             [✕]   │
├──────────────────┬─────────────────────────────────────────────────────┤
│ 导航 (Tabs)      │ 内容展示区 (Content Area)                           │
│                  │                                                     │
│ 🎨 外观          │ 【主题】                                            │
│    (Appearance)  │   - 预设主题 (深海青 / 石墨 / 暖灰 / 深海靛蓝)       │
│                  │ 【背景图片】                                        │
│ 📐 书签显示      │   - 启用背景图片 / 上传更换                         │
│    (Display)     │   - 填充方式 (覆盖 / 完整) & 位置微调               │
│                  │   - 亮度 / 壁纸自身模糊 / 遮罩强度                  │
│ 🔍 搜索          │ 【面板材质】                                        │
│    (Search)      │   - 主面板底色不透明度                              │
│                  │   - 主面板玻璃模糊 (0~24px)                         │
│ ☁️ 数据与同步    │                                                     │
│    (Data & Sync) │                                                     │
└──────────────────┴─────────────────────────────────────────────────────┘
```

### 1. 外观 (Appearance)
- 分组 1：**主题** (`ThemePicker`)
- 分组 2：**背景图片** (`WallpaperControls`) —— 聚焦底层壁纸自身（图片、填充、平移、亮度、壁纸模糊、遮罩）
- 分组 3：**面板材质** (`PanelOpacityControls` + `GlassBlurControls`) —— 聚焦前景工作区材质（透明度、玻璃磨砂）

### 2. 书签显示 (Bookmark Display)
- 明确标注**「当前作用范围」**选择器或范围指示：
  - 全局默认 (Global)
  - 当前 Space (`Space · {name}`)
  - 当前 Folder (`文件夹 · {name}`)
  - 当前 Group (`分组 · {name}`)
- 每一个展示控件（模式、列数、密度、URL显示）清晰标明继承值（例如「继承自全局（图标）」）；
- 提供明确的「恢复继承」操作与当前解析结果文本。

### 3. 搜索 (Search)
- **默认搜索引擎**：Google / 必应 单选卡片；
- **搜索快捷键与说明**：清晰说明 `/` 快捷聚焦、`Alt+Enter` 直接打开搜索、中文拼音及首字母自动联想等静态说明；
- 严禁新增多余的拼音开关或索引重构按钮。

### 4. 数据与同步 (Data & Sync)
- 完整集成原 `WebDavDialog` 的核心功能：
  - WebDAV 根地址及子目录
  - 用户名与授权密码
  - 自动双向同步开关
  - 状态指示与上次同步时间
  - 连接测试、立即双向同步、保存配置
  - 高级单向覆盖选项

---

## 八、保留的上下文入口规则

统一设置中心上线后，**严禁废弃**原有上下文入口，而是让上下文入口以指定参数精准打开统一设置中心的对应分类与作用域：

1. **文件夹展示设置图标**：点击直接打开设置中心，自动聚焦到「书签显示」分类，且作用范围自动锁定为「当前文件夹」；
2. **分组 ⋯ 菜单中的「展示设置…」**：点击直接打开设置中心，自动聚焦到「书签显示」分类，且作用范围自动锁定为「当前分组」；
3. **顶栏设置齿轮**：打开设置中心，默认进入上次选择或「外观」分类；
4. **顶栏 WebDAV 云图标**：点击直接打开设置中心，自动切换至「数据与同步」分类。

---

## 九、预计修改文件与开发计划

### 核心新增与重构文件：
1. `src/SettingsDialog.tsx` (新)：统一设置中心模态弹窗组件，承载 4 个一级分类与上下文切换逻辑。
2. `src/SettingsDialog.css` (新)：响应式、玻璃拟物现代简约样式的设置中心样式表。
3. `src/App.tsx`：移除过长的 `<details class="settings-info">` 单列内容，替换为打开 `SettingsDialog`；更新 `openDisplayMenu` 与 `setShowWebDav` 逻辑，全部平滑路由至 `SettingsDialog` 对应分类。
4. `src/DisplaySettings.tsx`：优化作用域切换展示与继承文字指示。
5. 自动化测试文件与验收截图。

---

## 十、优化前截图存档

以下截图已生成并存档在 `qa/s16/screenshots/` 目录中：

1. **优化前设置下拉总览**：`qa/s16/screenshots/before_01_settings_dropdown_open.png`
   - *说明*：展示单列 300px 极长下拉面板，主题、面板透明度、玻璃模糊、搜索引擎、壁纸参数、全局展示、Space展示、WebDAV 按钮纵向堆叠，滚动过长。
2. **优化前文件夹展示设置浮层**：`qa/s16/screenshots/before_02_folder_display_popover.png`
   - *说明*：展示脱离主设置、孤立在文件夹标题栏的展示设置浮层。
3. **优化前分组展示设置浮层**：`qa/s16/screenshots/before_03_group_display_popover.png`
   - *说明*：展示隐藏在分组右侧二级菜单里的展示浮层。
4. **优化前独立 WebDAV 云同步弹窗**：`qa/s16/screenshots/before_04_webdav_dialog.png`
   - *说明*：展示原有独立的 WebDAV 配置模态框。
