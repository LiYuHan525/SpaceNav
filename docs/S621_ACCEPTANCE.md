# SpaceNav S6.2.1 验收记录

日期：2026-10-23。范围：同组书签排序、同文件夹普通 Group 排序；禁止跨分组/跨文件夹拖放。

## 实现与修改文件

- `src/App.tsx`：复用原生 HTML Drag and Drop。仅手柄启动 Group 拖拽；书签根据实际矩形贴附。拖拽期间只有临时源项/落点状态，drop 后一次调用统一排序接口。拒绝跨组/目录、虚拟分组排序及外侧空白 URL 拖放；短暂抑制源书签的拖后点击。
- `src/bookmarkDrop.ts`：沿用上一轮空白贴附计算，先确定视觉行，再确定前/后插入边。
- `src/dragSort.ts`：集中校验容器归属并调用现有排序接口；`retainNewerSorts` 在自动同步结果应用时保护请求期间产生的新排序。
- `src/model.ts`：`reorderBookmark` / `reorderGroup` 最小扩展可选 before/after 参数。最终 ID 序列不变时返回原对象，不重新编号或更新时间。真实排序为容器各项设置统一、递增时间，并更新已有 `preferences.updatedAt` 修改标记。
- `src/useNavigation.ts`、`src/storage.ts`：忽略原对象更新；事务可跳过重放后的无变化写入。初始化依旧正常保存种子/迁移数据。
- `src/styles.css`：仅源项透明度、书签竖插入线和分组横插入线，不改卡片、列数或导航布局。
- `tsconfig.test.json`、`tests/bookmark-drop.test.mjs`、`tests/sort-drag.test.mjs`、`tests/sort-sync.test.mjs`、`tests/sort-inflight.test.mjs`：几何、排序、归属边界、无变化、事务重放及同步回归。
- `docs/S621_ACCEPTANCE.md`、`qa/s621/`：最终记录、浏览器结果及截图。

未新增依赖；未修改 WebDAV 引擎/协议、数据模型、右键菜单及搜索。复用工作区已有的可选 `preferences.updatedAt`，远端数据仍为 v2。

## 自动化结果

| 检查 | 最终结果 | 证据 |
| --- | --- | --- |
| 当前完整项目 `npm test` | 93 通过、0 失败、0 跳过 | 现有搜索/模型/存储/WebDAV 测试及新增排序测试 |
| 当前完整项目 `npm run typecheck` | 通过 | TypeScript 无错误 |
| 当前完整项目 `npm run build` | 通过 | Vite 生产构建成功 |
| 当前完整项目 `npm run verify:build` | 通过 | Manifest V3、新标签页入口及打包资源静态校验 |
| 书签首尾/交换、普通组/未分组、ID/URL/图标/归属不变 | 通过 | `sort-drag.test.mjs` |
| Group 首尾、空组/折叠组、独立展示配置、内部书签顺序不变 | 通过 | `sort-drag.test.mjs` |
| 相邻无变化边/稀疏 order/自身释放不保存 | 通过 | 原对象返回；存储事务零写入 |
| 事务重新读取迁移后，重复排序不再保存 | 通过 | 书签与 Group 各一次真实写入，重放各零次 |
| 同毫秒连续排序、旧远端与新本地合并 | 通过 | 容器时间严格递增 |
| 初次自动同步不覆盖本地排序、第二设备下载 | 通过（模拟 HTTP） | `sort-sync.test.mjs` 调用既有 `syncWebDav`，fetch 为测试替身 |
| 在途旧结果不覆盖更新排序、删除不复活、较新远端胜出 | 通过 | `sort-inflight.test.mjs` |

开发期间同期搜索代码曾无法编译，并有一项搜索测试失败；同期修改完成后已重新运行当前完整项目，上述结果为最终状态。没有覆盖用户搜索代码。

## 真实扩展验收

复用 ego「SpaceNav S1」(11)，加载实际 `dist` 对应的已安装扩展 `ahaccjjplmgpedlnbkleicggonifnppc`。使用真实 `chrome.storage.local`，包装其 `set` 仅计数 `spaceNavData` 写入，并确认包装已生效。没有直接改写数据来模拟排序。

结果见 [extension-browser-results.json](../qa/s621/extension-browser-results.json)：

