# SpaceNav S11.2.3 验收报告 — 自建 WebDAV 真实服务器兼容性、数据安全与双设备同步验收

日期：2026-10-28  
检查基线：S11.2.2（302 项自动化测试全绿通过）  
目标服务器：用户自建局域网 WebDAV（AList V3）`http://192.168.50.250:5244/dav/本地/同步/`  
验收阶段：Level C 真实服务器验收  
核心判定：
- **真实客户端双向数据同步与收敛性：PASS**
- **壁纸（JPEG/PNG/WebP）、主题、显示偏好无损同步：PASS**
- **双独立 Chrome Profile 浏览器实例跨端协同：PASS**
- **异常恢复与本地数据保护防线（空文件/坏JSON/401/断网）：PASS**
- **真实服务器并发条件写入防护（If-Match / If-None-Match / 并发 PUT）：FAIL (CRITICAL CONCURRENCY RISK)**

---

## 一、真实服务器画像与特征识别

在进入数据同步验收之前，首先对目标 WebDAV 服务器执行了深度的协议探针与版本特征识别（对应测试脚本 `qa/s1123/01-server-probe.mjs`）：

```
[WebDAV Server Profile]
- 目标 URL: http://192.168.50.250:5244/dav/本地/同步/
- 网络类型: 局域网内网 HTTP 服务
- 服务器软件指纹: AList V3 (探针识别到 <meta name="generator" content="AList V3">)
- HTTP OPTIONS 响应:
    DAV: 1, 2
    Allow: OPTIONS, LOCK, DELETE, PROPPATCH, COPY, MOVE, UNLOCK, PROPFIND
    Server 响应头: (未提供，被反向代理或内部隐匿)
- 账号鉴权能力: Basic Auth (账号/密码均由用户安全提供，全程隔离存储于未跟踪环境变量中)
- 权限特征:
    ✔ GET / HEAD: 正常响应 (HTTP 200)
    ✔ PUT: 正常支持文件上传与覆盖 (HTTP 201 / 200)
    ✔ MKCOL: 支持集合目录创建 (HTTP 201)
    ✔ PROPFIND: 支持 WebDAV 目录多状态遍历 (HTTP 207 Multi-Status)
    ✖ DELETE: 受限拒绝 (HTTP 403 Forbidden，测试账号对该存储策略无删除权限)
```

> [!NOTE]
> **关于 DELETE 403 Forbidden 的影响评估**：  
> SpaceNav 的数据同步机制采用分布式逻辑墓碑（Tombstones，`deletedAt` 时间戳）设计，实体删除操作只会在 JSON 内生成墓碑标记，**不会、也不需要**向 WebDAV 发送 HTTP `DELETE` 动词。因此，该权限限制对 SpaceNav 正常的跨设备同步无任何负面影响。

---

## 二、安全隔离与根边界保护确认

用户自建服务器在 `http://192.168.50.250:5244/dav/本地/同步/` 根路径下**已存在正在运行的生产数据**：
- `/dav/本地/同步/spacenav-data.json`（现存生产快照）
- `/dav/本地/同步/assets/`（现存壁纸资源目录）

为贯彻“**严禁破坏现有生产环境数据**”的铁律，本次 S11.2.3 验收执行了严格的安全隔离策略：
1. **测试目录隔离**：通过 `MKCOL` 在根目录下创建了完全独立的子目录：  
   `http://192.168.50.250:5244/dav/本地/同步/SpaceNav-Test-S1123/`
2. **自动化代码防线**：在测试辅助模块 `qa/s1123/auth-helper.mjs` 中设置了硬编码断言守护：
   ```javascript
   assert(url.includes('SpaceNav-Test-S1123/'), 'CRITICAL SAFETY VIOLATION: Refusing to operate outside test directory!');
   ```
3. **安全核对结果**：全套自动化测试执行完成后，经 `PROPFIND` 再次核对父目录，父级 `spacenav-data.json` 与 `assets/` 保持完全未被触碰状态，零误伤、零覆盖。

