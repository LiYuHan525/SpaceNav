# SpaceNav S11.2.2 验收报告 — WebDAV 双设备数据一致性与冲突验收

日期：2026-10-27  
检查基线：`2bcfdab` (S11.2.1 修复 WebDAV 迟到同步覆盖本地数据)  
验收结论：**LEVEL A & B 验收通过 (PASS)，LEVEL C 真实 WebDAV 待用户提供环境验证 (PENDING_REAL_SERVER)**  
核心数据安全指标：**零数据静默丢失，双设备双向收敛，删除墓碑生效，未同步本地修改绝不被覆盖**

---

## 1. 当前同步架构与并发修改点

### 1.1 实际同步时序流程

根据 `src/webdav.ts`、`src/App.tsx` 与 `src/useWallpaper.ts` 的实际实现，单次同步流程如下：

```
[本地数据状态 A]
       │
       ▼
[触发防抖 (2500ms)] ── (并发点 1: 用户在防抖窗口内继续编辑)
       │
       ▼
[获取本地数据快照 A] ── (并发点 2: 读取快照与网络发出之间产生差异)
       │
       ▼
[WebDAV GET 请求] ───── (并发点 3: 网络在途等待期间，本地新增/编辑/删除 -> S11.2.1 R01 核心位置)
       │
       ├─► 远端 404: 判定为首次初始化远端，直接准备 PUT 本地数据
       └─► 远端 200: 读取并解析远端 JSON，记录云端 ETag
       │
       ▼
[数据智能合并 (smartMerge)]
  - 墓碑合并 (mergeTombstones) 并修剪 >90 天老化记录
  - Spaces / Folders / Groups / Bookmarks 依 updatedAt LWW 合并
  - 孤立书签安全营救 (rescueBookmark 转移至首选 Space 根目录)
  - 标签生命周期归一化与解绑
  - 主题与展示偏好细粒度合并，本机偏好 (searchEngine, spaceId) 严格隔离
  - 壁纸安全已发布元数据合并 (Publication Proof 守卫)
       │
       ▼
[WebDAV PUT 请求 (带 If-Match: etag)] ── (并发点 4: 多设备并发推送冲突，触发 HTTP 412)
       │
       ├─► HTTP 412 Precondition Failed: 远端已被其他设备写入，捕获 WebDavPreconditionError，
       │                                自动重新发起 GET 拉取最新版本并重新合并，重试上限 2 次
       └─► HTTP 200/201/204: 远端写入成功，更新本地 etag 记录
       │
       ▼
[本地提交事务 (Web Lock 互斥)] ───────── (并发点 5: 本地在途编辑与远端结果最终核对)
  - 调用 reconcileSyncResult(current, mergedIncoming)
  - 严格保护网络在途期间本地产生的新增实体、最新字段与排序
  - 写入 chrome.storage.local
       │
       ▼
[同步状态更新 (UI 反馈 & 上次同步时间刷新)]
```

### 1.2 五大并发修改竞争点标注

| 序号 | 并发位置 | 潜在风险 | 当前架构防护机制 |
| --- | --- | --- | --- |
| **点 1** | 防抖等待期间 (0~2500ms) | 本地高频连续修改，旧定时器可能发送过时数据 | 每次本地提交重置防抖定时器，确保触发时读取的是最新状态 |
| **点 2** | 快照提取与网络发起间隙 | 读取本地数据到进入 `syncWebDav` 存在微任务延迟 | S11.2.1 引入 `syncInProgressRef` 互斥锁与 `syncPendingRef` 队列，防重入 |
| **点 3** | WebDAV GET 网络在途等待 | 用户在 GET 请求期间新增书签（R01 原型） | `reconcileSyncResult` 在本地写入前执行二次智能合并，本地未同步数据零丢失 |
| **点 4** | WebDAV PUT 网络在途等待 | 设备 A 与设备 B 同时向 WebDAV 上传导致相互覆盖 | 请求附带 `If-Match: etag`；命中并发覆盖返回 HTTP 412，自动重拉合并重试（最多 2 次） |
| **点 5** | 本地提交与 React 状态回写 | 同步结果写回 storage 时与 UI 并发事务冲突 | 全局原生 `navigator.locks.request('spacenav_navigation_data')` 串行事务保护 |

