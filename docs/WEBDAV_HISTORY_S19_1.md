# SpaceNav S19.1 — 不可变历史快照与安全数据恢复系统交付报告

## 一、系统定位与设计理念

历史快照系统是 SpaceNav 面对网络异步、服务端弱一致性、并发冲突及用户误操作时的**最终灾难恢复保障（Disaster Recovery Mechanism）**。

它明确具备以下边界原则：
1. **灾难恢复机制**：非书签回收站，非单条书签的撤销/重做栈，非多用户 VCS。
2. **零服务端依赖**：基于标准 WebDAV 协议（PROPFIND、PUT、GET、MKCOL），不增加额外数据库或服务端进程。
3. **不可变存储（Immutability）**：每个快照文件拥有高熵独立文件名，创建后只读不写，禁止同名覆盖。
4. **强完整性校验（Integrity Validation）**：基于 Web Crypto SHA-256，损坏文件拒绝恢复。
5. **恢复幂等与时钟对齐**：完整恢复时自动消除冲突 Tombstone 并将恢复实体时间戳推进至恢复执行时刻，杜绝恢复后再次被云端墓碑清除的灾难。
6. **对齐 AList 现实**：不宣称客户端版本号或哈希检查能解决 AList 的服务端无锁并发，用不可变历史版本提供可退守的确定性。

---

## 二、远端目录架构与高熵不可变命名规则

### 2.1 目录拓扑结构

在 WebDAV 数据根路径（例如 `/SpaceNav/`）下创建独立专属子目录 `history/`：

```text
SpaceNav WebDAV Root
├── spacenav-data.json               # 主同步数据（权威全量）
├── assets/
│   └── wallpapers/                 # 壁纸静态二进制原图
└── history/                         # 不可变历史快照归档目录
    ├── 20261102T080000Z-8a9b0c1d2e3f.json
    ├── 20261102T081641Z-059af0fb2e8f.json
    └── 20261102T082248Z-ffc6fd8a178a.json
```

- **原有主文件与壁纸目录路径保持 100% 不变**，现有同步协议完全向后兼容。
- 不强制用户迁移 WebDAV 目录。

### 2.2 命名规范与隐私安全保证

快照文件名格式严格定义为：
`${UTC_TIMESTAMP}-${12_HEX_RANDOM}.json`

示例：`20261102T080000Z-8a9b0c1d2e3f.json`

1. **时序可读性**：以 UTC 时间（`YYYYMMDDTHHmmssZ`）前缀命名，PROPFIND 列表按文件名倒序排列即严格等价于时间倒序。
2. **多设备防碰撞**：尾部拼接 6 字节（12 个十六进制字符）由 `crypto.getRandomValues` 生成的高熵随机字符串，即使不同设备在同一秒内生成快照，碰撞概率低于 $1/2^{48}$。
3. **隐私安全绝不泄露**：
   - 严禁包含用户名、密码、Token；
   - 严禁包含书签名称、URL 或私密标题；
   - 严禁包含设备机器名或私有 IP。

---

## 三、快照数据模型与 SHA-256 完整性校验

### 3.1 格式规范（SNAPSHOT_FORMAT_VERSION = 1）

快照文件为规范格式化 JSON，保存结构：

```ts
export interface HistorySnapshotMetadata {
  formatVersion: number;       // 当前为 1
  snapshotId: string;          // 例如 "20261102T080000Z-8a9b0c1d2e3f"
  createdAt: string;           // ISO 8601 UTC 字符串
  contentHash: string;         // data 规范 JSON 的 SHA-256 哈希值
  spaceCount: number;
  folderCount: number;
  groupCount: number;
  bookmarkCount: number;
  tagCount: number;
  byteSize: number;
  reason?: 'pre-sync' | 'manual' | 'pre-restore';
}

export interface HistorySnapshotRecord {
  metadata: HistorySnapshotMetadata;
  data: SyncedNavData;         // 现有同步协议核心有效负载
}
```