---

## 三、HTTP / WebDAV 协议兼容性与实测矩阵

通过执行 `qa/s1123/02-protocol-tests.mjs` 对真实 AList WebDAV 服务器进行了 6 项核心协议深度实测：

| 编号 | 测试用例 | 预期行为 (RFC 4918 / 7232) | 真实服务器实际表现 | 实测判定 |
| :--- | :--- | :--- | :--- | :--- |
| **Case 1** | 基础 WebDAV 动词支持 | PUT(201), GET(200), HEAD(200), PROPFIND(207), MKCOL(201), DELETE(204) | PUT(201), GET(200), HEAD(200), PROPFIND(207), MKCOL(201), DELETE(403 Forbidden) | **FAIL** (DELETE 权限被拒) |
| **Case 2** | ETag 生成与变更 | 每次更新内容后，服务器返回的新 ETag 应与旧 ETag 产生变动 | GET 返回 ETag；内容更新后 ETag 由 `"6ae1a8eb-13"` 变为 `"6ae1a8eb-3b"` | **PASS** |
| **Case 3** | `If-Match` 条件写入与过时拒绝 | 携带过时/不匹配的 ETag 发起 PUT，服务器必须返回 `412 Precondition Failed` 拒绝覆盖 | **服务器完全忽略 If-Match 头部，直接返回 201 Created 并强行覆盖了远端数据！未返回 412！** | **FAIL (CRITICAL RISK)** |
| **Case 4** | `If-None-Match: *` 冲突防护 | 对已存在资源发起带 `If-None-Match: *` 的 PUT，应返回 `412` 阻止新建覆盖 | **服务器完全忽略 If-None-Match 头部，直接返回 201 Created 覆盖了已存在文件！** | **FAIL** |
| **Case 5** | 真实并发 PUT 竞态 (Simultaneous PUT) | 双客户端基于相同旧版本并发提交，后到达者应被服务器 412 拦截拒绝 | **后到达者直接返回 201 Created 强行覆盖了先到达者的写入，无任何冲突提示！** | **FAIL** |
| **Case 6** | ETag 可靠性与服务端并发能力判定 | ETag 必须在写入时作为乐观并发锁生效 | **ETag 仅具有只读哈希属性，服务端并未在写操作中作为条件锁执行。不可作为远端并发保护锁！** | **FAIL** |

### 协议实测技术细节剖析

#### 1. 关于 If-Match 忽略的抓包与复现分析
在标准 WebDAV / HTTP 规范中，客户端防止多端并发冲突的标准做法是：
`PUT /path HTTP/1.1` 携带 `If-Match: "6ae1a8eb-11"`。若远端文件已被其他设备修改为 `"6ae1a8eb-3b"`，服务器应比对该 ETag 并拒绝本次写入（返回 `412 Precondition Failed`）。  
但在 AList V3 的 Golang WebDAV handler 实现中：
- AList 底层挂载的是各种本地或云端存储驱动，其内部 HTTP 路由层并未实现针对 `If-Match` 和 `If-None-Match` 的前置检查逻辑。
- 只要账号具备上传权限，PUT 请求将直接穿透到底层存储驱动写入，导致基于 HTTP 条件头的乐观锁完全失效。

#### 2. 关于 WebDAV LOCK 机制的探测
我们进一步探测了 AList 的 WebDAV `LOCK` 能力（`qa/s1123/test-lock.mjs`）：
- 尽管 `OPTIONS` 响应声明支持 `LOCK`，且发出 `LOCK` 请求能成功获取 Lock-Token；
- 但在无 Lock-Token 的情况下直接发出 `PUT` 请求，服务器**依然返回 201 Created 顺利写入**！
- 这表明 AList 的 WebDAV 实现并未对资源加锁状态在 PUT 路径上进行严格的 Token 校验。