| 场景 | 结果 |
| --- | --- |
| 四列 A B C D / E F G，G 放到 B 前 | DOM/存储均为 A G B C / D E F；一次保存 |
| 第一个放最后、最后一个放最前 | 正确；每次一次保存 |
| 图标组、列表组、列表未分组排序及混合展示 | 通过 |
| 相邻无变化释放 | 零保存 |
| 跨组拖放 | 拒绝，零保存 |
| Group 首尾、空组、折叠组排序 | 通过；真实变化一次保存；内部书签顺序及视图保留 |
| Group 相邻无变化、未分组固定末尾 | 通过；零保存 |
| 原生取消 | `Input.cancelDragging` 得到 dragend/dropEffect=none；零保存、顺序不变 |
| 拖拽不误打开网站 | 通过；所有排序/取消后 URL 仍为扩展页 |
| 刷新后恢复 | DOM 与 Chrome 存储顺序一致 |
| 打开新标签页文档后恢复 | 导航到 `chrome://newtab/` 后扩展正常替换，排序保留 |

真实扩展响应式实测：

| 窗口 | 列表容器宽度 | 列数 | 排序/溢出 |
| --- | ---: | ---: | --- |
| 1920×1080 | 1454.67px | 4 | 通过 / 无横向溢出 |
| 1440×900 | 1144.67px | 4 | 通过 / 无横向溢出 |
| 1200×900 | 904.67px | 3 | 通过 / 无横向溢出 |
| 960×900 | 664.67px | 2 | 通过 / 无横向溢出 |
| 680×900 | 442.67px | 1 | 通过 / 无横向溢出 |

截图已打开检查：[真实扩展 1440](../qa/s621/extension-1440.png)、[真实扩展 1920](../qa/s621/extension-1920.png)。

实际扩展测试期间仅该测试页临时离线，避免向用户 WebDAV 上传验收样本。完成后通过正常界面删除测试 Space，恢复原 Space、文件夹和页面网络，重新加载移除测试包装，见 [extension-cleanup.json](../qa/s621/extension-cleanup.json)。未修改 WebDAV 账号和配置。

## 补充 Chromium 网页验收

搜索代码尚未整合时，先用临时 `ui-qa` 构建副本（本轮开始时可编译搜索 + 本阶段拖拽 + 当前 CSS/模型/保存层）完成网页验收，使用独立 localStorage 回退；不将这部分冒充扩展存储实测。

证据：[browser-results.json](../qa/s621/browser-results.json)、[1440 拖动中](../qa/s621/1440-drag.png)、[1920](../qa/s621/1920.png)、[680](../qa/s621/680.png)。另覆盖横/纵空白贴附、跨目录书签/Group 拖放拒绝、页面外侧留白、正常单击当前页打开与标签页数量不变。有效排序一次写入；原位置/自身/无变化/无效/取消均零写入。测试样本已清理。

## WebDAV 兼容及仍待验收项

1. 旧排序只改实体时间；首次同步的 `localNeverModified` 依赖 `preferences.updatedAt`，可能拉取旧远端覆盖本地排序。真实排序现在更新已有标记。
2. 容器共享递增时间避免同毫秒旧快照赢回部分排序。自动同步的两处结果应用均接入 `retainNewerSorts`，保留请求期间的新排序；不复活已删除对象，也不覆盖较新远端排序。同步引擎和格式没有改动。
3. 模拟 HTTP 上传/下载及第二设备顺序测试通过；**没有连接真实 WebDAV 服务器或另一台真实设备**。真实双设备同步仍需验收。
4. ego 在其拖拽拦截期间未投递 Esc，随后 mouse.up 仍执行 drop，因此该按键实验不作为通过证据。Chromium 原生取消已验证；**手工 Esc 和完整 Chrome 重启仍待验收**。
5. 继续沿用整条实体时间戳冲突规则。后续跨设备内容编辑携带旧 order 的复杂并发冲突，以及同步期间新增对象的保留，不在本阶段扩展规则。

## Git 提交边界

本轮开始时 HEAD 为 `9d75051`。在准备独立暂存期间，同期操作将工作区（含本轮排序实现、测试及初版证据）统一提交为 `aaabc57`（S6.3）。本轮保留该提交，没有改写历史或重新提交无关功能。

随后单独提交 S6.2.1 的最终验收更新、真实扩展证据和补充的事务重放回归测试。排序实现及两处自动同步接入已完整包含在父提交 `aaabc57` 中；旧的同步接入补丁已删除，避免误重复应用。
