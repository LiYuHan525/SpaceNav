# SpaceNav S15.2 — 主面板不透明度

日期：2026-10-29。状态：实现、自动化检查及隔离浏览器验收完成。用户恢复ego窗口后继续复用Space2（ID2），截图证据已保存。本轮独立提交包含本报告。

## 实际背景结构

`body::before` 绘制主题渐变或缓存壁纸，`body::after` 绘制壁纸遮罩；`.app-shell` 无背景。中央 `.workspace` 只有 `--glass-panel-bg` 一层底色，保留自身 backdrop-filter、边框、内侧高光、阴影和圆角，没有覆盖整块主面板的伪元素。`.content` 无独立底色；`.sidebar` 保留自己的 `--glass-sidebar-bg`，深色为14%黑、暖灰为不透明次级面板。因此调节的是主面板共用底色，侧栏仍叠加自己的原有局部材质，不提供侧栏独立不透明度。

显式设置时 CSS 使用 `rgb(from var(--glass-panel-bg) r g b / var(--panel-opacity))` 替换底色 alpha，不乘原 alpha，不设置元素 opacity。20% 和100%对应真实底色 alpha .2和1。该规则在现有 backdrop-filter 回退之后，不改变其模糊、顶部导航、边框或阴影。当前ego Chromium已实测支持relative color；不支持时保留原背景，不承诺老版本浏览器也支持该调节。

## 配置与旧数据

- `preferences.panelOpacity?: number`，有限数字夹至[0,1]；非法值、字符串、NaN、Infinity不保留。UI步长5%，范围0%～100%。
- `preferences.panelOpacityUpdatedAt?: number`，独立单调修订时间。
- 新建数据默认 .75。旧数据缺少字段时不补值，保留原主题效果：ocean/graphite无壁纸62%、有壁纸72%；deep-indigo82%；warm-gray100%。旧设置界面显示对应原比例和“沿用主题默认材质 · 推荐75%”。
- “恢复默认”清除显式值、回到主题原材质，保留清除修订时间，避免同步后旧覆盖复活。相同值/重复恢复默认返回原对象，不更新时间。
- 主题目前仅有全局偏好，没有Space主题覆盖；不透明度同样为全局，切换Space不增加覆盖。未增加Folder/Group字段。

## 预览及保存

新增 `PanelOpacityControls`，复用壁纸滑块样式，置于原外观与主题区域。滑块只更新组件自身草稿、百分比和root CSS变量，不在每次input更新App/NavData。

`panelOpacityDraft` 缓冲200ms；松开、键盘释放、失焦、关闭设置、页面隐藏及卸载均flush最终值。beforeunload捕获阶段flush，继续沿用useNavigation已有未保存保护。相同值和拖回原值不保存。收到同步属性时不丢弃未提交草稿。

提交使用 `updatePanelOpacity` → 原 `useNavigation.setData` → 原锁保护 `transactNavigation` → `chrome.storage.local`。不创建第二套存储。正常保存异步完成；不保证操作系统强制终止Chrome时仍能完成尚未发出的写入。

预览不依赖壁纸资源；没有改图片读取、压缩、缓存、Object URL或上传代码。正常提交后useWallpaper既有资源依赖key不变。未修改S14/S14.1索引；其既有缓存复用继续工作。浏览器已通过计数复核：连续5次输入仅局部组件提交，App渲染、Nav写入、壁纸Blob读取和Object URL创建均不增加，200ms防抖后只增加1次Nav写入。详见下方实测。

## 同步

新字段进入现有JSON偏好白名单、pull清洗、smartMerge、mergeRemoteIntoLocal和reconcileSyncResult。按独立修订时间取胜；远端旧数据无字段且无修订时保留本地配置。显式reset携带修订但不携带值。迟到回包不能覆盖新本地值或复活已reset值。App现有同步签名加入值及修订，最终提交沿原自动同步防抖触发；不在输入阶段发请求。

未增加远端文件、schema版本或协议，未改CAS/If-Match、AList、HTTP/HTTPS、主题/壁纸合并策略。已通过模拟fetch两设备完整push/pull验证字段；真实WebDAV服务器和物理多设备未实测。