> [!CAUTION]
> **红线警示（严禁作弊）**：  
> 根据 S11.2.3 规范，由于真实服务器 AList V3 忽略 `If-Match` 且无法阻断并发 PUT 覆盖，**多设备极端并发写入安全绝对不能判定为 PASS！**

---

## 四、双 Chrome Client 真实浏览器隔离验收

为验证真实浏览器环境下的双端运行表现，执行了端到端自动化验收脚本 `qa/s1123/05-dual-chrome-e2e.mjs`：

```
                    [AList WebDAV 真实服务器]
                   /                         \
           HTTP PUT / GET                  HTTP PUT / GET
                 /                             \
        ┌───────────────┐               ┌───────────────┐
        │ Chrome Client │               │ Chrome Client │
        │   Profile A   │               │   Profile B   │
        │   Port 9223   │               │   Port 9224   │
        └───────────────┘               └───────────────┘
```

### 1. 运行环境配置
- **Client A**：独立用户数据目录 `scratch/chrome-profile-a`，调试端口 9223。
- **Client B**：独立用户数据目录 `scratch/chrome-profile-b`，调试端口 9224。
- **通信与驱动**：Node.js 通过 Chrome DevTools Protocol (CDP) WebSocket 独立连接两台浏览器的 Runtime 域。

### 2. 双端流转执行记录
1. **独立存储初始化**：清空两台浏览器的 `localStorage`，验证二者相互完全隔离，配置与数据均为空。
2. **Client A 初始同步**：写入真实 WebDAV 配置，页面重新加载，初始同步成功拉取云端基础快照。
3. **Client A 新增实体并上传**：
   - Client A 本地新增书签 `Chrome A Synthetic Bookmark`（`id: bm-chrome-a-01`）；
   - 触发 SpaceNav 自动同步，成功推送到真实 WebDAV（状态：`success 检测到远程设备已有数据，已自动同步到本地`）。
4. **Client B 启动拉取**：
   - Client B 写入相同配置，页面加载启动；
   - 自动同步触发，从真实 WebDAV 拉取；
   - **验证结果**：Client B 成功接收到 Client A 创建的书签 `Chrome A Synthetic Bookmark`（`hasBmFromA: true`，书签总数达到 55）。
5. **Client B 本地新增并推送**：
   - Client B 本地新增书签 `Chrome B Synthetic Bookmark`（`id: bm-chrome-b-01`）；
   - 触发自动同步并成功写入真实 WebDAV。
6. **Client A 接收并收敛**：
   - Client A 触发同步并拉取；
   - **验证结果**：Client A 成功合并接收到 Client B 的书签（`hasBmFromB: true`，书签总数达到 56）。
7. **结论**：**双 Chrome 浏览器在真实 WebDAV 通信下完成全自动双向数据收敛，判定为 PASS**。

---

## 五、双设备书签、目录、Tag 双向同步验收

在真实 WebDAV 服务器的测试目录中，通过 `qa/s1123/03-real-bidirectional-sync.mjs` 对 Section VII & VIII 规定的业务场景进行了全量测试：

### 1. 基线双端顺序同步（A -> WebDAV -> B -> WebDAV -> A）
- Client A 初始化推送到真实服务器；
- Client B 首次拉取，成功获取并应用远端全部实体；
- Client B 新增书签 `bm-b-01`，触发智能合并并推送；
- Client A 再次同步，成功拉取并应用 `bm-b-01`；
- **结果**：双端实体完整保留，无一丢失，判定为 **PASS**。

### 2. 并发独立增量（A 增 X，B 增 Y）
- 设备 A 在离线/本地新增书签 `bm-a-concurrent`；
- 设备 B 同时新增书签 `bm-b-concurrent`；
- 设备 A 先推送至云端；设备 B 随后同步（触发拉取 -> smartMerge -> 推送）；
- 设备 A 随后拉取；
- **结果**：合并后 A 与 B 的两个书签均完整存在，各自分配的 Space/Folder 映射完好，判定为 **PASS**。

