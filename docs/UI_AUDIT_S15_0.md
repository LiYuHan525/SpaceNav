# SpaceNav S15.0 — UI 审计

日期：2026-10-29。

**状态：S15.0 已完成。先保存优化前 28 张截图和几何证据，再开始 S15.1。**

## 当前结构与约束

现有 React App.tsx 负责顶部胶囊 Space / 搜索 / 网络开关，左侧一级 Folder、右侧 Group 和 Bookmark；复用 Icon、DisplaySettings、WallpaperControls、BookmarkContextMenu、NavigationDialog。S14.1 缓存通过 usePinyinIndex 进入原搜索，独立于 UI 样式。

实际注册主题为 ocean-glass、graphite-glass、warm-gray、deep-indigo，共 4 套，不假定另有 S12 六套主题。S13.1 壁纸和 S14.1 持久化缓存已存在。主题值、Tag 颜色、搜索 / URL / 存储 / WebDAV 均不得在本轮改变。

S10 spacing token 在 styles.css 管理 shell / sidebar / 顶部间距，内容 max-width 在不同 CSS viewport 下响应变化。列表仍使用 922 / 688 / 454px 容器断点及用户列数上限；图标格固定 108px、横向间距 20px、左对齐。不重新设计这些规则。

## 源码审计清单

以下尺寸是 CSS 定义值；不是实际浏览器测量值。

| 区域 | 当前定义 | 审计结论 / 候选 | 等级 |
| --- | --- | --- | --- |
| 顶栏 | 上下 padding 10px，底部 margin 12px；Space 高 32px | 控件已有足够紧凑程度，候选仅减外层 padding / 留白，不缩按钮 | P1 候选 |
| Space | 间距 6px，当前图标+名称，其他图标；横向可滚动 | 不隐藏 Space 或改成下拉；激活色块 / 阴影需截图核查 | P2 候选 |
| 搜索 | 高 34px，范围选择在行内，最大宽 760px | 已紧凑，不强制修改；保留键盘提示与导航语义 | 保留 |
| Folder | 宽 170～240px（本轮视口），按钮 min-height 44px，gap 6px；侧栏 padding 24px/20px | 行高和常驻结构保留；候选缩 caption margin 与纵向间距 | P1 候选 |
| 内容栏 | 顶部 padding 16px，工具栏下 margin 12px | 候选小幅减顶部留白，水平容器及列数不变 | P1 候选 |
| Group | 标题 min-height 32px、14px/500，标题下 margin 10px、组间 24px | 字体 / 箭头 / 数量层级已符合既有要求；候选减间距 | P1 候选 |
| 拖拽柄 | 默认宽 20px，hover / 键盘 / touch 暴露 | 不降低可发现性，考虑小幅增大命中目标，最终以实测为准 | P2 候选 |
| 图标书签 | 固定宽 108px，min-height 104px，图标 48px，padding 10px、gap 8px | 图标和命中尺寸保留；需检查 Tag 导致行高及名称 / Tag 纵向间距 | P1 候选 |
| 列表书签 | min-height 50px，标准 64px，横 gap 14px / 竖 10px（标准12px） | 保留两种密度和列数，候选只减紧凑模式竖间距 | P1 候选 |
| 卡片材质 | 默认高光+投影，hover 增强投影并上移1px | 需实际截图判断重复投影是否造成噪声，不新增 blur | P1 候选 |
| Tag | 最大宽 80px，常规字号11px、图标模式10px，inline-flex+ellipsis | 不缩字体 / 改颜色；需验证长文本截断与边界 | P2 候选 |
| 设置面板 | 300px、padding16px、最大720px滚动；字段 margin-bottom10px | 层级已有统一容器，不新增页面或删除继承摘要；可考虑字段间距8px | P2 候选 |

没有仅凭主观审美标为 P0 的问题。若截图发现溢出、遮挡或入口不可操作，应另据实列为可用性问题。

## 风险与保留项

- 响应式：保留 shell 宽度、sidebar 响应式宽度、列表 container query 和用户列数设置，避免无依据改变每行数量。
- 主题：保留全部语义色变量；若弱化卡片投影，仍保留边框和明确 hover / focus，尤其浅色主题不能丢失可点击轮廓。
- 拖拽：不改整张书签拖动、分组手柄、插入提示、排序算法及数据保存；间距变化后必须做原生拖放检查。
- 菜单：保留右键、键盘 ContextMenu / Shift+F10、focus-within 和触屏入口。现有 any-pointer:coarse 只显 Group 操作，混合输入设备书签入口需进一步检查。
- Tag：颜色与单标签不变，长名称 / Tag 不能挤出卡片；不足以确认 ellipse 效果前不强制改标记。
- 性能：不加 DOM、库、动画或模糊层，仅必要 CSS / 极少属性。原搜索索引和壁纸加载逻辑不动。

