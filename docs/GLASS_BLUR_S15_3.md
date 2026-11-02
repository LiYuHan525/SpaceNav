# SpaceNav S15.3 — 玻璃模糊独立控制与面板透明度修复交付文档

## 一、背景与问题解决

在 S15.2 中实现了主面板不透明度 (`panelOpacity: 0~100%`) 调节。但在实际测试中发现：当主面板不透明度设置为 0% 时，中央工作区面板 (`.workspace`) 区域仍然存在磨砂模糊，无法清晰透明地透射后方壁纸。

**根本原因**：
CSS 中 `.workspace` 容器固定写死了 `backdrop-filter: blur(var(--glass-blur, 8px))`（由主题定义的模糊度变量），且无论面板不透明度如何调节，玻璃模糊效果都保持生效。

**S15.3 解决方案**：
明确解耦三个独立的视觉参数：
1. **主面板底色不透明度 (`panelOpacity: 0%~100%`)**：控制中央工作区背景颜色的 Alpha 通道。
2. **主面板玻璃模糊 (`glassBlur: 0~24px`)**：独立控制主工作区背后的磨砂模糊半径，当设置为 0px 时完全禁用 `backdrop-filter`，实现 100% 清晰通透透射壁纸。
3. **壁纸自身模糊 (`wallpaperBlur: 0~20px`)**：控制底层壁纸自身的模糊虚化效果，完全不影响面板玻璃。

---

## 二、关键实现细节

1. **数据模型与默认值** (`src/data.ts`, `src/model.ts`):
   - `NavData['preferences']` 增加 `glassBlur?: number` (0~24px, 默认 8px, 步长 1px) 及 `glassBlurUpdatedAt?: number`。
   - 数据迁移 `migrateData` 采用安全清洗与约束（`clamp` 至 0~24 整数），对历史数据不强制重写无痕升级。

2. **核心逻辑与 CSS 变量** (`src/glassBlur.ts`, `src/styles.css`):
   - CSS 根级变量 `--panel-glass-blur: 8px`；
   - `.workspace` 样式绑定：`backdrop-filter: blur(var(--panel-glass-blur, 8px))` 与 `-webkit-backdrop-filter: blur(var(--panel-glass-blur, 8px))`；
   - 零模糊优化：当 `glassBlur === 0` 时，通过 `[data-panel-glass-blur="0"] .workspace` 声明 `backdrop-filter: none; -webkit-backdrop-filter: none;`，彻底消除渲染残余模糊。
   - 预览机制：`previewGlassBlur(target, blur)` 即时更新 DOM CSS 变量与属性，滑块拖拽 0 延迟渲染。

3. **防抖与输入缓冲** (`src/glassBlurDraft.ts`):
   - 实现 200ms 防抖保存，并在 `pointerup`、`blur`、`beforeunload`、`visibilitychange`、折叠面板等时机立即 flush 提交，保证高频拖动流畅与生命周期安全性。

4. **UI 控制组件** (`src/GlassBlurControls.tsx`, `src/App.tsx`):
   - 在外观设置分组中增加「玻璃模糊」调节：滑块 (0~24px, step 1px)、数值输出 (`{blur}px`)、说明文案「沿用默认材质 · 推荐 8px」以及「恢复默认」按钮。

5. **WebDAV 同步与合并** (`src/webdav.ts`):
   - `GlassBlurSyncPreferences` 接入 WebDAV payload 提取与合并逻辑；
   - 支持双端基于 `glassBlurUpdatedAt` 时间戳的 LWW (Last-Write-Wins) 确定性合并；
   - 支持空值安全继承与向后兼容。

---

## 三、测试与验收结果

1. **自动化测试**：
   - `tests/glass-blur.test.mjs` (21 项用例) + `tests/glass-blur-draft.test.mjs` (11 项用例)。
   - 全套回归测试全部通过：381 tests pass, 0 fail.
   - `npm run typecheck`, `npm run build`, `npm run verify:build` 均无错误通过。

2. **验收矩阵截图** (`qa/s153/screenshots/`):
   - Case 1: `case1-opacity0-blur0.png` (不透明度 0% + 模糊 0px，彻底清晰透视壁纸，文字保持可读性)
   - Case 2: `case2-opacity0-blur8.png` (不透明度 0% + 模糊 8px，透明磨砂玻璃)
   - Case 3: `case3-opacity0-blur24.png` (不透明度 0% + 模糊 24px，强磨砂高模糊)
   - Case 4: `case4-opacity50-blur8.png` (不透明度 50% + 模糊 8px，半透磨砂材质)
   - Case 5: `case5-opacity100-blur0.png` (不透明度 100% + 模糊 0px，纯色实心面板)
   - Case 6: `case6-opacity100-blur24.png` (不透明度 100% + 模糊 24px)
   - 主题与环境适配: `case7-dark-theme.png`, `case8-light-theme.png`, `case9-wallpaper-blur-independent.png`
   - UI 与折叠: `case10-glass-blur-ui.png`, `case11-collapse-persists.png`, `case12-narrow-800px.png`, `case13-wide-1920px.png`