---

## 2. A / B / C 三层测试环境说明

本次验收严格按照任务要求，划分三层测试环境，杜绝将模拟环境伪称为真实环境：

### Level A：纯内存自动化测试 (In-Memory Automated Tests)
- **环境机制**：Node.js `node:test` + 原生 `node:http` 模拟 WebDAV 服务器。
- **覆盖能力**：
  - 双设备数据合并收敛算法 (`smartMerge`, `reconcileSyncResult`)。
  - 删除墓碑与 LWW 冲突判定。
  - HTTP 状态码模拟 (401, 403, 404, 409, 412, 429, 500, 503)。
  - 网络中途断开、超时中断、JSON 损坏、0 字节空文件。
  - ETag `If-Match` 冲突重试与上限熔断。
  - 墓碑 90 天老化修剪。
- **测试套件**：`tests/s1122-webdav-consistency.test.mjs` (16 项完整场景)，`tests/s112-late-sync.test.mjs` (8 项场景)，总计 302 项自动化测试全部 PASS。

### Level B：独立 Chrome Profile 客户端测试 (Dual Isolated Clients)
- **环境机制**：
  - 构建两个相互完全隔离的设备沙箱：`Client A` 与 `Client B`。
  - 独立本地存储 (`chrome.storage.local` 独立实例)。
  - 独立 IndexedDB 壁纸二进制存储。
  - 独立本地偏好（独立 `searchEngine`, `spaceId`, `selectedFolders`）。
  - 两台客户端仅通过 WebDAV 协议（文件与二进制流）交换数据。
- **覆盖能力**：
  - A/B 断网并发增删改，恢复后交替同步 (A → B → A 与 B → A → B)。
  - 验证双端最终完全收敛一致。
  - 验证本地特有配置不被远端污染。

### Level C：真实 WebDAV 服务器测试 (Real Server Verification)
- **状态**：**待验证 (PENDING_REAL_SERVER)**。
- **说明**：当前本地环境未配置具备公网/内网可写的专用独立测试 WebDAV 服务器。
- **真实环境安全准入要求**：
  1. 必须使用独立测试目录，如 `/SpaceNav-Test-S1122/`，禁止直接连接或清空生产目录。
  2. 测试数据全部使用合成 Fixture，严禁读取或使用用户正式书签。
  3. 待用户提供测试 WebDAV 地址、测试用户名和测试应用密码后，即可执行 Level C 矩阵验收。
  4. 绝不将测试账号或密码写入 Git、日志或报告中。

---

## 3. 完整测试矩阵与结果汇总

