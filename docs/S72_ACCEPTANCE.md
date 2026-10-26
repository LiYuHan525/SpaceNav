# S7.2 自定义壁纸与搜索引擎优化验收

> 版本说明：本文记录初始提交 `ec0efa0` 的历史实现。图片缩放与 WebP 重编码已由 S7.2.1 原图保存取代，当前实现以 [S721_ACCEPTANCE.md](S721_ACCEPTANCE.md) 为准；最新修复、测试边界及待验收项目见 [S72_FOLLOWUP_ACCEPTANCE.md](S72_FOLLOWUP_ACCEPTANCE.md)。

日期：2026-10-26。基线基于已提交的 S7.1 主题系统（7bfacfa），本轮实现自定义壁纸系统与搜索引擎快捷集成，复用现有主题与 WebDAV 基础设施。

## 功能与入口

### 1. 自定义壁纸系统 (Custom Wallpaper)
- **设置入口**：右上角齿轮设置 →「背景图片」控制区。
- **本地图片处理**：
  - 支持 JPEG、PNG、WebP，限制原始文件最大 15 MB。
  - 前端 Canvas 限制最大等比分辨率 2560×1440，不放大较小图片；优先编码为 WebP（质量 0.86），不支持时无缝回退为 PNG。
  - 计算 SHA-256 摘要作为图片资源唯一标识与版本号，规范化存储路径为 `assets/wallpapers/wallpaper-${id}.${ext}`。
- **本地持久化与缓存管理**：
  - 使用 IndexedDB（数据库 `spacenav-wallpapers`，存储表 `assets`）存储图片二进制 Blob。
  - 维护目标服务标识（`uploadedTo`）与最后访问时间戳（`lastUsed`），支持非活跃历史壁纸的 LRU 自动清理。
- **视觉调节项**：
  - **启用背景图片**开关（未上传图片时置灰）。
  - **背景亮度**：30% ~ 100% 滑块。
  - **背景模糊**：0px ~ 24px 滑块。
  - **遮罩强度**：0% ~ 80% 黑色遮罩透明度滑块。
  - **恢复主题默认背景**按钮：一键停用壁纸并还原当前主题纯净背景。
- **材质对比度保护**：
  - 启用壁纸时，针对深色液态玻璃主题（ocean-glass、graphite-glass）自动将主面板和顶部导航的背景不透明度提升至 82%，并在底层叠加遮罩层，确保即使选择极端纯白高亮背景且遮罩降为 0% 时，文字与操作按钮的对比度依然符合阅读与操作标准。

### 2. WebDAV 二进制壁纸同步与一致性 (Publication Proof)
- **二进制传输安全**：
  - 使用 HTTP PUT / GET 进行流式传输，自动调用 MKCOL 补齐 WebDAV 远端缺失的 `assets/wallpapers/` 目录结构。
  - 严格限制 Content-Length 及流式读取上限（15 MB），超出即时中止连接。
  - 设置 20 秒请求超时保护，超时自动 AbortController 中止并提示友好错误。
- **元数据发布凭据保护 (Publication Proof)**：
  - 未上传完成的本地草稿图片，不写入推送给远端的 JSON 偏好中（`safePublishedWallpaper` 过滤），避免其他客户端下载不存在的资源。
  - 切换 WebDAV 目标端点或账号时，自动清除旧的上传发布凭据（`wallpaperDestinationKey`），重新校验上传。
  - 多设备同步采用单调递增的 `updatedAt` 时间戳进行智能合并（`smartMerge` / `retainWallpaper`），确保本地最新调节与云端变更互不冲突。

### 3. 搜索引擎精简与快捷键优化 (Search Engine Integration)
- **默认搜索引擎**：精简为 Google 与必应（Bing）。
- **设置卡片**：右上角设置内展示 Google 与必应单选卡片，即时点击切换并持久化。
- **无匹配书签直达**：当搜索框输入的关键词未匹配到任何本地书签时，提示「未找到匹配书签，可回车搜索」，直接展示回车搜索引导。
- **键盘导航与快捷键**：
  - 支持键盘 `↑` / `↓` 在书签结果与搜索引擎项之间循环选中。
  - 在搜索框内按 `Enter` 优先打开选中项（若为书签打开书签，若无书签或选中引擎项则在新标签页打开对应搜索）。
  - 支持快捷键 `Alt+Enter`：无论是否有匹配书签，随时在新标签页中直接调用默认搜索引擎发起联网搜索。

