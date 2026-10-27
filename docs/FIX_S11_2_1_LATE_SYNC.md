# SpaceNav S11.2.1 交付报告 — 修复 WebDAV 迟到同步覆盖本地数据（P0）

## 1. R01 原始复现结果

在 S11.1 验收期间，发现了由于 WebDAV 异步网络请求与本地存储并发导致的数据丢失严重缺陷（R01, P0）。

运行原始复现脚本：
```bash
node qa/s111/reproduce-late-sync.mjs
```
原始输出记录于 `qa/s111/late-sync-risk.json`：
```json
{
  "outcome": "reproduced",
  "before": {
    "count": 22,
    "ids": [
      "synthetic-bookmark-01", "synthetic-bookmark-02", "synthetic-bookmark-03",
      "synthetic-bookmark-04", "synthetic-bookmark-05", "synthetic-bookmark-06",
      "synthetic-bookmark-07", "synthetic-bookmark-08", "synthetic-bookmark-09",
      "synthetic-bookmark-10", "synthetic-bookmark-11", "synthetic-bookmark-12",
      "synthetic-bookmark-13", "synthetic-bookmark-14", "synthetic-bookmark-15",
      "synthetic-bookmark-16", "synthetic-bookmark-17", "synthetic-bookmark-18",
      "synthetic-bookmark-19", "synthetic-bookmark-20", "synthetic-bookmark-21",
      "synthetic-added-during-sync"
    ]
  },
  "after": {
    "count": 21,
    "ids": [
      "synthetic-bookmark-01", "synthetic-bookmark-02", "synthetic-bookmark-03",
      "synthetic-bookmark-04", "synthetic-bookmark-05", "synthetic-bookmark-06",
      "synthetic-bookmark-07", "synthetic-bookmark-08", "synthetic-bookmark-09",
      "synthetic-bookmark-10", "synthetic-bookmark-11", "synthetic-bookmark-12",
      "synthetic-bookmark-13", "synthetic-bookmark-14", "synthetic-bookmark-15",
      "synthetic-bookmark-16", "synthetic-bookmark-17", "synthetic-bookmark-18",
      "synthetic-bookmark-19", "synthetic-bookmark-20", "synthetic-bookmark-21"
    ]
  }
}
```
**现象**：在异步 GET 请求期间，用户在本地新增的书签 `synthetic-added-during-sync` 在同步结果返回后被完全丢弃，书签总数从 22 倒退为 21。

---

## 2. 根因与具体代码路径

### 根本原因
1. **快照过时**：WebDAV 同步启动时，客户端提取本地快照 $A$ 并发起异步网络请求（耗时数百毫秒至数秒）。在网络请求期间，用户通过 UI 提交本地事务，产生包含新增实体/编辑/删除的最新本地状态 $B$。
2. **基准选择倒置**：网络返回后，`syncWebDav` 基于过时快照 $A$ 与远端数据生成了 `res.mergedData`。在 `App.tsx`、`useWallpaper.ts` 及 `WebDavDialog.tsx` 中，应用同步结果时执行了：
   ```ts
   setData(current => retainNewerSorts(current, retainNewerDisplay(current, res.mergedData!)));
   ```
3. **实体过滤丢失**：
   - `retainNewerDisplay(current, incoming)` 以 `incoming`（即 `res.mergedData`）为实体基准，仅复制了 `theme`、`globalDisplay` 和 `folderViews` 等显示字段，其 `bookmarks`、`tags`、`folders` 仍完全来自于 `res.mergedData`。
   - `retainNewerSorts(current, incoming)` 的实现中执行：
     ```ts
     return remote.map(item => { ... return latest; return item; })
     ```
     它仅遍历 `remote`（即 `incoming`）中已存在的书签与分组，并仅在拖拽顺序发生变化时替换元素。对于在网络请求期间本地新增的实体（如 `synthetic-added-during-sync`），其在 `incoming` 中根本不存在，因此被直接静默丢弃。
   - 同样，若用户在请求期间编辑了书签内容（未改变 order），`retainNewerSorts` 不会替换；若用户删除了书签（产生 tombstone），由于旧快照包含该书签且未将 `current.tombstones` 重新纳入过滤，导致已删除的书签错误复活。

### 具体代码路径
- `src/App.tsx`：原第 271 行（启动时自动同步回调）与原第 295 行（防抖自动同步回调）：
  `setData(current => retainNewerSorts(current, retainNewerDisplay(current, res.mergedData!)))`