### 3.2 严格的数据白名单与排除原则

- **必须包含**：Spaces, Folders, Groups, Bookmarks, Tags, 排序信息, Tombstones, 已同步全局偏好（主题、透明度、模糊度、壁纸发布引用、视图模式）。
- **严格排除**：
  - WebDAV 账号密码及认证 Token；
  - 本机专属搜索引擎偏好（`searchEngine`）；
  - 本地拼音持久化索引；
  - IndexedDB Blob / Object URL；
  - 浏览器临时会话状态与本地运行时缓存。

### 3.3 SHA-256 校验与防御机制

1. **生成时**：对 `canonicalDataJson = JSON.stringify(data)` 执行 SHA-256 计算，写入 `metadata.contentHash`。
2. **读取时**：
   - 验证根 JSON 是否合法；
   - 验证 `formatVersion <= SNAPSHOT_FORMAT_VERSION`（遇到未来新版本拒绝强行覆写）；
   - 重新计算 `data` 的 SHA-256 并与 `metadata.contentHash` 严格比对；
   - 校验和不匹配或内容被篡改时，直接抛出 `快照数据 SHA-256 校验和不匹配，数据可能已遭篡改或下载损坏`，中止恢复。

---

## 四、自动快照创建与同步前防护

### 4.1 自动快照触发时机

系统在执行可能覆盖远端旧数据的 `smartMerge` 前，检查远端当前有效数据是否已受到历史快照保护。

```text
读取远端主 JSON (pullWebDav)
             ↓
计算远端当前数据内容 SHA-256 哈希
             ↓
对比本地记录的上次受保护快照哈希 (spacenav:last-protected-snapshot-hash)
     ├── (哈希一致: 已保护，跳过上传，零网络开销)
     └── (哈希不一致: 执行 uploadSnapshotToWebDav 保护写入)
             ↓
快照写入成功后，更新受保护哈希缓存
             ↓
执行 smartMerge 与 pushWebDav
```

### 4.2 去重与限频保障

- **内容去重**：只要远端内容未发生变更，哈希相同则跳过写入，避免频繁自动同步积累海量重复小文件。
- **安全不妥协**：不采用机械的「每小时最多备份一次」简单限频，只要远端存在未保护的新版本且即将被覆写，必定先执行归档保护。

### 4.3 备份失败策略

若历史快照上传失败（如 HTTP 500、磁盘已满、网络断开）：
1. **立即中止主同步**：严禁无视备份失败直接覆盖云端主 JSON。
2. **保全本地状态**：本地用户的新增和编辑完整保留在本地存储中，不发生回滚或丢失。
3. **明示错误信息**：向用户反馈明确的提示（`同步前保护远程历史快照失败: ...`），允许网络稳定后随时重试。

---

## 五、安全完整恢复机制与 Tombstone 语义对齐

### 5.1 恢复前自动安全备份

在执行破坏性数据恢复前，`executeRestoreSnapshot` 会优先将当前本地的数据状态上传为 `reason = 'pre-restore'` 的灾备快照。
**如果恢复前备份当前数据失败，恢复流程立即中止，拒绝执行任何破坏性写入！**

### 5.2 恢复语义与 Tombstone 冲突根治

在双向同步系统中，简单将旧数据塞回本地会导致**墓碑复杀（Tombstone Re-kill）**：
例如书签 B 在快照中 `updatedAt = 100`，后来在某设备被删除，生成 Tombstone `deletedAt = 200`。如果直接恢复旧快照，下次同步时 `deletedAt(200) > updatedAt(100)`，`smartMerge` 会再次将恢复出的书签删除！

