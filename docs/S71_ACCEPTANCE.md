# S7.1 主题系统与深色液态玻璃验收

日期：2026-10-26。基线包含已提交的 S7.1 初版（6dba1f0），本轮复用现有实现，补齐主题适配和同步缺陷，没有重建主题框架。

## 主题与入口

- 暖灰护眼 warm-gray：暖灰页面、柔和绿色强调色，不启用玻璃模糊。
- 深海青 ocean-glass：默认主题，低饱和青色渐变、半透明主面板、柔和边缘高光。
- 石墨 graphite-glass：中性灰色渐变，沿用相同玻璃层级。
- 现有齿轮设置 →「外观与主题」：三张配色预览卡，点击切换、当前项 aria-checked 标识、自动保存，无独立页面。

## 本轮必要修复

1. 右键菜单原有白色/深色字硬编码改为主题变量，避免深色主题出现白色菜单。
2. 提高说明文字、URL、分组数量和状态文字的可读性；为错误/成功状态提供随主题变化的文字、背景、边框变量。
3. 根元素按主题设置 color-scheme，适配浏览器原生表单控件。
4. theme-init.js 作为外部同步脚本在 head 中读取并校验主题缓存；React 在导航数据 ready 后才写入主题，防止临时默认值覆盖已有偏好。兼容 MV3 禁止内联脚本的 CSP。
5. 下载 WebDAV 配置时保留主题；以可选 themeUpdatedAt 修订时间判断本地与远端主题新旧，避免自动合并还原刚选择的主题，并保护同步请求期间的新修改。
6. 背景绘制移至 body::before，与导航/主体玻璃分离；未增加图片上传、图片设置字段或图片功能。
7. 仅主导航和 workspace 使用 backdrop-filter；移除弹窗遮罩的额外模糊。短过渡限定为颜色、边框和 transform；保留 reduced-motion 与不支持 backdrop-filter 的不透明回退。

## 变量设计与未来背景入口

src/styles.css 的 :root / data-theme 变量覆盖背景、文本、强调色、玻璃面板、书签、搜索、菜单、弹窗、按钮和状态。

- 背景：--app-bg、--app-bg-gradient、--app-bg-image、--app-bg-overlay、--app-bg-blur。
- 材质：--glass-panel-bg / border / highlight / shadow、--glass-blur、--top-area-*、--glass-sidebar-*。
- 可读性：--text-primary / secondary / muted / inverse、--accent-color、--status-error / success 及对应背景和边框。
- 浮层和表单：--dropdown-*、--dialog-*、--button-default-*。

未来图片只需向背景绘制层提供 --app-bg-image，并调整 --app-bg-overlay 和 --app-bg-blur；不需要更换 Space、Folder、Group 或卡片 DOM 结构。本轮未暴露上述图片变量为用户设置，也未增加图片数据字段。未来图片需要重新验收遮罩和文字对比度。

## 修改文件

- index.html、public/theme-init.js、src/main.tsx：首屏主题初始化。
- src/App.tsx：ready 后应用已保存主题，选择主题时记录修订时间。
- src/styles.css、src/BookmarkContextMenu.css：主题材质、背景层、原生控件与可读性。
- src/data.ts、src/model.ts：仅可选主题修订元数据及兼容迁移；资源结构不变。
- src/webdav.ts：主题下载白名单、修订选择和延迟结果保护；v2 格式、认证、HTTP/HTTPS 请求及重试流程不变。
- tests/theme.test.mjs、tests/theme-ui.test.mjs：主题同步、迁移、缓存容错和对比度回归。
- qa/verify-build.mjs：额外检查 CSP 兼容主题引导资源存在。

并行搜索代码及其样式/测试不属于本轮，保留在工作目录，不纳入 S7.1 提交。

## 验证状态

独立 S7.1 候选树：npm test 129/129 通过；当前共享工作目录：131/131 通过（含 2 项并行搜索测试）。两者的 TypeScript 检查、生产构建和 MV3 静态包检查均通过。测试包括三套主题上传/下载/第二设备模拟合并、有效旧偏好、缺失/非法值回退、首屏缓存与存储不可用容错、菜单/弹窗文本对比度及保守渐变合成背景下说明文字对比度（4.5:1）。这不等同于完整 WCAG 或读屏认证。

浏览器验收已在 ego Space2 完成，未操作 Space1。新增证据位于 qa/s71/，本轮截图已人工查看，未复用此前 S6.5 图片。

| 场景 | 实测结果 |
| --- | --- |
| 三套主题切换及刷新 | 本地预览及真实扩展均通过；真实 chrome.storage.local 中主题和修订时间正确，刷新保持 |
| 1920×1080 列表 | 三套主题均为四列，未见横向溢出 |
| 1440×900 图标网格 | 三套主题保持固定尺寸、左对齐排列 |
| 650×900 窄窗口 | 列表降为一列，截图确认无书签横向溢出 |
| 搜索、右键菜单、编辑弹窗、展示 Popover、WebDAV 配置 | 三套主题颜色与主题变量一致；深色菜单不再出现白色面板 |
| 首屏主题 | MutationObserver 记录暖灰缓存初始化序列为 warm-gray → warm-gray，没有随后切回默认深色 |
| reduced-motion | 模拟系统减弱动态效果后，卡片过渡时长为 0.00001s |
| 不支持模糊的回退 | 在测试页面启用实际 @supports 回退分支并禁用模糊，主面板为不透明深色，截图可读；这是模拟验证，未运行旧版浏览器 |
| 500 个合成书签 | 仅在隔离本地预览注入测试数据；搜索指定项、切换主题及两种模式通过，两个主容器启用模糊，卡片不启用模糊 |
| MV3 真实扩展 | 主题引导脚本存在且已加载；三主题均写入 Chrome 存储，刷新保持；测试后恢复原主题 |

500 项负载的单次 CDP 观测：LayoutDuration 约 0.026s、ScriptDuration 约 0.062s、TaskDuration 约 0.176s、JSHeapUsedSize 约 8.34MB。这些是当前机器的累计指标，不等同于首屏墙钟时间或跨设备性能保证。requestAnimationFrame 采样超时，未获得可靠帧率，未声称 FPS/GPU 验收通过。

临时验收 Space（含合成数据）已通过界面删除；真实扩展原主题已恢复。浏览器测试已结束并保留 Space2 页面供后续复用。

证据包括三套主题的 1440 图标/1920 列表图、两套深色右键菜单、搜索/编辑/WebDAV/Popover、窄窗口、回退及 500 项截图；四份 JSON 分别记录 UI、首屏/回退、负载和真实扩展结果。

## 边界与遗留

没有新增依赖、图片背景入口、新展示模式、业务重构或 WebDAV 引擎重构。真实 WebDAV 服务器和真实第二设备尚未实测，自动化使用 mock HTTP，不能声称真实跨设备通过。不支持 backdrop-filter 的原生旧浏览器及不同设备的 GPU/帧率性能仍需人工补验。未进行完整 WCAG/读屏认证；真实 WebDAV 跨设备和重启整个 Chrome 尚未实测。