## 自动化结果

- `npm test`：371/371通过（原357+新增14），0失败、0跳过。[日志](../qa/s152/test-output.txt)
- `npm run typecheck`、`npm run build`、`npm run verify:build`、`git diff --check`：通过。MV3为静态包检查，非真实Chrome扩展加载验收。
- 数据测试：旧数据/新默认、上下限、推荐值、非法/非数字/NaN/Infinity、越界、同值no-op、独立单调时间、reset、旧远端、迟到同步、同步稳定性。
- 实际统一存储路径：localStorage fallback串行并发写入/重读/同值不写；mock chrome.storage.local分支 .2/.75/1保存重读、reset修订保留、书签排序/主题/壁纸不变。
- 模拟WebDAV两设备JSON上传/下载，不触发壁纸文件PUT。
- 输入缓冲测试：每次立即预览且不保存，防抖只保存最后值，flush清计时器、重复flush无写入、拖回原值no-op、外来设置不丢失草稿。真实关闭/失焦DOM事件绑定待浏览器复核。

## 浏览器与截图验收

只使用隔离ego Space2（本轮ID2）、`http://127.0.0.1:4317/`与合成数据，未操作work/Space1、正式扩展存储或生产WebDAV。布局矩阵使用9 Space /26 Folder /64 Bookmark；不透明度对比使用同一壁纸和7 Bookmark以暴露底部留白。不同数据集不直接比较空间利用率。

已保存12张旧数据回退截图、32张最终截图及1张低对比问题截图，共45张；均为CSS viewport，非真实4K设备测试。

| CSS viewport | 主面板宽×高（前后相同） | 侧栏宽（前后相同） | 列表自动列数 |
|---|---|---|---|
| 800×900 | 776.0×768.7px | 170px | 2 |
| 1024×900 | 984.0×796.7px | 195px | 3 |
| 1280×900 | 1232.0×792.7px | 210px | 4 |
| 1440×900 | 1344.0×788.7px | 220px | 4 |
| 1920×1080 | 1688.0×964.7px | 235px | 4 |
| 2560×1440 | 1800.0×1330.7px | 240px | 4 |

旧配置缺失字段及显式20%分别覆盖六种视口、列表/图标共24个矩阵场景。主面板、侧栏、标题尺寸及列数与S15.1基线一致，无横向或非预期页面纵向溢出。旧数据底色字符串也与基线一致。背景alpha变了不是布局变了。[旧数据矩阵](../qa/s152/viewports.json)、[20%矩阵](../qa/s152/viewports-custom20.json)。

### 主题 / 壁纸 / 材质

- 1440×900同一合成壁纸、同一7张书签、同一折叠状态和滚动位置，深海青20/40/60/75/90/100%；石墨、暖灰、靛蓝各20/75/100%，共15张最终对比。
- computed background真实为`.2/.4/.6/.75/.9/1`，RGB保留各主题（及壁纸变体）原色。主面板元素opacity与文字、Tag、卡片均为1。
- 同一主题跨取值的面板矩形、backdrop-filter、边框、阴影、顶部底色、侧栏独立底色、书签卡片底色、壁纸URL/亮度滤镜/遮罩均相同。[数据](../qa/s152/final-opacity-scenarios.json)、[操作按钮材质](../qa/s152/control-contrast.json)、[自动断言](../qa/s152/checks.json)。
- Cover、Contain、位置15%/85%、禁用/重新启用壁纸均实测；不透明度和Object URL保持不变。无壁纸、Contain及设置800/1440另有5张截图。
- 人工查看暖灰20%发现直接落在深色壁纸上的Group标题和空状态难辨，卡片和侧栏文字正常。最终仅在启用壁纸且alpha<60%时为标题/计数/箭头、空状态、小操作入口（包含添加书签）加原主题局部材质，无新滤镜、不调整主面板底色或高度；空状态背景收至文字宽度，高度/分组排列不变。保留问题截图和修正后截图以便复核。
- 人工查看深海青20%/100%、暖灰20%修正前后、靛蓝20%、800设置、Contain定位；其余截图及几何/样式由自动读取覆盖，不宣称逐张人工查看，也不宣称任意自定义壁纸均满足WCAG对比度。