- `src/App.tsx`：原第 1030 行（`WebDavDialog.onApplyData` 回调）：
  `onApplyData={updated => setData(current => retainNewerDisplay(current, updated))}`
- `src/useWallpaper.ts`：原第 83 行（壁纸元数据同步应用回调）：
  `setData(value => retainNewerSorts(value, retainNewerDisplay(value, synced.mergedData!)))`
- `src/dragSort.ts`：第 26-36 行 `retain` 函数：仅 `remote.map(...)`，无法保留 `current` 中不在 `remote` 中的实体。

---

## 3. 修复方案

实现并导出了专用的同步结果原子调和函数 `reconcileSyncResult(current, incoming)`：

```ts
// Reconcile an incoming WebDAV sync result with current local state.
// Merges local modifications made while network requests were in flight with incoming data,
// strictly protecting local additions, edits, deletions (tombstones), and sorts from being overwritten.
export function reconcileSyncResult(current: NavData, incoming: NavData): NavData {
  if (current === incoming) return current;
  const incomingPayload = extractSyncPayload(
    incoming,
    typeof (incoming as { updatedAt?: number }).updatedAt === 'number'
      ? (incoming as { updatedAt?: number }).updatedAt!
      : (incoming.preferences.updatedAt ?? 0),
  );
  const merged = smartMerge(current, incomingPayload);
  return retainNewerSorts(current, retainNewerDisplay(current, merged));
}
```

并在所有同步结果提交入口统一替换为调用 `reconcileSyncResult`：
1. `src/App.tsx` 首屏自动同步 `.then` 回调：
   `setData(current => reconcileSyncResult(current, res.mergedData!));`
2. `src/App.tsx` 变更防抖自动同步 `.then` 回调：
   `setData(current => reconcileSyncResult(current, res.mergedData!));`
3. `src/App.tsx` 的 `WebDavDialog.onApplyData`：
   `onApplyData={updated => setData(current => reconcileSyncResult(current, updated))}`
4. `src/useWallpaper.ts` 壁纸发布后同步回调：
   `setData(value => reconcileSyncResult(value, synced.mergedData!));`

---

## 4. 为什么修复不会阻塞本地编辑

- **网络请求零持锁**：WebDAV 的所有 GET/PUT/MKCOL 等网络 I/O 均在本地写锁之外独立异步执行，耗时较长的网络传输绝不持有 `spacenav:navigation-data` Web Lock。
- **本地编辑即时响应**：用户在界面上新增、修改、拖拽、删除书签时，`useNavigation.setData` 立即进行乐观 UI 更新，并在独立的毫秒级微事务中获取锁并快速提交到 `chrome.storage.local`，完全不受 WebDAV 请求时延或网络超时影响。
- **调和在写入锁内秒级完成**：当远端网络请求结束后，进入 `setData` 队列。在 `transactNavigation` 中持有写锁读取最新本地数据并执行 `reconcileSyncResult` 纯内存计算，耗时通常小于 1ms，随后立即释放锁。

---

## 5. 如何保证最新本地数据不被旧同步覆盖

1. **三方合并视角（Three-way LWW Reconcile）**：
   - 调和函数在事务中以当前存储里的真实最新数据（`current`）作为 Local 基准，将远端同步结果（`incoming`）作为 Remote 数据。
   - `smartMerge(current, incomingPayload)`：
     - **新增实体**：`current` 中所有本地新增的书签、标签、分组、文件夹、空间，因未包含在旧同步结果中，在 `bookmarkMap` 等容器中被 100% 完整保留。
     - **本地更新**：若实体在同步期间被本地编辑，其 `updatedAt` 大于旧同步结果中的对应时间戳，根据 LWW 原则，本地最新编辑始终胜出。
     - **本地删除**：若实体在同步期间被本地删除，其删除墓碑记录于 `current.tombstones`，在合并时判定 `isDeleted(id, updatedAt)` 为真，彻底阻止被旧远端快照错误复活。
2. **显示与排序保护**：
   - `retainNewerDisplay` 保证若本地在同步期间微调了主题、列表密度或文件夹视图，较新的显示偏好不被回滚。
   - `retainNewerSorts` 保证同步期间产生的容器内拖拽顺序不被旧快照顺序覆盖。

---

## 6. GET 与 PUT 阶段的并发保护

### GET 阶段保护
- GET 请求期间发生的本地所有增删改查均正常写入本地存储与墓碑。
- GET 返回并生成合并数据后，应用时通过 `reconcileSyncResult` 重新与最新本地存储合并，杜绝了 R01 问题的发生。

