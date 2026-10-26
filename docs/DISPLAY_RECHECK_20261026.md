# 展示设置复验与修复（2026-10-26）

基线：6dba1f0（S7.1 主题实现之后），开始时工作目录干净。

## 已修复

手动 WebDAV 同步的返回结果直接替换当前数据，未复用自动同步已有的展示修订保护。关闭正在同步的配置弹窗、调整展示参数，再等旧请求完成时，新参数被旧快照覆盖；其他标签页同时更改也有相同风险。

仅修改 src/App.tsx 的 WebDavDialog.onApplyData：使用函数式 setData，并调用既有 retainNewerDisplay(current, updated)。没有改动数据模型、WebDAV 协议、同步引擎、主题或页面布局。

## 复现及修复验证

在本地预览 http://127.0.0.1:4186 中操作真实 React 界面，以页面内 fetch stub 延迟测试 WebDAV GET。测试域名 display-qa.example.test，仅使用 qa 虚拟账号；没有连接真实 WebDAV。

1. 启动「立即双向同步」，暂停测试 GET。
2. 点击「完成」关闭弹窗。
3. 将文件夹列表列数由自动改为 2。
4. 释放旧 GET，等待「已完成双向智能同步」。
5. 修复前存储值为 auto；修复后为 2。
6. 再次同步期间清除列数覆盖，返回后仍为继承，刷新后保持。

证据：qa/display-recheck-20261026/manual-sync-before.json、manual-sync-after.json。

## 通过的检查

- 独立修复候选树（6dba1f0 + 本轮一行修复）：npm test 122/122 通过。
- npm run build：通过（包含 tsc --noEmit 类型检查）。
- npm run verify:build：PASS，MV3 及新标签页入口资源有效。
- git diff --check：通过。
- 本地预览 UI：列数 1/2/3/4/自动实时更新，读取实际 gridTemplateColumns 与选择一致。
- 标准密度、显示 URL、内外网 URL 切换正常。
- Esc 关闭并恢复入口焦点；Tab/Shift+Tab 在弹窗首尾循环正常。
- Global 默认值传递、Space 单字段覆盖及清除、Group 独立列数/URL 覆盖及恢复继承均通过 UI 断言。
- 模型/存储/搜索/拖拽/右键菜单数据操作、展示继承和同步修订回归全部通过现有测试。

复验期间目录出现并行搜索改动；随后共享工作目录类型检查提示 engineList、openSearchEngine 未使用。上述独立候选树类型检查和生产构建通过，未修改或纳入并行代码。

## 浏览器空间

原有「SpaceNav S1」现 ID 为 1。用户要求 Space1 留作自用后，已交还控制，并改用 Space2（ID 2）。后续验证复用 Space2。

截图暂待：ego 返回“Cannot capture a screenshot while the window is minimized.”，已交还 Space2，请用户恢复窗口后继续 1920×1080、1440×900、窄窗口和主题菜单截图。没有将旧截图当作本次结果。

## 验收边界

本轮浏览器交互使用生产构建的本地预览；未连接真实 WebDAV、未进行真实跨设备或重启 Chrome 的端到端测试。当前无新增依赖，无 UI 重构。截图及最终浏览器清理待恢复 Space2 后完成。