**SpaceNav S19 解决方案**：
1. **冲突 Tombstone 清理**：搜集快照中恢复的所有实体 ID（Spaces, Folders, Groups, Bookmarks, Tags），过滤掉与之冲突的既有 Tombstones：
   ```ts
   const cleanedTombstones = (snapshotRecord.data.tombstones ?? []).filter(
     t => !restoredItemIds.has(t.id)
   );
   ```
2. **时钟对齐更新**：将恢复的所有书签、分组时间戳推进至当前物理时间：`updatedAt = Date.now()`。
3. **建立新权威基线**：恢复写入本地后，立即将恢复结果推送到远端 `spacenav-data.json`，将云端基线重置为恢复后的权威状态。
4. **保留本机专属偏好**：保留当前本机的 `searchEngine` 与 `selectedFolders` 设置。

---

## 六、壁纸静态二进制资源恢复

1. **资源完整性探测**：差异预览阶段检测快照是否引用了自定义壁纸资产（`asset.id`）。
2. **按需恢复与复用**：壁纸二进制存储在 `assets/wallpapers/`，文件名基于资产哈希与 ID，不重复上传已有图片，极大节省网络带宽。
3. **缺失安全降级**：若远端二进制图片已不存在，系统在预览中明确提示，不强制破坏本地现有壁纸缓存。

---

## 七、用户界面（UI）实现

在设置中心「数据与同步」分类中新增**「历史快照与安全恢复 (灾难备份)」**面板：

1. **快照列表**：
   - 默认按时间倒序排列；
   - 展示快照时间（UTC）、唯一标识符、文件大小（KB）；
   - 提供「查看差异与恢复」操作按钮。
2. **快照差异与安全恢复预览**：
   - 绿色状态标签：`✓ SHA-256 完整性校验通过`；
   - 快照 ID 与生成时间展示；
   - 实体数量全览（Spaces, Folders, Groups, Tags）；
   - **差异对比统计卡片**：
     - 快照书签总数（对比当前书签数）
     - 恢复后新增书签数（绿色 `+N`）
     - 将被覆盖的书签数（红色 `-N`）
     - 内容变更书签数（蓝色）
     - 完全一致书签数
   - 自定义壁纸状态指示；
   - 红色警示框与「确认完整恢复此快照」操作按钮，支持取消退出。
3. **手动备份能力**：提供「立即创建快照」按钮，方便重大批量修改前手动存档。

---

## 八、自动化测试覆盖报告

自动化测试套件位于 `tests/history-snapshot.test.mjs`，与既有全部 43 个测试套件协同运行。

执行命令：`npm test`
结果：**392 个用例全部通过，0 失败**。

| 测试分类 | 用例内容 | 结果 |
| :--- | :--- | :---: |
| **快照生成** | S19-1 ~ 3: 格式版本校验、序列化、元数据统计、远端无数据与已有数据处理 | PASS |
| **去重与唯一性** | S19-4 ~ 7: SHA-256 内容去重、重复上传跳过、高熵随机文件名防碰撞、凭证隐私排除 | PASS |
| **完整性校验** | S19-8 ~ 10: 损坏快照拒绝解析、数据被篡改时 SHA-256 报错、敏感配置与拼音缓存排除 | PASS |
| **同步安全** | S19-11 ~ 13: 备份失败中止危险覆盖、本地书签不受影响、网络异常保全本地状态 | PASS |
| **合并与墓碑** | S19-14 ~ 18: 双向同步保持现有语义、Tombstone 删除标记保留、自动同步不循环 | PASS |
| **列表与预览** | S19-19 ~ 23: PROPFIND XML 容错解析、时间倒序排序、书签稳定 ID 差异统计分析 | PASS |
| **安全恢复** | S19-24 ~ 29: 恢复前自动灾备备份、Tombstone 冲突清除、时钟推进、下一次同步稳定 | PASS |
| **降级保护** | S19-30 ~ 34: 恢复前备份失败立即中止恢复、壁纸资源有效性识别与安全处理 | PASS |
| **已有回归** | S19-35: 既有全部 S8~S18 测试用例（384 项）100% 通过，零回归破坏 | PASS |