### PUT 阶段保护
- 时序模拟：
  1. $T_1$：客户端读取本地快照 $A$。
  2. $T_2$：客户端发起 PUT 上传 $A$。
  3. $T_3$：用户在本地新增书签 $X$，生成版本 $B$（$X.updatedAt = T_3$），`contentSignature` 发生变化。
  4. $T_4$：PUT $A$ 成功返回。
- 保护保障：
  1. 同步结果提交时通过 `reconcileSyncResult`，版本 $B$ 中的书签 $X$ 被严格保留在本地存储与 React 状态中。
  2. $X.updatedAt = T_3 > \text{res.timestamp}$，不会被误认为已同步。
  3. 由于 $T_3$ 时 `contentSignature` 变更已触发了 2500ms 的防抖同步计时器，在下一次自动同步时，系统以包含 $X$ 的最新数据作为输入，检测到云端仅有 $A$ 而本地已有 $B$，将自动执行追加上传，确保数据最终完全收敛。

### 队列防重叠并发保护
在 `src/App.tsx` 中引入了 `syncInProgressRef` 与 `syncQueuedRef`：
- 若慢速网络导致前一次自动同步尚未结束，后续防抖触发时不再并发发起第二个网络请求，而是标记 `syncQueuedRef.current = true`。
- 在前次同步的 `.finally()` 阶段自动触发排队的补录同步，彻底避免了单标签页内并发 PUT 引发 HTTP 412 竞争。

---

## 7. 修改文件清单

| 文件路径 | 变更类型 | 说明 |
| :--- | :--- | :--- |
| `src/webdav.ts` | 修改 | 引入 `retainNewerSorts`，实现并导出 `reconcileSyncResult(current, incoming)` |
| `src/App.tsx` | 修改 | 将首屏同步、防抖同步及 `WebDavDialog` 应用回调替换为 `reconcileSyncResult`；清理未使用的导入；引入自动同步互斥锁与排队机制 |
| `src/useWallpaper.ts` | 修改 | 替换壁纸元数据同步应用回调为 `reconcileSyncResult`；清理未使用的导入 |
| `tests/s112-late-sync.test.mjs` | 新增 | 包含 Case 1 ~ Case 8 完整覆盖迟到同步、并发及异常恢复的自动化回归测试 |
| `docs/FIX_S11_2_1_LATE_SYNC.md` | 新增 | 本交付报告 |

---

## 8. 新增测试清单