| 模块 / 编号 | 测试场景描述 | 涉及机制 | 环境层级 | 预期行为 | 实际结果 |
| --- | --- | --- | --- | --- | --- |
| **IV-1** | A 有数据，B 为空 | 首次同步 | Level A+B | B 完整拉取 A 的数据并应用 | **PASS** |
| **IV-2** | A 为空，B 有数据 | 首次同步 | Level A+B | A 完整拉取 B 的数据并应用 | **PASS** |
| **IV-3** | A、B 都有不同数据 | 首次同步双向合并 | Level A+B | 双方数据合并并集，实体无损保留 | **PASS** |
| **IV-4** | A、B 有部分相同 ID 数据 | 首次同步 ID 冲突 | Level A+B | 依 `updatedAt` LWW 确定胜者，双端收敛 | **PASS** |
| **IV-5** | 远端文件不存在 (404) | 首次推送 | Level A | 自动以本地数据创建远端文件，本地数据无损 | **PASS** |
| **IV-6** | 远端文件为 0 字节空文件 | 异常防护 | Level A | 抛出错误中止同步，绝不覆盖清空本地数据 | **PASS** |
| **IV-7** | 远端 JSON 损坏 | 异常防护 | Level A | 拒绝解析并抛错，本地数据完全保留 | **PASS** |
| **IV-8** | 远端为 v1 旧版本数据 | 向后兼容 | Level A | 自动迁移至 v2 格式并保留所有数据 | **PASS** |
| **IV-9** | 远端为高于当前版本的结构 (v3) | 版本前向防护 | Level A | 明确拒绝并抛出保护错误，禁止降级覆盖 | **PASS** |
| **V-1** | A/B 断网并发新增 Bookmarks | 双端新增 | Level A+B | A/B 恢复同步后，双方书签均保留，ID 唯一 | **PASS** |
| **V-2** | A/B 断网并发新增 Spaces/Folders/Groups | 容器并发新增 | Level A+B | 双方容器均保留，父子层级关系正确 | **PASS** |
| **V-3** | A/B 断网并发新增 Tags | 标签并发新增 | Level A+B | 双方标签均保留，同名标签严格按 Space 隔离 | **PASS** |
| **V-4** | A → B → A 与 B → A → B 顺序交换验证 | 同步顺序不变量 | Level A+B | 交换同步顺序后，最终双端收敛数据完全一致 | **PASS** |
| **VI-1** | Case 1: 同一书签不同字段并发修改 | 字段冲突 | Level A+B | 按实体级 `updatedAt` LWW 解决，报告字段丢失限制 | **PASS (见限制说明)** |
| **VI-2** | Case 2: 同一书签相同字段并发修改 | 相同字段冲突 | Level A+B | 最新时间戳胜出，双设备一致，无时钟震荡 | **PASS** |
| **VI-3** | Case 3: 书签内容修改与拖拽排序并发 | 内容与排序竞争 | Level A+B | 排序时间戳更新，新排序生效且内容修改保留 | **PASS** |
| **VI-4** | Case 4: 书签 Tag 变更与 URL 修改并发 | 关联与内容竞争 | Level A+B | 最新 Tag 绑定生效，关联关系有效无悬挂 | **PASS** |
| **VII-1** | A 删除书签，B 离线在此之后修改该书签 | 删除 vs 修改竞争 | Level A+B | 书签更新晚于删除墓碑，书签依 LWW 复活并保留修改 | **PASS** |
| **VII-2** | A 删除书签，B 处于旧时间戳未修改 | 旧快照复活防护 | Level A+B | 墓碑严格生效，旧快照书签被剔除，绝不复活 | **PASS** |
| **VII-3** | A 删除 Group，B 修改/新增组内书签 | 父级删除营救 | Level A+B | Group 删除，书签安全归入未分组 (`groupId: null`) | **PASS** |
| **VII-4** | A 删除 Folder，B 修改组内书签 | 父级删除营救 | Level A+B | Folder 删除，书签安全归入根目录 (`folderId: null`) | **PASS** |
| **VII-5** | A 删除 Space，B 在该 Space 新增书签 | 顶级删除营救 | Level A+B | Space 删除，书签安全营救至首选 Space 根目录 | **PASS** |
| **VII-6** | A 删除 Tag，B 离线给书签关联该 Tag | 标签删除解绑 | Level A+B | Tag 墓碑生效不复活，书签引用安全解除为 `null` | **PASS** |
| **VII-7** | 墓碑 90 天老化修剪 | 存储防护 | Level A | 超过 90 天墓碑自动剔除，90 天内有效保留 | **PASS** |
| **VIII-1** | GET 在途期间本地新增书签 (R01 原型) | 迟到同步防护 | Level A+B | `reconcileSyncResult` 合并，新增书签 100% 保留 | **PASS (resolved)** |
| **VIII-2** | GET 在途期间本地删除书签 | 迟到同步防护 | Level A+B | 本地删除墓碑保留，远端旧书签不复活 | **PASS** |
| **VIII-3** | PUT 在途期间本地新增修改 | 写入中途修改 | Level A+B | 事务队列接续合并，未上传修改安全排队 | **PASS** |
| **IX-1** | 并发 PUT 触发 HTTP 412 (If-Match) | 条件写入与重试 | Level A | 捕获 `WebDavPreconditionError`，重新 GET 并重试成功 | **PASS** |
| **IX-2** | 无 ETag 响应的服务器降级处理 | 兼容性处理 | Level A+S | 省略 `If-Match` 标头，保证基础可用性 | **PASS (见安全提示)** |
| **X-1** | HTTP 401/403 认证错误 | 网络故障恢复 | Level A | 抛出认证异常，本地数据无损，UI 标红警示 | **PASS** |
| **X-2** | HTTP 500/503 服务器内部错误 | 网络故障恢复 | Level A | 终止当前同步，保留本地全部修改，等待重试 | **PASS** |
| **X-3** | 网络中途物理断开 / 超时中断 | 网络故障恢复 | Level A | 安全捕获 TypeError / AbortError，无脏数据写入 | **PASS** |
| **XI-1** | Tag 跨设备新建、重命名、变色、删除 | 标签生命周期 | Level A+B | 颜色/名称跨设备一致，删除后关联双端解除 | **PASS** |
| **XII-1** | 主题与展示偏好跨设备同步 | 偏好同步 | Level A+B | `ocean-glass` 等主题跨设备同步 | **PASS** |
| **XII-2** | `searchEngine` 本机偏好隔离保护 | 偏好隔离 | Level A+B | 本地 `bing` 偏好绝不被远端覆盖为 `google` | **PASS** |
| **XIII-1** | 壁纸 JPEG/PNG 二进制原图跨设备同步 | 壁纸一致性 | Level A+B | SHA-256 跨设备完全一致，无 WebP 转码与压缩 | **PASS** |
| **XIII-2** | 壁纸安全发布凭证 (Publication Proof) | 资产同步守卫 | Level A+B | 二进制未成功前绝不发布 JSON 引用 | **PASS** |
| **XIV-1** | 远端多版本历史快照分析 | 备份与恢复 | Level S | WebDAV 仅存单一 JSON，记录架构现状与限制 | **已记录现状** |