[最终截图目录](../qa/s152/screenshots/)、[旧数据截图](../qa/s152/legacy-screenshots/)、[低对比问题证据](../qa/s152/review/warm-gray-20-before-protection.png)。

### 即时预览与保存实测

在生产构建加载前安装独立浏览器计数探针，检查React根App的PerformedWork标志及原生存储/图片API调用。5次连续输入20→40→60→75→90后、计时器触发前：

| 计数 | 输入前 | 预览结束 | 防抖保存后 |
|---|---|---|---|
| React App渲染 | 6 | 6 | 9 |
| React总提交（含局部组件） | 9 | 14 | 19 |
| Nav写入 | 1 | 1 | 2 |
| 壁纸Blob读取 | 2 | 2 | 2 |
| Object URL创建 | 1 | 1 | 1 |
| PUT调用 | 0 | 0 | 0 |

这说明输入预览没有重渲染App/书签列表，最终只写一次；正常持久化确认仍会触发既有App渲染。无生产WebDAV配置，因此浏览器PUT=0仅证明该独立环境无请求，真实同步由模拟客户端测试覆盖，不冒充服务器实测。

Esc关闭设置立即提交40%，刷新后CSS恢复`.4`；原生ArrowRight改45%并持久化；重复45%既不增加写入也不改变修订。原生鼠标拖动后松开保存75%。切换主题保留值；恢复默认只清除不透明度值，书签、主题、壁纸JSON完全不变且清除修订增加。[生命周期最终记录](../qa/s152/lifecycle-retest.json)、[探针源码](../qa/s152/browser-instrumentation.mjs)。

原始[lifecycle.json](../qa/s152/lifecycle.json)也保留：最初探针在不同ego进程间reload后未注入，导致读取计数失败；后来改为同轮加载前注入并核验renderer与初始App计数，全部5项通过。这是测试探针修正，没有据此修改产品保存逻辑。

### 既有交互

Space/Folder切换、空Folder、Group折叠/展开保留全局值；图标/列表右键菜单各7项并可Esc关闭；原生列表跨行拖b15-6至b15-1前、Group手柄将开发工具移到部署后成功。内网href为10.0.0.1:8080，切外网后`cx`搜索经ArrowDown/Enter在当前页打开本地#opened，10条结果包含折叠Group书签。[交互记录](../qa/s152/interactions.json)。

物理触摸屏、屏幕阅读器、真实Chrome重启/扩展重新加载、真实WebDAV服务器/多设备未实测；不将这些项目标为通过。已验证页面刷新与mock chrome.storage.local读回，不能替代真实浏览器进程重启。

## 性能与修改文件

没有新增依赖、模糊层、滤镜、动画、图片处理或全局状态系统。每次预览只改CSS变量和局部state；浏览器计数验证无App重渲染/资源重读。未做正式帧率或CPU基准，不宣称性能提升。

产品文件：`src/PanelOpacityControls.tsx`、`src/panelOpacityDraft.ts`、`src/panelOpacity.ts`；最小接入 `src/App.tsx`、`src/data.ts`、`src/model.ts`、`src/webdav.ts`、`src/styles.css`。测试：`tests/panel-opacity.test.mjs`、`tests/panel-opacity-draft.test.mjs`、`tsconfig.test.json`。本报告及 `qa/s152/` 新证据不覆盖S13/S14/S15.1。

未修改主面板高度、侧栏宽、布局/自动列数、卡片透明度、顶部透明度、主题色、Tag色、壁纸参数、书签业务或搜索。完成本阶段独立Git Commit后停止，不继续其他外观功能。ego Space2保留独立预览供后续复用，未操作正式数据。

## 2026-10-30 下限调整

按用户最新要求将主面板背景不透明度下限从20%降至0%，5%步长、75%新用户默认值及旧数据兼容策略不变。滑块与数据清洗共用同一下限；覆盖0%清洗、同步序列化/合并及chrome.storage.local事务读回，确保0不被视为字段缺失。0%仅移除主面板底色，现有玻璃模糊、边框、局部对比度保护和书签卡片保留。历史截图仍为原验收范围，未冒充0%截图。