### 3. 同一书签并发编辑的 LWW（Last-Write-Wins）冲突裁决
- A 与 B 同时修改同一书签 `bm-shared-edit` 的名称与外部链接；
- 设备 A 设置 `updatedAt = T`，设备 B 设置 `updatedAt = T + 1000`；
- 双端同步合并；
- **结果**：最终两端均确定性收敛至设备 B 提交的最新数据（名称与链接均更新为 B 的修改），判定为 **PASS**。

### 4. 删除标记（Tombstones）与离线修改仲裁
- **场景 A（修改复活已删除）**：设备 A 删除了书签 `bm-deleted-01`（生成删除墓碑 `deletedAt = T`）；设备 B 在离线状态下编辑了该书签并更新了时间戳（`updatedAt = T + 1000`）。同步后，因修改时间晚于删除时间，书签被成功保留并复活，修改内容完整保留。
- **场景 B（旧数据不复活）**：设备 B 的时间戳早于删除时间戳（`updatedAt < deletedAt`）。同步后，该书签保持删除状态，未被陈旧数据复活。
- **结果**：墓碑合并与生命周期规则严格生效，判定为 **PASS**。

### 5. 容器删除与书签安全营救（Orphan Rescue）
- **场景 A（分组删除）**：设备 A 删除了分组 `grp-parent`，设备 B 在该分组内添加或修改了书签。同步合并后，分组被正常删除，组内书签被安全营救为未分组（`groupId: null`），无静默丢失。
- **场景 B（标签删除）**：设备 A 删除了标签 `tag-urgent`，设备 B 的书签绑定了该标签。同步合并后，标签被删除，书签的 `tagId` 被自动解绑为 `undefined`，书签自身完全保留。
- **结果**：引用关系自愈健全，无任何悬挂孤儿，判定为 **PASS**。

### 6. 同步中在途本地输入零丢失（S11.2.1 R01 回归防线）
- 模拟网络在途（WebDAV GET 响应已到达但合并事务尚未提交）期间，用户在本地新增了书签 `bm-inflight-local-input`；
- 事务提交阶段通过 `reconcileSyncResult` 进行原子级差异合流；
- **结果**：云端变更成功合入，且在途本地输入完好保留，100% 杜绝了 S11.2.1 发现的覆盖风险，判定为 **PASS**。

### 7. 倒序对称性验证（Symmetry & Convergence）
- 执行倒序流转：B 修改 -> 同步 -> A 拉取 -> A 修改 -> 同步 -> B 拉取；
- **结果**：无论以哪一端作为同步发起源，最终两端数据状态完全对称一致，哈希收敛，判定为 **PASS**。

---

## 六、主题与壁纸真实同步验收

通过 `qa/s1123/04-real-wallpaper-theme.mjs` 对真实 WebDAV 环境下的主题、本机偏好隔离与多格式二进制壁纸同步进行了验收：

### 1. 主题与偏好同步
- **主题双向漫游**：Client A 切换为 `ocean-glass`，Client B 同步后立即呈现 `ocean-glass`；Client B 切换为 `graphite-glass`，Client A 随之漫游。
- **本机独立偏好隔离**：Client A 的搜索引擎设为 `bing`，Client B 的搜索引擎设为 `google`。多次全量同步后，双方的 `searchEngine` 保持各自独立，绝对不随云端漫游覆盖。
- **全局展示偏好漫游**：修改全局密度 `globalListDensity: 'compact'` 与列数 `globalListColumns: 3`，远端设备无损同步。
- **判定**：**PASS**。

### 2. 真实壁纸二进制原图传输（SHA-256 零损校验）
针对 SpaceNav 支持的三种壁纸图像格式，分别生成真实二进制图像载荷并执行上传与下载：