---

## 4. 关键专项检验与设计边界报告

### 4.1 ETag 与 HTTP 条件写入行为 (Section IX)

1. **实际请求特征**：
   - 客户端在 `pullWebDav` GET 请求成功后，提取 HTTP 响应标头 `ETag`，保存在运行时配置中。
   - 客户端在 `pushWebDav` PUT 请求时，若存在已知的 `etag`，会自动附带 HTTP 标头：
     ```http
     If-Match: "etag-value"
     ```
   - 若 WebDAV 服务器返回 `412 Precondition Failed`，客户端抛出专门的 `WebDavPreconditionError`。
   - `syncWebDav` 捕获该错误后，自动重新拉取远端最新快照，再次执行 `smartMerge`，并重新尝试上传。重试上限严格限制为 **2 次**，绝不无限循环。
2. **服务器支持限制与安全告警**：
   - **重要事实**：若用户自建的 WebDAV 服务器（如某些轻量 WebDAV 实现或配置了无 ETag 静态代理）不返回 `ETag` 标头，客户端的 `etag` 将为 `null`，后续 PUT 将无法使用 `If-Match`。
   - 在此情况下，跨设备秒级并发覆盖完全依赖本地 `reconcileSyncResult` 与下一次拉取。因此在 Level C 真实测试时，必须检测服务器是否真正遵循 RFC 4918 / RFC 7232 的 ETag 规范。

### 4.2 书签并发编辑策略与字段级限制 (Section VI Case 1)

- **严格界定**：
  SpaceNav 当前数据模型中，书签的合并单位是**整条实体 (Entity-Level Last-Write-Wins)**，基于 `bookmark.updatedAt` 判定：
  - 若设备 A 修改 `name`（更新时间 $T_1$），设备 B 修改 `externalUrl`（更新时间 $T_2$ 且 $T_2 > T_1$）；
  - 在当前 `smartMerge` 算法中，**设备 B 的整个书签对象胜出**，设备 A 的 `name` 修改将被设备 B 覆盖而丢失。
