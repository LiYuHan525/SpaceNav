# SpaceNav Chrome MV3 安装指南

本文档介绍如何在 Google Chrome 浏览器中安装 SpaceNav 正式发布版本。

---

## 一、发布包准备

1. 从项目发布目录获取正式发布包：
   `releases/spacenav-v1.0.0.zip`
2. 建议核对 SHA-256 校验和：
   打开命令提示符或 PowerShell 执行：
   ```powershell
   Get-FileHash -Algorithm SHA256 .\releases\spacenav-v1.0.0.zip
   ```
   比对结果应与 `releases/spacenav-v1.0.0.sha256` 记录的哈希值完全一致。
3. **解压发布包**：
   将 ZIP 文件解压到一个**长期固定的本地文件夹**（例如 `D:\Apps\SpaceNav-v1.0.0` 或用户的固定工具目录）。

> [!IMPORTANT]
> - **解压目录检查**：解压后，请确保该文件夹根目录下**直接包含** `manifest.json`、`index.html` 以及 `assets/` 文件夹。不能多包裹一层无关的外层目录，否则 Chrome 无法正确识别扩展。
> - **ZIP 文件不可直接加载**：Chrome 开发者模式仅支持加载「已解压的文件夹」，不能直接选择 `.zip` 压缩包。
> - **固定本地路径**：不要将扩展解压到临时下载目录或可能被系统自动清理的 Temp 目录。如果该文件夹被移动或删除，Chrome 将无法继续加载该扩展。

---

## 二、Chrome 扩展安装步骤

1. 打开 Google Chrome 浏览器，在地址栏输入：
   ```
   chrome://extensions/
   ```
   并按回车键进入扩展管理页面。
2. 在页面右上角，找到并打开 **「开发者模式」** 开关。
3. 开启后，页面左上方会出现三项操作按钮：
   - 点击 **「加载已解压的扩展程序」** (Load unpacked)。
4. 在弹出的文件选择器中，定位并选中刚刚解压的固定目录（包含 `manifest.json` 的目录），点击「选择文件夹」。
5. Chrome 列表中将出现 **SpaceNav** 卡片：
   - 名称：`SpaceNav`
   - 版本：`1.0.0`
   - 描述：`极简、高密度 Chrome 新标签页导航与书签管理`

---

## 三、安装后验证

1. **新标签页生效**：
   在 Chrome 中点击快捷键 `Ctrl + T` 打开一个全新标签页。
   确认 SpaceNav 界面正常加载，默认包含 CMII / 工作等示例 Space，顶部搜索框与侧边文件夹列表正常呈现。
2. **版本号确认**：
   点击右上角「设置」图标（齿轮），在弹出的设置中心底部，可以确认当前运行的版本号为 `v1.0.0`。
3. **基础功能测试**：
   - 尝试在当前分类下新增一个测试书签。
   - 尝试切换不同 Space。
   - 尝试在搜索框输入文字检索。
   - 关闭浏览器并重新打开，确认数据正常持久化在本地。

---

## 四、扩展 ID 与数据隔离说明

1. **扩展 ID 的生成机制**：
   对于未通过 Chrome Web Store 签名的解压扩展，Chrome 会根据**扩展解压所在的文件系统绝对路径**通过哈希计算分配扩展 ID（Extension ID）。
2. **数据保留关键**：
   Chrome 的本地存储（`chrome.storage.local`、`IndexedDB`、`localStorage`）严格与该扩展 ID 绑定。
3. **后续升级须知**：
   当后续版本发布需要更新时，请务必参阅 [版本原位升级指南](file:///docs/UPGRADE.md)，采用**原地覆盖文件**的方式更新，**千万不要卸载扩展或更改解压目录**，否则将生成不同的扩展 ID，导致 Chrome 本地数据无法自动继承。

---

## 五、CRX 离线安装包（直接拖拽安装）

项目现已提供正式签名打包好的 `.crx` 发布文件：
`releases/spacenav-v1.0.0.crx`

### 5.1 直接安装步骤：
1. 打开 Chrome 访问 `chrome://extensions/`（或 Edge 访问 `edge://extensions/`）。
2. 开启右上角 **「开发者模式」** 开关。
3. 将 `releases/spacenav-v1.0.0.crx` 文件直接**拖入浏览器窗口**。
4. 在弹出的提示中点击「添加扩展程序」即可完成安装。

### 5.2 自定义构建与私钥：
- 运行命令：`npm run pack:crx`
- 脚本会自动读取本地 `spacenav.pem` 私钥进行 RSA-PSS (CRX3) 签名，并自动将产物输出至 `releases/` 目录。
- 私钥文件 `spacenav.pem` 已被 `.gitignore` 保护，请勿泄漏。只要保留该私钥文件，每次构建生成的扩展 ID 将永久保持一致。
