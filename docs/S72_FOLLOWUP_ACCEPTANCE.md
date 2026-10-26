# S7.2 壁纸同步补充验收

日期：2026-10-26。基线：`019b645`（S7.2.1 原图保存），本轮保留原格式、原始字节与已有搜索修改，不回退至 Canvas 压缩流程。

## 本轮修复

关闭 WebDAV 自动同步时，手动从云端拉取会更新壁纸元数据，但原实现先对旧的 React 状态请求图片同步；新设备原本没有壁纸时不会下载新引用。

现在手动拉取不会先上传旧本地图；元数据应用后，将收到的壁纸快照直接交给图片同步入口，即使 React 尚未重新渲染也能下载。该下载不发起额外 JSON 发布。普通双向同步仍可并行上传本地图，不等待图片完成。

修改文件：

- `src/useWallpaper.ts`：图片同步入口允许显式传入刚拉取的壁纸快照。
- `src/WebDavDialog.tsx`：在应用拉取结果后触发对应图片下载；单向拉取不先上传旧壁纸。
- `src/App.tsx`：透传快照及是否需要随后发布 JSON 的标志。
- `tests/wallpaper-manual.test.mjs`：手动拉取处理函数与 hook 回归测试。
- `tests/wallpaper-http.test.mjs`：真实本机 HTTP 传输集成测试。
- `docs/S72_ACCEPTANCE.md`、`docs/S721_ACCEPTANCE.md`：标明历史版本与测试证据边界。
- 本文：当前验收状态与未完成项目。

## 实际执行结果

| 检查 | 结果 | 证据与范围 |
| --- | --- | --- |
| 完整自动化测试 | 通过，194/194 | `npm test`，0 失败、0 跳过 |
| TypeScript | 通过 | `npm run build` 内执行 `tsc --noEmit`，另已单独执行 typecheck |
| 生产构建 | 通过 | Vite，53 模块，JS 305.72 kB、CSS 40.99 kB |
| MV3 产物静态校验 | 通过 | `npm run verify:build`；不等于真实 Chrome 加载验证 |
| diff 空白检查 | 通过 | `git diff --check` |
| 手动拉取新壁纸 | 单元测试通过 | 实际组件处理函数先应用新元数据，再传递新快照；autoSync=false；不额外推送 JSON |
| 图片失败时书签继续同步 | HTTP 集成通过 | 图片 PUT 返回 503，JSON 仍成功保存两条 example.test 合成书签；无未上传壁纸引用 |
| 二进制上传先于 JSON 引用 | HTTP 集成通过 | 原生 fetch + 本机 HTTP server，成功 image PUT 事件严格早于带新引用的 JSON PUT |
| 下载失败与重试 | HTTP 集成通过 | 独立设备缓存首次 GET 503，不保存图片；恢复后再次调用同步成功，字节一致 |
| 缓存避免重复 GET | HTTP 集成通过 | 第二次使用已缓存资源不再请求图片；缓存为注入的内存测试替身 |
| 原图格式及字节保留 | 自动化通过 | 现有 JPEG/PNG/WebP、哈希、扩展名、旧 WebP 缓存兼容测试 |
| 安全路径与发布过滤 | 自动化通过及只读审查 | 固定目录与 SHA-256 路径；JSON 不含 Blob URL、二进制、账号及本机发布凭据 |

HTTP 集成测试使用实际 TCP/HTTP、原生 fetch、现有 JSON 同步与图片传输实现；只传输合成书签及测试图片。浏览器图片解码器和两端缓存显式使用测试替身，因此此结果不代表真实 Chrome IndexedDB 或跨物理设备验收。

手动回归测试转译当前 TS/TSX 源码并执行真实处理函数/hook，替换 React 与存储边界；它不模拟 DOM 渲染，也不代表浏览器鼠标操作通过。

## 历史浏览器证据复核

此前 S7.2 初版在 Space2 中已上传 JPEG、PNG、WebP，读取原生 IndexedDB Blob 并刷新恢复壁纸，使用本机模拟 WebDAV 验证了图片 PUT 503 时书签仍能同步且 JSON 不发布新壁纸引用。

本轮查看了此前生成的 [1440×900 截图](../qa/s72/wallpaper-1440-historical.png) 和 [1920×1080 截图](../qa/s72/wallpaper-1920-historical.png)：主题、壁纸、图标/列表区域可读，截图内未见横向溢出。两张截图来自原始 S7.2、早于 S7.2.1 及本轮修复，不能作为当前构建已完成浏览器实测的证据。

## 仍待完成的真实环境验收

1. 当前构建的 Space2 浏览器实测及两种分辨率截图。
2. Chrome 扩展页面在断网状态下重新加载、读取原生 IndexedDB 缓存。此前 HTTP 预览离线重载因页面 HTML 无法获取而失败，不能据此宣称扩展离线验收通过。
3. 两个独立浏览器存储环境：远端引用拉取、原生 IndexedDB 下载缓存、刷新不重复 GET、缓存损坏后恢复、关闭自动同步后的手动拉取 UI 验证。
4. 用户真实 HTTP/HTTPS WebDAV、两台物理设备、认证异常及大原图性能抽样。自动化 HTTP/HTTPS 请求测试不替代这些环境检查。

本轮 ego `listTaskSpaces()` 仅返回用户的 `work`（ID 0），`taskSpace(2)` 返回 `task space not found: 2`。已请求用户恢复原 Space2；未创建替代空间、未接管 work、未操作 Space1。浏览器验收因此保持待验收状态，未记为通过。

自动恢复说明：配置 `autoSync=true` 时由 online、focus 或配置变化触发图片重试；关闭自动同步时需再次执行手动同步。本轮不改变现有自动同步开关含义。