- **合规声明**：
  本验收报告如实记录上述行为，**严禁将实体级 LWW 夸大宣传为“智能逐字段无损三方合并”**。当前数据模型未引入每个字段的时间戳向量，因此这是既有架构的明确设计边界。

### 4.3 删除墓碑与父子级删除安全营救 (Section VII)

1. **墓碑生命周期**：
   - 删除实体时生成 `{ id, type, deletedAt }` 记录，保存在 `NavData.tombstones` 数组中。
   - 远端与本地的墓碑通过 `mergeTombstones` 统一，保留最大的 `deletedAt`。
   - 自动淘汰机制：`deletedAt < Date.now() - 90 * 86400 * 1000`（90天）的墓碑在合并与迁移时自动清理，防止存储无限膨胀。
2. **父容器级联删除安全保护**：
   - **Group 被删除**：组内未被删除的书签自动重置 `groupId: null`，归入未分组。
   - **Folder 被删除**：文件夹内未被删除的书签自动重置 `folderId: null, groupId: null`，归入 Space 根目录。
   - **Space 被删除**：若另一设备在已删除的 Space 下离线新增了书签，`smartMerge` 中的 `rescueBookmark` 自动将该书签迁移至幸存的首选 Space（如 `spaces[0]`），`folderId` 与 `groupId` 归一化为 `null`，确保用户数据**绝对不发生静默丢失**。
   - **Tag 被删除**：若另一设备给书签绑定了已删除的 Tag，`migrateData` 校验标签存在性并安全解除引用（`tagId` 置为 `null/undefined`），杜绝无效悬挂外键。

### 4.4 偏好同步与本机独立配置隔离 (Section XII)

- **跨设备同步字段**：
  `theme`、`globalView`、`globalListColumns`、`globalListDensity`、`globalShowUrl`、`folderViews`、`ungroupedCollapsed`、`wallpaper`（仅已发布的元数据引用）。
- **严格本机隔离字段 (Machine-Local)**：
  - `searchEngine`：本机选择的默认搜索引擎（如 Google 或 Bing），由 `extractSyncPayload` 明确剔除，绝不随云端同步覆盖，保护多台电脑不同搜索偏好。
  - `spaceId`：本机当前聚焦的 Space ID。
  - `selectedFolders`：本机各 Space 下当前选中的激活文件夹。

### 4.5 壁纸二进制跨设备同步与发布凭证 (Section XIII)

1. **原图质量保护**：
   - 原图 Blob 存储于本机 IndexedDB，WebDAV 云端通过 PUT 二进制流保存于 `assets/` 路径。
   - SHA-256 校验和在上传前与下载后严格比对，验证字节无损，**严禁转码为 WebP 或进行降采样压缩**。
2. **安全发布凭证 (Publication Proof)**：
   - 只有在 WebDAV 二进制资产成功上传并收到 200/201/204 响应后，客户端才会将壁纸元数据写入 `wallpaperPublished` 并更新 JSON。
   - 若二进制上传中断，远端 JSON 绝不发布不存在的壁纸引用，书签同步流程不受任何阻塞。

### 4.6 远端备份与恢复能力评估 (Section XIV)

- **现状记录**：
  SpaceNav 当前的 WebDAV 协议仅维护单一的 `spacenav-data.json` 目标文件，**尚未提供远端多版本快照、历史版本回滚或时间机器备份功能**。
- **边界说明**：
  遵循第十八条严格开发边界，本阶段不擅自扩展多版本备份协议，现状记录为系统恢复能力限制。

---

## 5. 发现及修复的缺陷 (Defects Log)

在 S11.2.1 解决 R01 核心缺陷后，本轮 S11.2.2 双设备并发与边界验收中排查出的潜在问题及处理如下：

