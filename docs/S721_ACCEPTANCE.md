# SpaceNav S7.2.1 — 壁纸原图保存与 WebDAV 同步优化验收

> 补充说明：本文件所列高分辨率与原图测试包含模拟解码器，并不代表真实 8K 图片性能验收。断网重试测试为显式再次调用同步函数；应用自动重试要求 autoSync=true。最新手动拉取修复与未完成浏览器验收见 [S72_FOLLOWUP_ACCEPTANCE.md](S72_FOLLOWUP_ACCEPTANCE.md)。

日期：2026-10-26。基线基于已提交的 S7.2 自定义壁纸与搜索引擎集成（ec0efa0），本轮调整壁纸上传处理流程为原图直存与原图二进制同步，不进行 Canvas 缩放与 WebP 重新编码，保留原格式和原始二进制字节。

---

## 一、修改文件清单

1. `src/wallpaperImage.ts`：
   - 移除 Canvas 缩放逻辑、WebP 自动转换、PNG 回退与 2560×1440 分辨率上限。
   - `prepareWallpaper` 直接使用传入的原始 `File` / `Blob`，经过大小（≤15 MB）、魔数、真实 MIME 及本地解码有效性校验后，直接针对原图计算 SHA-256 并返回原图 Blob。
   - `wallpaperDimensions` 保留尺寸有效性校验（>0 且非 NaN/Infinity），不再进行等比缩小，全面支持 4K/5K/8K 等高分辨率原图。
2. `tests/wallpaper-image-cache.test.mjs`：
   - 移除依赖 Canvas 缩放与 WebP 压缩的旧断言。
   - 新增 4K/5K/8K 原图不缩放测试、JPEG/PNG/WebP 原图字节完全一致性测试、原始 SHA-256 计算测试。
   - 新增 IndexedDB 原图保存与读取的字节一致性及旧 WebP 缓存读取测试。
3. `tests/wallpaper-sync.test.mjs`：
   - 新增 WebDAV 上传与下载 JPEG 和 WebP 原图保持原始字节与扩展名一致测试。
   - 新增断网恢复后重试壁纸同步测试。
   - 新增三套主题（warm-gray, ocean-glass, graphite-glass）与壁纸同步互不干扰测试。
4. `docs/S721_ACCEPTANCE.md`：
   - 本阶段验收报告。

---

## 二、原图处理流程说明

原流程：
`原始图片 → Canvas 缩放至 ≤2560×1440 → WebP 编码（质量 0.86） → IndexedDB → WebDAV`

新流程（S7.2.1）：
**`原始图片 File → 格式/魔数/可解码性校验 → IndexedDB 原图保存 → WebDAV 原始二进制上传`**

### 具体处理细节：
1. **文件校验**：
   - 文件大小限制：继续保持 15 MB 上限，超大或空文件直接拒绝。
   - 魔数与 MIME 校验：通过读取文件前 12 字节魔数确定真实图片格式（JPEG: `FF D8 FF`，PNG: `89 50 4E 47 0D 0A 1A 0A`，WebP: `RIFF....WEBP`）。严禁信任伪造的扩展名或 MIME。
   - 原生可解码性验证：调用原生 `createImageBitmap` 或 `Image()` 确认图片无损坏且宽高合法，验证完毕后立即 `close()` 释放内存。
2. **零重新编码与零分辨率缩放**：
   - 彻底停用 Canvas 绘制与编码管道，不调用 `toBlob('image/webp')`。
   - 保留原图原始宽高（4K、5K、8K 均原样保留）。
3. **内容寻址与扩展名规范**：
   - 直接使用原始文件的完整二进制流计算 SHA-256。
   - 扩展名严格由真实格式决定（JPEG 对应 `.jpg`，PNG 对应 `.png`，WebP 对应 `.webp`）。
   - 资源路径为 `assets/wallpapers/wallpaper-${hash}.${ext}`。

---

## 三、原始字节一致性测试结果

测试通过对输入的原始 Buffer 与 `prepareWallpaper` 输出、IndexedDB 缓存读取、WebDAV 上传 body 进行 SHA-256 与字节级严格对比（`assert.deepEqual`）：
- **JPEG 原图**：上传前字节、哈希与上传后完全一致，扩展名为 `.jpg`。
- **PNG 原图**：上传前字节、哈希与上传后完全一致，扩展名为 `.png`。
- **WebP 原图**：上传前字节、哈希与上传后完全一致，扩展名为 `.webp`。
- **高分辨率保持**：测试输入 3840×2160、5120×2880、6000×4000、7680×4320（8K），分辨率完全保持，不发生缩放。

---

## 四、IndexedDB 兼容情况

1. 继续使用现有的 `spacenav-wallpapers` 数据库及 `assets` 存储表。
2. 存入与读取对象均为原始 `Blob`，保存正确的真实 `mime`。
3. 保留 `key`（`${id}:${version}`）、`uploadedTo`、`lastUsed` 字段。
4. 原有 LRU 缓存清理逻辑完全保持不变。
5. 成功验证写入原图后读取的二进制字节与原文件 100% 一致。

---

## 五、WebDAV 二进制同步验证结果

1. **PUT 上传**：直接上传原始 File / Blob，`Content-Type` 与图片真实 MIME 一致（`image/jpeg`、`image/png`、`image/webp`），路径分别对应 `.jpg`、`.png`、`.webp`。
2. **GET 下载**：流式下载后校验魔数与 SHA-256，与远端原始字节完全一致后存入本地 IndexedDB。
3. **断网与容错**：模拟上传断网报错，待网络恢复后重新触发 `syncWallpaperAsset`，成功完成上传并标记已上传目标。
4. **Publication Proof 保护**：未上传成功的原图绝对不提前写入发布的同步元数据中。

---

## 六、旧数据兼容结果

1. **旧 WebP 缓存**：已有 S7.2 生成的旧 WebP 格式壁纸继续正常读取与显示，`validateWallpaperBlob` 与 `getWallpaperBlob` 均向下兼容。
2. **旧元数据与远端引用**：旧的 `.webp` 路径与 SHA-256 标识仍为合法引用，拉取同步时不发生破坏或重复下载。
3. **平滑过渡**：仅新上传的图片采用原图流程，旧壁纸无需用户重新上传或迁移。

---

## 七、自动化测试、类型检查和构建结果

```bash
npm test
npm run typecheck
npm run build
npm run verify:build
```

- **自动化测试**：`191 / 191` 全部通过（0 失败，耗时约 300ms）。
- **TypeScript 类型检查**：`tsc --noEmit` 0 错误通过。
- **生产构建**：Vite 成功构建生产包（JS: 305.60 kB，CSS: 40.99 kB）。
- **扩展规范静态验证**：`qa/verify-build.mjs` 验证通过（MV3 manifest、无内联脚本、无外部资源）。

---

## 八、尚未完成的真实设备验证项目

以下项目需在真实多设备环境进行端到端手工抽样验证：
1. 在两台真实物理机通过自有 HTTPS WebDAV 测试 4K/8K 大原图的双向同步与加载耗时。
2. 在低内存设备或移动端浏览器上验证 8K 超大壁纸首次加载与 CSS 渲染性能。