在 [tests/s112-late-sync.test.mjs](file:///c:/Users/79969/Desktop/CMII/Projects/My/SpaceNav/tests/s112-late-sync.test.mjs) 中新增了 8 项确定性回归测试用例：

1. **Case 1: GET 等待期间新增书签**
   - 验证：初始 20 个书签，GET 挂起期间新增书签 X，释放 GET 响应并完成同步后，原有 20 个书签与新增 X 全部保留，ID、URL、空间归属正确，最终数量为 21，本地持久化与 UI 完全一致。
2. **Case 2: GET 等待期间编辑书签**
   - 验证：GET 挂起期间本地将书签名称 A 编辑为 B，GET 返回旧数据 A，同步完成后书签保持名称 B，未上传的本地修改不被静默丢弃。
3. **Case 3: GET 等待期间删除书签**
   - 验证：GET 挂起期间本地删除书签 X，GET 返回包含 X 的旧数据，同步完成后 X 保持删除状态，删除墓碑保持有效，绝不错误复活。
4. **Case 4: GET 等待期间新增 Tag**
   - 验证：GET 挂起期间新增 `K8S` 标签并关联书签，GET 返回无标签旧数据，同步完成后标签完整保留，书签 `tagId` 有效且无孤立引用。
5. **Case 5: PUT 等待期间本地新增**
   - 验证：PUT 版本 A 挂起期间本地新增书签 X，PUT A 成功返回后 X 完整保留，后续自动同步自动检测差异并将包含 X 的新版本成功上传至云端。
6. **Case 6: 多标签页竞争**
   - 验证：Tab A 发起同步，Tab B 在共享存储中新增书签，Tab A 收到迟到结果后调和提交，Tab B 的书签完好保留，无状态回滚且 ID 唯一。
7. **Case 7: 同步失败异常恢复**
   - 验证：模拟 HTTP 401、409、412、500 及网络中断（TypeError），本地已提交的数据零丢失，错误状态正常记录，后续恢复后可正常重试。
8. **Case 8: 重叠同步**
   - 验证：自动同步 A 与手动同步 B 并发执行且网络响应乱序完成，期间新增书签 C，各回调按 `reconcileSyncResult` 提交后，书签 C 完整存活，不发生状态回退。

---

## 9. 修复后原复现脚本真实输出

运行：
```bash
node qa/s111/reproduce-late-sync.mjs
```
真实终端输出：
```json
{
  "outcome": "resolved",
  "before": {
    "count": 22,
    "ids": [
      "synthetic-bookmark-01", "synthetic-bookmark-02", "synthetic-bookmark-03",
      "synthetic-bookmark-04", "synthetic-bookmark-05", "synthetic-bookmark-06",
      "synthetic-bookmark-07", "synthetic-bookmark-08", "synthetic-bookmark-09",
      "synthetic-bookmark-10", "synthetic-bookmark-11", "synthetic-bookmark-12",
      "synthetic-bookmark-13", "synthetic-bookmark-14", "synthetic-bookmark-15",
      "synthetic-bookmark-16", "synthetic-bookmark-17", "synthetic-bookmark-18",
      "synthetic-bookmark-19", "synthetic-bookmark-20", "synthetic-bookmark-21",
      "synthetic-added-during-sync"
    ]
  },
  "after": {
    "count": 22,
    "ids": [
      "synthetic-bookmark-01", "synthetic-bookmark-02", "synthetic-bookmark-03",
      "synthetic-bookmark-04", "synthetic-bookmark-05", "synthetic-bookmark-06",
      "synthetic-bookmark-07", "synthetic-bookmark-08", "synthetic-bookmark-09",
      "synthetic-bookmark-10", "synthetic-bookmark-11", "synthetic-bookmark-12",
      "synthetic-bookmark-13", "synthetic-bookmark-14", "synthetic-bookmark-15",
      "synthetic-bookmark-16", "synthetic-bookmark-17", "synthetic-bookmark-18",
      "synthetic-bookmark-19", "synthetic-bookmark-20", "synthetic-bookmark-21",
      "synthetic-added-during-sync"
    ]
  }
}
```
`outcome` 正式变为 `"resolved"`，`synthetic-added-during-sync` 成功存活，原缺陷完全修复。

---

## 10. 测试、类型检查与构建结果

### 单元与回归测试 (`npm test`)
```text
ℹ tests 286
ℹ suites 0
ℹ pass 286
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 524.3
```
原有 278 项测试用例全部通过，新增 8 项并发与调和回归测试全部通过，总测试用例数达 286 项。

### TypeScript 静态类型检查 (`npm run typecheck`)
```text
> tsc --noEmit
Exit code: 0 (No diagnostic errors)
```

### MV3 生产构建 (`npm run build`)
```text
vite v7.3.7 building client environment for production...
transforming...
✓ 53 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.55 kB │ gzip:  0.35 kB
dist/assets/index-C9Fhdnck.css   53.36 kB │ gzip:  9.83 kB
dist/assets/index-B37AOOy6.js   319.97 kB │ gzip: 98.10 kB
✓ built in 561ms
Exit code: 0
```

### 静态安装包验证 (`npm run verify:build`)
```text
{
  "result": "PASS",
  "manifestVersion": 3,
  "newtab": "index.html",
  "assets": [
    "./assets/index-B37AOOy6.js",
    "./assets/index-C9Fhdnck.css"
  ],
  "permissions": [
    "storage",
    "favicon"
  ],
  "note": "Static package validation; actual Chrome loading remains a separate check."
}
```

### Git 格式校验 (`git diff --check`)
```text
Exit code: 0 (No whitespace errors, conflicts, or format violations)
```

---

## 11. 剩余风险及后续 S11.2 验收建议

1. **R04 空间与文件夹无时间戳风险（低）**：
   - 当前 Space 与 Folder 实体未包含独立的 `updatedAt` 字段，跨设备改名冲突仍沿用既有的远端优先策略。此项属于 S11.1 中记录的架构设计边界（R04），不影响本次 R01 书签、标签、分组及删除操作的数据安全。后续 S11.2 若需支持空间与文件夹精细协同，可考虑扩展实体模型。
2. **极端网络时钟偏差（低）**：
   - 依赖本地系统时钟判定 LWW 冲突。若某台设备的本地时钟大幅度快于标准时间（如快数天），该设备生成的修改时间戳会长期优先。这是分布式无主键时间戳同步系统的固有特性，建议多端设备保持 NTP 自动对时。
3. **后续建议**：
   - 在真实 WebDAV 账户（如坚果云或自建 Nextcloud）的多标签页持续交互测试中，继续观察同步延时与网络状态反馈。