| 图像格式 | 原始字节大小 | 本地 SHA-256 哈希 | 远端下载 SHA-256 哈希 | 零转码校验 | 判定 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **JPEG** | 149 Bytes | `599f17163dd99a28...` | `599f17163dd99a28...` | 100% 一致 | **PASS** |
| **PNG** | 68 Bytes | `431ced6916a2a21a...` | `431ced6916a2a21a...` | 100% 一致 | **PASS** |
| **WebP** | 34 Bytes | `86be52bdb7547413...` | `86be52bdb7547413...` | 100% 一致 | **PASS** |

实测证明：AList V3 对 WebDAV 二进制资产存储保持了完全的透明性，无任何服务端二次压缩、无 EXIF 篡改、无格式强制转码。

### 3. 发布证明守卫（Publication Proof Guard）
- **未确认壁纸隔离**：当壁纸文件仍在本地上传中或上传失败时，`extractSyncPayload` 强制剔除未确认壁纸字段，远端 JSON 中 `wallpaper` 保持为 `undefined`，绝不提前广播。
- **确认后安全广播**：只有当二进制文件在 WebDAV 存储确认成功并拿到本地凭证后，元数据才随 JSON 同步广播。
- **判定**：**PASS**。

---

## 七、异常恢复与容错验收

通过 `qa/s1123/06-exceptions-recovery.mjs` 对各种网络与服务器异常进行了真实与模拟覆盖验收：

| 异常场景 | 触发方式 | 客户端防御行为 | 本地数据状态 | 判定 |
| :--- | :--- | :--- | :--- | :--- |
| **HTTP 401** | 提供错误密码向真实 WebDAV 发起请求 | 抛出 `WebDavAuthError: WebDAV 认证失败，请检查账号密码。`，UI 给出明确红字提示 | 本地数据完全未受破坏 | **PASS** |
| **HTTP 403** | 向真实服务器发起无权限的 DELETE 请求 | 抛出 `WebDavHttpError: 403 Forbidden`，安全中断流程 | 本地数据安全 | **PASS** |
| **HTTP 404** | 拉取不存在的文件路径 | 返回 `null`，平滑进入首次初始化推送流程 | 本地数据安全 | **PASS** |
| **HTTP 412** | 模拟条件头拒绝响应 | 抛出 `WebDavPreconditionError`，系统自动捕获并执行重新拉取重试 | 本地数据安全 | **PASS** |
| **0 字节空文件防清空** | 真实服务器远程文件内容为 0 字节 | 抛出 `WebDavEmptyRemoteError: WebDAV 远程数据文件内容为空，为防止数据被覆盖，已中止同步。` | **成功阻断！本地有效书签未被清空** | **PASS** |
| **损坏 JSON 防覆盖** | 真实服务器远程文件为损坏文本 `{corrupt` | 抛出 `WebDavCorruptRemoteError: WebDAV 远程数据文件已损坏（无法解析为有效 JSON），已保留本地数据。` | **成功阻断！本地数据安全保留** | **PASS** |
| **网络断开 / 假死超时** | 指向不可达局域网 IP (`192.168.254.254`) | `AbortController` 在 2000ms 内强制中止，抛出超时异常，无内存泄漏与挂起 | 本地数据安全 | **PASS** |
| **HTTP 429 / 500 / 503** | 模拟服务端限流与内部崩溃 | 抛出相应 HTTP 状态码异常，中止写入流程 | 本地数据安全 | **PASS** |

---

## 八、真实服务器数据安全与并发风险深度剖析

### 1. 核心风险根因：AList V3 的协议缺损
在 S11.2.2 阶段，我们在本地 Mock 环境中验证了标准的 WebDAV 规范（即支持 `If-Match` 乐观锁并在 ETag 不一致时返回 HTTP 412）。  
然而，在本次 S11.2.3 真实服务器（AList V3）验收中，我们发现了如下客观事实：
1. **AList 在写入（PUT）路径上完全不校验 `If-Match` 与 `If-None-Match`**；
2. **AList 即使开启了 `LOCK`，但对没有带 Lock-Token 的普通 PUT 并不进行互斥阻断**。