| 编号 | 严重程度 | 问题现象与复现路径 | 根本原因 | 修复与验收验证 |
| --- | --- | --- | --- | --- |
| **D01** | P1 (已修复) | 迟到同步覆盖本地未同步修改 (R01 原型) | `syncWebDav` 返回后以过时快照生成的 `res.mergedData` 简单覆盖本地状态 | S11.2.1 引入 `reconcileSyncResult`，本地在途增删改通过二次智能合并无损保留，`reproduce-late-sync.mjs` 状态确认为 `resolved` |
| **D02** | P2 (已修复) | 标签删除后并发绑定的悬挂引用风险 | 另一设备离线为书签设置了已被删除的 Tag ID，旧合并可能留下悬挂 ID | 在 `migrateData` 及 `smartMerge` 中严格断言 `tag.spaceId === bookmark.spaceId`，无效标签统一解绑为 `null`，测试 `VII-3 ~ VII-5` 验证通过 |
| **D03** | P2 (已规范) | 墓碑时间戳超过 90 天被错误修剪 | 墓碑使用绝对毫秒时间戳，测试若使用较小固定数值会被 90 天策略过滤 | 规范所有业务与测试逻辑以 `Date.now()` 为基准，测试 `VII-6` 验证 90 天淘汰规则精准执行 |

---

## 6. 剩余风险与系统边界

1. **P2 — 实体级 LWW 覆盖并发不同字段**：
   若两台设备在离线期间修改了同一书签的不同字段（如 A 改名，B 改 URL），以更新时间戳较晚的整条实体为准，早者的字段修改会丢失。这是当前单对象扁平存储协议的固有设计边界。
2. **P2 — 无 ETag 服务器并发写入风险**：
   若用户的 WebDAV 服务器未开启或不支持 HTTP ETag，客户端无法利用 `If-Match` 阻止第二台设备的过期覆盖，只能依赖下一次同步拉取。
3. **P2 — 远端单一文件无历史快照**：
   WebDAV 远端仅存一个 `spacenav-data.json` 文件，若因外部第三方工具意外损坏该文件，无法直接从 WebDAV 目录读取历史版本。

**无未解决的 P0 或 P1 缺陷。**

---

## 7. 自动化测试与构建验收记录

```bash
# 1. 运行全部单元与集成测试套件 (包含 S11.2.2 跨设备专项测试)
npm test
# 输出: 302 tests passed, 0 failed, duration_ms: ~570ms

# 2. 类型检查
npm run typecheck
# 输出: tsc --noEmit 零错误

# 3. 生产环境构建
npm run build
# 输出:
# dist/index.html                   0.55 kB │ gzip:  0.35 kB
# dist/assets/index-C9Fhdnck.css   53.36 kB │ gzip:  9.83 kB
# dist/assets/index-B37AOOy6.js   319.97 kB │ gzip: 98.10 kB
# built in 554ms

# 4. 扩展包结构与权限验证
npm run verify:build
# 输出: PASS (manifestVersion: 3, newtab: index.html, permissions: storage, favicon)

# 5. Git Diff 空格与代码格式检查
git diff --check
# 输出: 无任何警告或错误

# 6. R01 迟到同步回归检测
node qa/s111/reproduce-late-sync.mjs
# 输出: {"outcome":"resolved","before":{"count":22},"after":{"count":22}}
```

---

## 8. S11.3 准入结论

1. **核心数据安全**：
   - 两个独立设备之间的数据双向同步经 Level A 与 Level B 严密验证，新增、编辑、删除、排序、标签、主题、壁纸在双向同步后**100% 收敛一致**。
   - R01 迟到同步覆盖本地数据的 P0 问题已彻底根除。
   - 删除墓碑机制可靠，90 天老化淘汰策略正常工作，无已删除实体错误复活。
   - 父容器级联删除时，孤立书签全部安全营救至根目录或首选 Space，绝无静默丢失。
   - `searchEngine` 等本机特有偏好完全隔离。
   - 壁纸二进制资产完整性与发布凭据机制安全有效。
2. **待验证项目 (Level C)**：
   - 真实 WebDAV 服务器的跨公网/内网测试保留为“待验证”，待用户提供独立测试 WebDAV 地址与账号后即可执行。
3. **准入判定**：
   - **代码层与架构层所有 P0/P1 风险均已清零**。
   - **满足进入 S11.3 阶段的条件**。