## 优先级与建议文件

先完成优化前测量 / 视觉核查；选择确实有证据的 P1 候选，跳过已经紧凑区域。优先仅修改 src/styles.css，必要时微调 src/DisplaySettings.css；高风险逻辑和主题变量保留。未经视觉审计不开始 S15.1。

## 浏览器实测与优化前截图

复用 ego Space2（ID 1），独立 http://127.0.0.1:4316 页面，合成 9 Space / 26 Folder / 64 Bookmark、普通 / 折叠 / 空 Group、长名称和长 Tag。未操作原插件数据、正式 WebDAV 或 Space1。

用户恢复窗口后完成 28 张优化前截图。以下均为 CSS viewport，非物理显示器测试。

| 视口 | 顶栏实际高 | 侧栏实际宽 | 列表列数 | 完整可见卡片：列表/图标 | 页面溢出 / Tag 越界 |
| --- | --- | --- | --- | --- | --- |
| 800×900 | 105.3px | 170px | 2 | 22 / 20 | 无 / 无 |
| 1024×900 | 67.3px | 195px | 3 | 30 / 25 | 无 / 无 |
| 1280×900 | 67.3px | 210px | 4 | 38 / 30 | 无 / 无 |
| 1440×900 | 67.3px | 220px | 4 | 38 / 30 | 无 / 无 |
| 1920×1080 | 67.3px | 235px | 4 | 44 / 44 | 无 / 无 |
| 2560×1440 | 57.3px | 240px | 4 | 54 / 54 | 无 / 无 |

“完整可见”按卡片上下边界完全处于 bookmark-scroll 可见区域统计；固定同一数据、主题、模式、折叠状态及 scrollTop=0。它不等同于页面总书签数量。

其余截图覆盖实际四套主题、800/1440 空 Folder 和设置面板、1440 壁纸两种模式、800/1440 混合 Group 图标/列表、标准密度与显示 URL。各状态矩形均在视口内，但层级检查发现下述遮挡。

人工查看：1440 深色列表、800 深色图标、1440 暖灰图标、800 深色设置、1440 壁纸列表；其余保留截图及几何检查证据，不宣称逐张人工检查。

[优化前截图目录](../qa/s15/before/)、[布局数据](../qa/s15/before/layout-results.json)、[其他状态](../qa/s15/before/state-results.json)、[遮挡/裁切测量](../qa/s15/before/extra-metrics.json)。

## 证据确认的问题与 S15.1 范围

| 问题 | 级别 | 实际证据 | 最小处理 |
| --- | --- | --- | --- |
| 设置层级低于搜索 | P1 | 800px：设置 z=50，搜索 z=60；标题位置 elementFromPoint 命中 INPUT，标题被压住 | 仅提升设置面板层级，不改设置内容 |
| 长 Tag 两端被居中裁切 | P1 | 80px Tag 中，文字宽112px，起点偏移 -16px，名称开头不可见 | 让文字从正常 padding 起点显示，保留 ellipsis / title / 颜色 |
| 图标名称和 Tag 的留白叠加 | P1 | 图标宽108px不变，带 Tag 首卡高121.7px；text gap7px另加 Tag margin3px | 减冗余 gap / margin 和卡片 padding，不减图标/字体 |
| 重复卡片投影与上浮 | P1 | 每张卡都有高光+外投影，hover 再增强；多行截图形成重复边缘 | 保留细边框、背景、focus，去外投影和上浮 |
| 组与内容区留白叠加 | P1 | 组间24、标题下10、content-heading下12px | 用16 / 8 / 8px统一，标题32px/14px保持 |
| 侧栏可用高度 | P1 | 27条目录需要滚动；44px行+6px间隔及caption/新建按钮额外留白 | 保留44px行和侧栏宽，仅减间隔及外围留白 |
| 混合输入设备书签入口 | P1 | hover:none=false、any-pointer:coarse=true，Group操作可见但书签菜单 opacity=0 | coarse设备也显示书签菜单，保留桌面hover/focus |
| 分组手柄偏窄 | P2 | 20×27.3px实测 | 增至24px宽、至少28px高，不更改拖动区域归属 |
| 设置字段间距 | P2 | 现有10px边距，滚动设置面板内部较松 | 小幅改8px，不删继承说明或设置功能 |

没有证据表明存在 P0 阻断，不将审美偏好标为 P0。以上是实际要执行的最小范围，未列出的搜索高度、Space按钮大小、侧栏宽度、主题色、Tag色、密度高度、自动列数均保留。

S15.1 预计仅修改 src/styles.css 和 src/DisplaySettings.css；不重写 JSX，不修改业务及持久化。