### 2. 极端并发写入时的数据流演变与影响评估
假设设备 A 与设备 B 在**同一秒钟之内**各自离线新增了书签，并在毫秒级的时间差内同时发起同步：

```
[设备 A] (持有本地新数据 + 旧 ETag) ─── PUT (If-Match: old) ───► [AList 服务器] (写入成功，保存 A 的版本)
                                                                       ▲
[设备 B] (持有本地新数据 + 旧 ETag) ─── PUT (If-Match: old) ──────────┘ (AList 忽略 If-Match，直接覆盖为 B 的版本！)
```

- **远端快照视角**：在这一瞬间，AList 上的 `spacenav-data.json` 只有设备 B 的数据，设备 A 的数据在远端快照上被临时覆盖。
- **本地客户端视角**：
  - 设备 A 本地依然拥有完整的数据（因为 SpaceNav 写入本地采用乐观先行策略，且有事务保护）。
  - 当设备 A 稍后（例如 2.5 秒后或用户切换标签页触发 `focus` 唤醒）再次执行同步时，设备 A 会从云端拉取设备 B 的快照，并在本地执行 `smartMerge` 与 `reconcileSyncResult`。
  - **最终结果**：在下一次同步循环中，设备 A 会把自己的本地修改与云端 B 的修改再次融合，并作为全新版本推回云端，**实现最终一致性（Eventual Consistency）**。
- **极端危险窗口**：如果设备 A 在完成二次推回之前，本地浏览器缓存被用户彻底清除（例如卸载重装），那么设备 A 在云端被覆盖的那部分改动将无法找回。

### 3. SpaceNav 客户端在现有架构下提供的安全防线
为了在服务端缺乏并发锁的情况下最大程度保护用户数据，SpaceNav 已经实现了多道端侧防线：
1. **2500ms 本地输入防抖**：大幅减少高频并发上传的概率；
2. **多标签页 Web Locks 串行化**：同设备多标签页内部绝无并发冲突；
3. **标签页激活（Focus）与网络恢复（Online）即时唤醒**：一旦切回页面立即拉取最新版本合并，缩小冲突窗口；
4. **分布式逻辑墓碑（Tombstones）**：防止已删除项目因旧快照重新复活；
5. **本地未提交数据免疫（Reconcile 防线）**：任何网络拉取绝不会覆写本地尚未同步的新数据。

---

## 九、逐项验收结论汇总

根据 S11.2.3 验收规范，对各项指标进行逐一明确标记（PASS / FAIL / BLOCKED / NOT_TESTED）：

