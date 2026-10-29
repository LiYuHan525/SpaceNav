# SpaceNav S13.1 — 自定义壁纸显示与定位优化

日期：2026-10-29。仅扩展壁纸 CSS 显示参数、控件与兼容测试。原始上传、IndexedDB、原图校验及 WebDAV 二进制管线保持原实现。

## 配置与默认值

在现有 `preferences.wallpaper` / `wallpaperPublished` 对象上增加：

| 字段 | 值 | 默认 |
| --- | --- | --- |
| fit | cover / contain | cover |
| positionX | 有限数字，0～100 | 50 |
| positionY | 有限数字，0～100 | 50 |

`sanitizeWallpaper` 同时规范本地及远端配置。非法 fit 回退 cover；NaN、Infinity、字符串回退 50；越界值裁剪，主动设置的 0 保留。旧数据补缺省值时不改变 asset、SHA-256、文件路径、主题或 updatedAt；相同值更新返回原对象，不产生无意义保存。

## 实现与设置

- 原「背景图片」区域新增覆盖填充 / 完整显示分段按钮、两个 1% 步进滑块、当前百分比及「恢复默认显示」。
- 恢复默认只改 cover / 50 / 50。原「恢复主题默认背景」仍只关闭壁纸，两者独立。
- 原 `body::before` 背景层使用 `background-size`、`background-position`、`no-repeat`。不自行计算图片偏移，不依赖 screen、DPR、Canvas、transform 或逐帧 JS。
- Contain 不扩展背景层，完整适配视口；留白透出当前主题的 `--app-bg`，现有统一遮罩仍生效。Cover 保留原有少量模糊边缘扩展。无新增滤镜层或内容布局变化。
- 滑块控件仅更新局部 React 状态和根 CSS 变量，立即预览；200ms 防抖后通过原 `setData → updateWallpaper → transactNavigation` 保存。释放指针、失焦或 pagehide 尝试提前 flush，卸载清理计时器。
- 图片读取、Object URL、自动资源同步仍按原 asset key 驱动；仅改位置不会重新解码、读 Blob 或新建 URL。现有 WebDAV JSON 同步防抖继续使用。

## 同步与图片完整性

`extractSyncPayload` 使用原 `safePublishedWallpaper`；`smartMerge`、手动拉取及 `reconcileSyncResult` 继续沿用壁纸 updatedAt 合并。新增字段随同一配置对象同步，不新增协议、revision、CAS 或远程字段白名单。

Publication Proof、目标目录/账户隔离及先上传图片后发布引用的规则未修改。新资源仍不提前发布；同一资源的显示修改直接更新已确认配置。图片上传去重仍使用目标及 asset id/version，不包含 fit/position。

自动化测试证明仅改显示参数时只产生首次二进制上传，后续修改复用上传确认。原 JPEG/PNG/WebP 字节保留、SHA-256、缓存和传输回归测试全部通过。没有在用户实际 WebDAV 服务器执行本轮新字段的双设备集成测试，不能据此宣称真实服务器验收通过。

原有壁纸配置仍是整个对象按 updatedAt 合并；两设备同时改不同参数时保留较新对象，未引入逐字段合并。旧版客户端如果主动重写壁纸配置可能丢弃不认识的新字段，建议两端升级；缺少字段的旧快照不会仅因默认补齐而获得新时间戳。

## 自动化与构建

| 检查 | 结果 |
| --- | --- |
| npm test | 313/313 通过，0 失败 / 跳过 |
| npm run typecheck | 通过 |
| npm run build | 通过，53 modules |
| npm run verify:build | 通过，MV3 静态产物校验 |
| git diff --check | 通过 |

新增 10 项回归测试：默认迁移、异常值 / 0、no-op、只重置显示参数、换图保留定位、同步字段与合并、迟到回包、上传期间修改位置、二进制去重，以及实际 useWallpaper 的 CSS 即时预览 / 连续输入合并保存 / 无图片管线调用。原同步测试夹具补上默认字段，原安全与错误断言保留。

性能验证：真实 hook 的单元测试连续提交 102 次显示 patch，保存前零数据写入、零 App hook 状态更新、仅一个待执行计时器；flush 后一次数据更新。非真实帧率或 GPU 基准，不宣称实机性能测试完成。

## CSS Viewport / 浏览器验证

通过 ego-browser 复用 Space2（ID 1），仅操作独立 `http://127.0.0.1:4313` 验收标签，使用合成书签和本地测试图。未操作原插件标签、真实书签或生产 WebDAV 配置。验收结束已关闭本轮 p1 / p2，保留用户原有两个标签。

最初截图被最小化窗口阻断；用户恢复 Space2 后已完成最终构建验证。最终截图采用 CDP CSS viewport metrics + captureScreenshot clip，文件像素宽高对应测试 CSS 视口；初次 native screenshot 尺寸未跟随模拟视口，因此不作为对应分辨率证据。不是实际 4K 硬件测试。