---

## 修改文件清单

- `src/wallpaperModel.ts`：壁纸配置类型、数据清洗、单调修订时间、安全发布元数据与目的地绑定。
- `src/wallpaperImage.ts`：图片魔数校验、Canvas 缩放、WebP/PNG 编码、SHA-256 计算与有效性验证。
- `src/wallpaperCache.ts`：IndexedDB 二进制存储、上传状态跟踪与 LRU 清理。
- `src/wallpaperSync.ts`：WebDAV 二进制 PUT/GET 传输、MKCOL 自动建目、流式防爆与超时熔断。
- `src/WallpaperControls.tsx` / `src/WallpaperControls.css`：壁纸控制面板 UI、滑块交互与高对比度保护样式。
- `src/useWallpaper.ts`：壁纸 Hook，响应式驱动 CSS 变量（`--wallpaper-image`, `--wallpaper-brightness`, `--app-bg-blur`, `--wallpaper-overlay`）与自动同步调度。
- `src/data.ts` / `src/model.ts`：扩展数据模型以包含壁纸偏好与精简搜索引擎选项（Google/Bing）。
- `src/webdav.ts` / `src/WebDavDialog.tsx`：WebDAV 协同同步、偏好保留与触发钩子。
- `src/App.tsx` / `src/styles.css`：搜索下拉集成搜索引擎项、键盘交互、Alt+Enter 快捷键与设置抽屉卡片。
- `README.md`：更新搜索与快捷键说明。
- `tests/wallpaper-model.test.mjs`：壁纸数据模型、合并、发布凭据与防御机制测试。
- `tests/wallpaper-image-cache.test.mjs`：图片魔数、格式校验、Canvas 处理与 IndexedDB 缓存测试。
- `tests/wallpaper-sync.test.mjs`：WebDAV 二进制上传/下载、并发与断网容错测试。
- `tests/search.test.mjs` / `tests/display-sync.test.mjs`：搜索引擎白名单与键盘快捷键测试。

---

## 验证状态

### 1. 自动化测试套件
```bash
npm test
```
- **测试结果**：187 / 187 全部通过（0 失败，耗时约 200ms）。
- 涵盖壁纸魔数校验、MIME 伪造防护、超大文件防御、单调修订时间戳、Publication Proof 隔离、IndexedDB 故障回退、WebDAV 自动重试与超时熔断、搜索引擎白名单与数据迁移。

### 2. 静态检查与扩展打包
- **类型检查**：`npm run typecheck`（`tsc --noEmit`）无错误通过。
- **生产构建**：`npm run build`（Vite 生产打包）成功生成 `dist/` 产物。
- **扩展规范校验**：`npm run verify:build` 通过，严格符合 MV3 规范（无内联脚本、无外部执行资源、权限仅需 `storage` 与 `favicon`）。

### 3. 浏览器实际交互验证
使用生产预览服务器对 S7.2 进行浏览器实测验证：
- **页面加载**：页面正确渲染，文档标题为 `SpaceNav · 新标签页`。
- **设置面板**：齿轮按钮点击平滑展开设置抽屉。
- **搜索引擎卡片**：Google 与 必应卡片点击无缝切换，`aria-checked` 与选中高亮状态正确更新并即时持久化。
- **壁纸调节组件**：背景亮度、背景模糊、遮罩强度滑块及重置按钮布局完整，未加载图片时启用开关安全置灰。
- **搜索快捷键**：无匹配书签时正确展示「未找到匹配书签，可回车搜索」并提供搜索引擎直达项。
- **证据文件**：截图已保存至 `qa/s72/settings-panel.png` 与 `qa/s72/home.png`。