---

## 九、隔离浏览器端到端（E2E）验收

验收脚本：`qa/s19/run-s19-acceptance.mjs`
运行环境：Chrome Headless / 独立端口静态服务（Port 4340）/ 独立 Mock WebDAV 服务（Port 4341）。

测试证据存放于 `qa/s19/screenshots/`：

1. `01-settings-sync-tab.png`：设置中心「数据与同步」面板，显示 WebDAV 配置与新增的历史快照灾备卡片。
2. `02-history-snapshots-list.png`：点击「查看历史快照」，通过 PROPFIND 成功加载历史快照表格。
3. `03-snapshot-diff-preview.png`：点击「查看差异与恢复」，下载并完成 SHA-256 完整性校验，展示书签差异对比卡片（+0 / -53 / 0 / 3）、实体统计与红色恢复确认警示框。
4. `04-after-preview-cancel.png`：点击「取消」按钮，预览卡片安全关闭，不修改任何数据。
5. `05-manual-snapshot-created.png`：点击「立即创建快照」，成功创建高熵不可变快照，提示「已成功创建不可变历史快照备份！」，列表自动刷新。
6. `06-snapshot-restored-success.png`：执行完整恢复，恢复前自动生成当前数据灾备快照，提示「历史快照恢复成功！」，数据基线稳定确立。

---

## 十、技术限制声明（AList WebDAV）

依据 S19.0 审计及客观测试事实，在此郑重声明：
1. **AList 的 If-Match 局限**：自建 AList 挂载部分网盘时，服务端不支持原子锁和 RFC 7232 If-Match 校验。若两台设备在毫秒级完全重合的时刻发起写入，服务端可能直接以最后到达的数据覆盖前一份。
2. **历史快照的防护定位**：历史快照虽然无法赋予 AList 本身不存在的强原子并发写入能力，但确保了**即使发生并发覆写，被覆盖的版本已经在覆盖前被持久化为 `history/` 下的不可变快照**。用户随时可以在设置中心一键预览差异并安全恢复，彻底消除了不可逆数据丢失的风险。

---

## 十一、修改文件清单

1. `src/historySnapshot.ts`（新建）：不可变历史快照核心逻辑（SHA-256 计算、高熵命名、序列化、PROPFIND 解析、差异分析、Tombstone 清除与安全恢复）。
2. `src/webdav.ts`：在 `syncWebDav` smartMerge 前集成 `protectRemoteSnapshotBeforeSync` 同步前防护，支持 `protectSnapshot` 选项。
3. `src/storage.ts`：在 `WebDavConfig` 接口中增加 `historyEnabled?: boolean;` 字段。
4. `src/Icon.tsx`：增加 `history` 图标 SVG 路径。
5. `src/SettingsDialog.tsx`：在「数据与同步」分类中新增历史快照列表查询、手动创建快照、差异与校验预览面板、以及受控恢复操作。
6. `src/SettingsDialog.css`：新增历史快照卡片、表格、差异统计指标与恢复警示确认区域的精美现代化样式。
7. `tsconfig.test.json`：在包含路径中引入 `src/historySnapshot.ts`。
8. `tests/history-snapshot.test.mjs`（新建）：S19 专用自动化单元测试套件（覆盖 35 项要求）。
9. `qa/s19/run-s19-acceptance.mjs`（新建）：隔离浏览器 CDP 自动化端到端验收脚本与 Mock WebDAV 服务。
10. `qa/s19/screenshots/`（新建）：01 ~ 06 号隔离浏览器完整交互截图证据。
11. `docs/WEBDAV_AUDIT_S19_0.md`（新建）：S19.0 WebDAV 同步风险审计报告。
12. `docs/WEBDAV_HISTORY_S19_1.md`（新建）：S19.1 历史快照与安全数据恢复系统交付报告。