| 序号 | 验收项目 | 验收范围 | 结论 | 备注说明 |
| :---: | :--- | :--- | :---: | :--- |
| 1 | **服务指纹与探针** | AList V3 特征、HTTP 头、认证机制 | **PASS** | 准确识别服务版本与权限边界 |
| 2 | **测试目录安全隔离** | `SpaceNav-Test-S1123/` 独立运行 | **PASS** | 父级现存生产数据 100% 零修改、零破坏 |
| 3 | **WebDAV 基础方法** | GET / PUT / HEAD / PROPFIND / MKCOL | **PASS** | 核心数据读写方法完全可用 |
| 4 | **WebDAV DELETE 方法** | 远端物理文件删除 | **FAIL** | 账号权限受限 (403)，但不影响应用同步 |
| 5 | **ETag 生成与更新** | 资源变更后 ETag 重新计算 | **PASS** | GET 响应包含 ETag 且内容更新后哈希变动 |
| 6 | **If-Match 乐观锁拒绝** | 远端冲突时返回 HTTP 412 | **FAIL** | **AList V3 忽略 If-Match，直接 201 覆盖** |
| 7 | **If-None-Match 新建保护** | 防止已存在资源被静默覆盖 | **FAIL** | **AList V3 忽略 If-None-Match** |
| 8 | **服务端原子并发保护** | 阻断多端毫秒级并发覆写 | **FAIL** | **真实服务端不具备可靠的并发写入锁** |
| 9 | **双 Chrome 实例跨端协同** | 真实无头浏览器 CDP 隔离测试 | **PASS** | 双端实体完全同步，书签自动收敛一致 |
| 10 | **书签/文件夹/分组双向同步** | 顺序与交替双向同步 | **PASS** | 增删改查实体全部正确双向流转 |
| 11 | **LWW 冲突裁决** | 依据 `updatedAt` 确定性仲裁 | **PASS** | 最新时间戳必定生效，双端收敛一致 |
| 12 | **墓碑与离线修改仲裁** | 删除标记老化与离线新修改复活 | **PASS** | 墓碑严格生效，符合分布式数据一致性 |
| 13 | **容器删除孤儿营救** | Group/Folder/Space 删除营救 | **PASS** | 关联书签安全归一化，无悬挂丢失 |
| 14 | **在途本地修改零丢失** | S11.2.1 R01 回归防线 | **PASS** | 同步在途期间本地连续输入 100% 保留 |
| 15 | **主题与显示设置漫游** | 主题切换漫游，偏好细粒度同步 | **PASS** | 主题实时同步，全局列表设置漫游正常 |
| 16 | **本机环境参数隔离** | 搜索引擎 (`searchEngine`) | **PASS** | 各客户端本机独立保留，互不干扰覆盖 |
| 17 | **壁纸二进制原图同步** | JPEG / PNG / WebP 原图传输 | **PASS** | SHA-256 逐字节匹配，零转码、零压缩 |
| 18 | **壁纸发布证明守卫** | 阻止未确认资源进入元数据 | **PASS** | 未就绪壁纸绝不发布到远程 JSON |
| 19 | **空文件防清空保护** | 远端 0 字节文件保护 | **PASS** | 拦截同步并报警，本地数据毫发无损 |
| 20 | **损坏 JSON 防覆盖保护** | 远端语法损坏文件保护 | **PASS** | 拦截同步并报警，本地数据毫发无损 |
| 21 | **网络超时与异常恢复** | 401 / 403 / 404 / 412 / 超时 | **PASS** | 异常精确识别捕获，状态提示准确无崩溃 |
| 22 | **回归自动化套件** | 全部单测与构建验证 | **PASS** | 302 项测试全绿，类型检查与打包通过 |

---

## 十、准入判定与后续演进建议

### 1. S11.3 准入判定
- **对于日常多设备交替使用场景（Single-User Multi-Device Asynchronous Use）**：
  - SpaceNav 表现出极高的可靠性、容错能力与数据一致性。书签、主题、壁纸与设置双向漫游顺畅，孤儿营救与防迟到覆盖防线完备。**该场景下完全达到准入要求 (READY)**。
- **对于多设备毫秒级并发写入场景（Simultaneous Multi-Device Concurrent Writes）**：
  - 受限于当前自建服务器 AList V3 缺失 `If-Match` 乐观锁实现，**服务端无法保证并发写入的原子性互斥**。
  - 依照 S11.2.3 验收红线，**多设备极端并发写入安全判定为 FAIL**。

### 2. 后续架构演进建议（面向 S11.3 及未来版本）
1. **服务端配置建议**：
   - 建议在自建环境中，将 WebDAV 根路径直接映射为原生支持 WebDAV 完整 RFC 规范的存储引擎（如 Apache httpd mod_dav、Nginx dav-ext-nfs、或 Nextcloud / Seafile / 开源 rclone rcd），此类服务器对 `If-Match` 与 `If-None-Match` 有严格支持。
2. **应用端增强建议（软版本号 CAS）**：
   - 为克服第三方 WebDAV 服务器忽略 HTTP 条件头的缺陷，可在 SpaceNav 的 JSON payload 中加入自增版本号 `revision` 或前序哈希 `prevSnapshotHash`。客户端拉取后如果发现版本号产生分叉，在客户端层面拒绝直接 PUT 覆盖，强制先触发二次拉取合并后再写入。
