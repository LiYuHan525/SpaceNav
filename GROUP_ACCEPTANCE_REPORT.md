# 文件夹内分组交付与验收

日期：2026-10-23。扩展版本 0.2.0，数据版本 2。仅实现分组及其必要兼容基础，无 WebDAV、加密或依赖增加。

## 改动范围与文件清单

当前基础代码原为内存原型，没有真正的本地持久化、完整书签管理或拖拽。此次新增必要的数据操作和 Chrome 存储适配，沿用原有 Icon、弹窗、Space 胶囊、搜索、一级目录、固定宽度网格和列表样式；原 App 挪至独立文件以容纳分组交互，main 仅保留入口。

| 文件 | 修改内容 |
| --- | --- |
| `src/data.ts` | Group / NavData / ViewMode 类型、书签 groupId/排序/时间、双 URL 规则及初始数据兼容 |
| `src/model.ts` | 版本迁移、引用校验、分组 CRUD/排序、书签编辑/复制/移动/排序/删除、四级视图继承 |
| `src/storage.ts` | Chrome 原生 local 存储适配、预览用 localStorage、订阅变更 |
| `src/useNavigation.ts` | 异步初始化、串行写入、迁移后保存、错误重试与未保存离开提示 |
| `src/chrome.d.ts` | 使用到的 Chrome 原生 API 最小类型声明 |
| `src/App.tsx` | 在既有布局中增加分组、折叠、操作菜单、原生拖拽、书签管理、继承配置与搜索归属 |
| `src/NavigationDialog.tsx` | 复用轻量弹窗形式，处理分组/书签编辑、移动及保留书签的删除确认 |
| `src/Icon.tsx` | 既有图标组件复用；无图标依赖增加 |
| `src/main.tsx` | 原 React 启动入口，加载 App |
| `src/styles.css` | 仅补充分组标题、菜单、拖拽状态和必要存储错误样式；保持卡片固定 120px / 间距 12px |
| `public/manifest.json` | 扩展版本 0.2.0，新增 storage / favicon 权限；仍无 tabs、tabGroups 或 host 权限 |
| `package.json`、`package-lock.json` | 版本更新及 test 命令；依赖集合、版本保持不变 |
| `tsconfig.test.json`、`.gitignore` | 独立测试编译配置和临时产物忽略 |
| `tests/groups.test.mjs` | 19 项分组、书签、迁移与 URL 模型测试 |
| `tests/storage.test.mjs` | 7 项存储、迁移、错误与订阅测试 |
| `qa/verify-build.mjs` | 按新增的两个最小权限校验生产包 |
| `README.md`、`GROUP_IMPLEMENTATION_PLAN.md`、本文件 | 使用方法、实施方案、测试及边界记录 |
| `qa/group-browser-results.json`、`qa/groups-*.png` | 浏览器检查记录和双分辨率截图 |

## 数据与行为约定

- Group 使用 UUID、spaceId、folderId、order、collapsed、view、createdAt / updatedAt；未分类的 folderId 为 null，仍有明确 Space 归属。
- Bookmark 的 groupId 可空；有效分组必须与书签属于相同 Space 和目录。跨目录移动后清空 groupId，分组删除只解除关联、不删除任何书签。
- 虚拟未分组不可重命名或删除；有内容时展示，无内容时隐藏。全部空组仍保留。原生拖拽时可显示临时未分组放置区。
- 默认继承全局 → Space → Folder → Group，单个 Group 覆盖不会修改其他分组；真实 Group 与虚拟未分组的折叠状态均保存。
- 旧数据保持全部既有 ID、Space/目录及书签；旧书签迁移为未分组；旧通用 URL 填入缺失的内/外网地址，新数据不再包含通用 URL。
- 未知未来版本/读取错误不会触发初始数据覆盖。缺失或错归属的分组引用会修复为 null。迁移为可重复执行的标准化操作。
- 现有文本图标保留；自动模式使用 Chrome 原生 `_favicon` 缓存，失败回退文字，手动模式不被覆盖。实现方式依据 [Chrome 官方 favicon 文档](https://developer.chrome.com/docs/extensions/how-to/ui/favicons)。

## 自动检查

目标项目目录实际执行：

| 命令 | 结果 |
| --- | --- |
| `npm test` | 26 / 26 通过，无新增测试依赖 |
| `npm run typecheck` | 通过（build 也包含此检查） |
| `npm run build` | 通过 |
| `npm run verify:build` | 通过：MV3、本地资源、CSP、newtab、storage/favicon 权限 |

测试覆盖创建、改名、空组、折叠、删除保留、位置隔离、排序、跨组/跨目录移动、继承、孤立引用修复、ID 保留、旧 URL 迁移、损坏和未来版本拒绝、复制 ID 冲突保护，以及 Chrome/localStorage 的加载保存、读失败、容量错误和变更订阅。

## 浏览器验收

全程复用 ego 的 **Space 11 / p1**。使用 `127.0.0.1:4174` 的生产预览隔离验收数据，不向常用的 4173 预览写入测试数据。**33 / 33 检查通过**，结果见 `qa/group-browser-results.json`。

- 创建分组、重命名、空组展示与新建默认展开。
- 组内直接新增、书签菜单移组、折叠保存、刷新后数据和归属恢复。
- 折叠分组仍可搜索，结果标明目录/分组。
- Group 独立网格/列表，全局/Space/目录逐层继承与覆盖。
- 使用 ego 原生 dragAndDrop 验证分组排序、书签跨组移动、组内插入排序、移回未分组、拖至一级文件夹。
- 跨文件夹弹窗说明和 groupId 清除，未分类和普通目录均支持分组，不同 Space 不串组。
- 删除只出现一次确认，显示 3 个书签及保留说明；确认后全部 22 个验收书签仍在，组内原有书签转入未分组，无失效引用。
- 书签编辑、自定义图标、复制、单项删除无确认；双 URL 模式选择和单地址通用。
- 未分组为空时隐藏；真实旧版数据加载后保存为版本 2，ID / 书签数量保留；未来版本阻止操作且不覆盖；测试后恢复隔离验收数据。
- 拖拽顺序和独立视图刷新后恢复。

截图已逐张视觉检查，包含同目录中列表组、网格组、空组和未分组：

- `qa/groups-1440x900.png`
- `qa/groups-1920x1080.png`

两种尺寸下无页面溢出、遮挡或区域重叠；原顶部搜索框高度 34px，侧栏保持原 190px / 200px，网格卡片宽 120px、间距 12px，不为填满行而拉伸。

## 仍需人工确认的边界

- ego 本次运行的是生产网页预览，持久化走 localStorage；Chrome 原生 storage 路径已通过 API mock 测试，但没有把网页刷新测试当作实际 Chrome 重启测试。
- 请在真实 Chrome 重新加载本项目 dist，确认新增 storage / favicon 权限生效，再验收新标签页、Chrome 退出重开和原生缓存图标。自动图标在普通网页预览中按设计使用文字回退。
- 当前验证范围内未发现未修复的分组功能问题。未增加 Space/目录的完整删除与复制、WebDAV、加密等无关功能。
