# SpaceNav WebDAV 云同步与服务配置指南

本文档详细介绍 SpaceNav 的 WebDAV 同步架构、服务器配置方式、AList 使用边界及并发使用建议。

---

## 一、支持的服务与网络协议

SpaceNav 原生支持标准 WebDAV 协议，兼容：
- **HTTP / HTTPS 协议**：既支持标准公共 HTTPS WebDAV（如坚果云、Nextcloud），也支持家庭内网 HTTP WebDAV（如群晖 NAS、TrueNAS、OpenWrt、局域网 AList）。
- **常见提供商**：
  - **坚果云 (Jianguoyun)**：国内首选，提供极佳的稳定性和官方应用密码。
  - **Nextcloud / ownCloud**：支持个人私有云，全面支持 WebDAV 属性与标准 RFC 4918。
  - **群晖 NAS (Synology WebDAV Server)**：局域网或内网穿透自建存储。
  - **AList**：聚合网盘挂载工具，提供 WebDAV 挂载服务（特别注意并发限制，详见下文）。

---

## 二、WebDAV 配置方法

1. 打开 SpaceNav 新标签页，点击右上角「设置」图标（齿轮）进入设置中心。
2. 切换至 **「数据与云同步」** 分类标签。
3. 填写以下信息：
   - **服务器地址**：支持填写根路径或指定子路径，例如：
     - 坚果云：`https://dav.jianguoyun.com/dav/SpaceNav/`
     - 局域网 AList：`http://192.168.1.10:5244/dav/SpaceNav/`
     - 私有 Nextcloud：`https://cloud.example.com/remote.php/dav/files/username/SpaceNav/`
   - **用户名**：WebDAV 登录用户名或授权账号。
   - **密码 / 应用密码**：坚果云等平台请务必使用专门生成的「应用授权密码」，避免使用账户主密码。
4. 点击 **「测试连接」**：
   - 系统将自动发起 `PROPFIND` 与 `MKCOL` 探测。
   - 若同步目录（默认 `/SpaceNav/`）不存在，系统将自动安全创建。
   - 看到「连接成功」提示后即可启用同步。

---

## 三、同步机制与安全架构

### 3.1 远端目录组织结构
SpaceNav 在远端 WebDAV 目录中维护以下清晰文件结构：
```
/SpaceNav/
  ├── spacenav-data.json         <-- 主同步数据文件（单一 JSON）
  ├── history/                   <-- 不可变历史灾备快照目录
  │     ├── 20261102T080000Z-xxxxxxxxxxxx.json
  │     └── 20261103T100000Z-yyyyyyyyyyyy.json
  └── assets/
        └── wallpapers/          <-- 壁纸二进制资产目录（SHA-256 去重存储）
              └── a1b2c3d4e5f6...jpg
```

### 3.2 凭据安全性
- WebDAV 用户名与密码仅保存在本机的 Chrome 扩展私有存储 (`chrome.storage.local`) 中。
- WebDAV 凭据**绝不会**被包含在 `spacenav-data.json` 或历史快照中，**绝不会**上传至任何第三方服务器。

### 3.3 增量合并与 Tombstone（墓碑）删除机制
- **双向智能合并**：每次同步会拉取云端 JSON，基于对象唯一稳定 ID 和修改时间戳 (`updatedAt`) 进行对比。
- **删除同步**：当用户删除书签或文件夹时，系统生成一条带有 `deletedAt` 时间戳的 Tombstone 墓碑记录。
- **防止幽灵复活**：旧设备再次同步时，墓碑记录会通知其他设备该项已被删除，避免已被删除的书签被误当成新增数据再次推送到云端。墓碑在本地保留 90 天后自动清理。

### 3.4 壁纸资源同步（Publication Proof）
- 自定义壁纸以原始二进制字节上传至远端 `assets/wallpapers/<SHA256>.<ext>`。
- 只有当二进制资产文件**真实上传成功并获得远端确认（Publication Proof）**后，书签主配置中才会附带该壁纸引用，防止出现“配置已同步但壁纸 404”的问题。

---

## 四、AList 配置特别注意事项与并发边界

> [!WARNING]
> **重要限制说明（AList 与多设备并发）**：
> 1. **AList 的 CAS 局限性**：
>    标准 WebDAV 规范支持条件写入（`If-Match` 结合 ETag）。当两个客户端同时写入时，服务器应向后提交者返回 `HTTP 412 Precondition Failed`。
>    然而，由于 AList 底层通常对接百度网盘、阿里云盘、OneDrive 等第三方云盘驱动，**AList 服务端通常忽略 If-Match 条件头**，直接将后提交的内容覆盖写入。
> 2. **推荐使用姿势：单用户多设备交替使用**：
>    - 推荐在办公室与家中使用同一个 WebDAV 账号交替同步。
>    - 避免两台电脑在同一分钟内同时修改大量书签并同时触发写入。
> 3. **书签冲突裁决**：
>    若发生冲突，SpaceNav 采用书签整对象 Last-Write-Wins (LWW) 原则，以修改时间戳较新者为准。

---

## 五、历史快照与灾难防线

为了应对网络中断、服务端并发覆盖或用户自身误操作：
1. **自动前置快照 (Pre-sync Snapshot)**：
   每次准备覆盖远端 `spacenav-data.json` 前，客户端会先将云端当前有效版本复制一份至 `history/` 目录，带上唯一的格式化时间戳 ID 与 SHA-256 内容校验哈希。
2. **灾难恢复能力**：
   详见 [WebDAV 历史快照与故障恢复指南](file:///docs/RECOVERY.md)。历史快照可在设置中心随时列举、对比差异并一键回滚。

> [!NOTE]
> **免责声明**：历史快照作为强大的客户端灾难恢复工具，用于防止逻辑误删和单点故障，但不等同于分布式强一致性数据库。遇到严重冲突时，系统优先保护当前本地未损坏数据。

---

## 六、常见错误与排查方法

| 错误表现 | 常见原因 | 解决方法 |
|---|---|---|
| **401 Unauthorized** | 密码错误或未使用应用密码 | 重新核对用户名及密码，坚果云用户须使用应用专用密码 |
| **403 Forbidden** | WebDAV 账户无对应目录写权限 | 检查服务端目录权限，确保有 MKCOL/PUT 权限 |
| **404 Not Found** | 服务器根 URL 路径填写有误 | 确认 URL 末尾斜杠，测试在浏览器能否正常打开该 WebDAV URL |
| **网络超时 (Abort / Timeout)** | 局域网防火墙阻拦或代理软件拦截 | 检查 Chrome 代理设置，在直连白名单中加入 WebDAV 局域网 IP |
| **文件已被其他人修改** | 出现并发覆盖告警 | 点击重新同步拉取最新内容，或从历史快照检查变动 |