| CSS 视口 | Cover / Contain | 设置面板 | 页面横纵溢出 | 截图 |
| --- | --- | --- | --- | --- |
| 800×900 | 通过 | 视口内、可滚动 | 无 | [Cover](../qa/s131/800-cover.png) / [Contain](../qa/s131/800-contain.png) |
| 1024×900 | 通过 | 视口内、可滚动 | 无 | [Cover](../qa/s131/1024-cover.png) / [Contain](../qa/s131/1024-contain.png) |
| 1280×900 | 通过 | 视口内、可滚动 | 无 | [Cover](../qa/s131/1280-cover.png) / [Contain](../qa/s131/1280-contain.png) |
| 1440×900 | 通过 | 视口内、可滚动 | 无 | [Cover](../qa/s131/1440-cover.png) / [Contain](../qa/s131/1440-contain.png) |
| 1920×1080 | 通过 | 视口内、可滚动 | 无 | [Cover](../qa/s131/1920-cover.png) / [Contain](../qa/s131/1920-contain.png) |
| 2560×1440 | 通过 | 视口内、可滚动 | 无 | [Cover](../qa/s131/2560-cover.png) / [Contain](../qa/s131/2560-contain.png) |

12 种布局逐项断言 innerWidth/Height、计算后的 fit、无横纵向页面溢出、设置面板边界和同一 Object URL。人工查看 800 Cover、1440 Contain、1920 Cover 以及最终设置截图；其他视口以浏览器几何检查和保存截图为证据，未逐张人工查看。

- 两种 fit 各测 X/Y=0/50/100 的笛卡尔积，共 18 组，CSS 定位及保存结果均正确。使用原生 input value setter + input 事件执行真实 React handler；补充原生 Home / End 键验证端点。
- [背景诊断截图](../qa/s131/background-only-contain-100.png) 临时隐藏本页前景根节点，仅用来观察真实背景的裁剪 / 留白，拍摄后立即恢复；非产品布局改动。800 宽时 Cover 横向裁剪、Contain 完整显示及上下移动符合原生 CSS 规则。保存六张端点/居中诊断图，人工对照了四张端点图。
- [最终设置面板](../qa/s131/settings-final-1440.png) 显示两段填充、百分比、滑块和恢复默认，原滚动设置面板可访问其他参数。
- 刷新及新标签页保留 Contain / 0% / 100%；启用关闭再启用、四套主题切换均保留位置和资源。
- 将亮度调至 .3、模糊 24、遮罩 .8 后恢复默认显示，三个旧参数保持原值，仅重置 cover/50/50。
- 换 PNG、WebP 后继续保留 Contain / 0% / 100%。原 JPEG / PNG / WebP 的缓存字节数分别为 91663 / 5048127 / 27730，SHA-256 都与本地原文件一致，缓存共三份。
- 12 种视口检查期间计数：IndexedDB open=0、createObjectURL=0、fetch=0；仅 12 次实际模式切换写入。后续位置/主题测试至刷新前同样为 open=0、URL=0、fetch=0。不涉及实际 WebDAV 请求频率测量。
- 连续 12 次 CSS viewport 宽度变化（800→2560→800）无溢出且定位保持。属于 CDP 模拟，不等同于 OS 窗口边缘真实拖动。
- 尝试浏览器 Ctrl+- / Ctrl+0，但 ego 下记录的 CSS 视口与 DPR 未变，因此**真实浏览器缩放比例验收仍待人工验证**，不宣称已通过。

原始结果见 [browser-results.json](../qa/s131/browser-results.json)。本轮测试为 Chromium 的独立 Vite preview；扩展产物只做 MV3 静态验证，未对用户正在使用的扩展重新加载或改动其原生存储。

## 遗留 / 未验证

1. 新字段在真实 WebDAV 服务器上的双设备集成、真实浏览器缩放、OS 连续窗口拖动和实际 4K 显示器未验收；自动化同步测试及 CSS viewport 验证已通过。
2. 现有壁纸配置整对象 updatedAt 合并策略未改变；旧版客户端主动写回时可能丢弃新字段。无新增同步协议或冲突策略。
3. 未执行 GPU 帧率、冷启动时间或大量书签下的性能基准；已用调用计数和 hook 测试验证本阶段没有重复读取 Blob、创建 URL 或逐输入序列化导航数据。

## 修改文件

- `src/wallpaperModel.ts`：类型、默认值、校验及语义 no-op。
- `src/data.ts`：导出新增显示类型。
- `src/useWallpaper.ts`：CSS 预览、短防抖与原持久化入口。
- `src/WallpaperControls.tsx`：控件和局部即时状态。
- `src/WallpaperControls.css`：壁纸 fit / position、Contain 留白及按钮样式。
- `src/App.tsx`：传递结束编辑 flush 回调。
- `tests/wallpaper-display.test.mjs`、`tests/wallpaper-display-ui.test.mjs`：新增回归。
- `tests/wallpaper-sync.test.mjs`：默认配置夹具兼容。
- `docs/WALLPAPER_S13_1.md`：本报告。
- `qa/s131/`：浏览器结果 JSON、12 张视口截图、6 张背景诊断图及最终设置截图。

上一轮 Deep Indigo 主题独立提交为 `af5e915`，本阶段不新增主题或改主题配色。用户原有未跟踪 `qa/s1123/test-lock.mjs` 不纳入提交。
