# SpaceNav

Chrome Manifest V3 新标签页个人导航扩展，采用 React 18 + TypeScript + Vite + 原生 CSS 构建。
定位为个人自用的极简、高密度、现代化新标签页书签与工作流组织工具。

**当前正式稳定版本：v1.0.0 — Personal Stable Release**

---

## 一、核心功能

### 1.1 空间架构 (Space → Folder → Group → Bookmark)
- **多 Space 隔离**：支持创建多个独立工作空间（如「工作」、「个人」、「研发」），按需切换，独立保留上次使用的状态。
- **单级 Folder**：仅支持一级文件夹及 Space 根目录下的「未分类」文件夹，杜绝深层树状目录层级臃肿。
- **灵活 Group 分组**：文件夹内部支持创建与折叠分组，支持分组拖动排序与展开状态记忆。
- **书签核心能力**：
  - 双 URL 架构：支持配置内网地址 (`internalUrl`) 与外网地址 (`externalUrl`)，可一键切换或回退。
  - 默认行为：在当前标签页打开书签；右键或辅助入口支持在新标签页中打开。
  - 排序与标签：支持书签拖拽排序，支持彩色 Tag 关联与分类。
  - 自动 Favicon：原生集成 Chrome favicon 协议，断网或离线时回退为首字母缩写。
  - 极简防误删：删除书签无需二次弹窗打扰，底部提供 5 秒快速撤销通知。

### 1.2 高性能搜索与拼音索引
- **拼音首字母与全拼搜索**：原生集成本地拼音索引，书签变更时自动在本地异步生成与维护，正常搜索毫秒级响应，不重复执行整库转换。
- **多维度检索**：支持书签名称、URL、Tag、拼音全拼及首字母模糊匹配。
- **快捷直达与搜索引擎**：
  - 智能识别直接输入 URL 并在当前标签页快速直达。
  - 支持 Google、必应等搜索引擎快速联网搜索（支持 `Alt+Enter` 快速触发）。

### 1.3 现代玻璃拟态与外观定制
- **主题配色**：预置 Ocean Glass、Forest Glass、Amber Warm 等精选配色，支持深色自适应。
- **自定义壁纸**：支持本地上传壁纸，支持 Cover / Contain 缩放、X/Y 轴定位、亮度微调及壁纸自身模糊。
- **独立玻璃质感**：主面板底色透明度（0%~100%）与面板玻璃模糊（0~24px）完全解耦，0 透明度 + 0 模糊时呈现绝对通透的壁纸背景。

### 1.4 设置中心
- **集中管理**：提供「外观」、「书签展示」、「搜索偏好」、「数据与云同步」四大专属模块。
- **逐级继承**：展示模式支持 Global → Space → Folder → Group 层级偏好继承与局部覆盖。

### 1.5 WebDAV 云同步与灾难恢复
- **双向增量同步**：支持标准 WebDAV 协议（坚果云、Nextcloud、群晖、AList 等 HTTP / HTTPS 挂载）。
- **Tombstone 删除传播**：删除项通过墓碑机制稳定跨设备传播，彻底防止旧设备同步时已删书签幽灵复活。
- **不可变历史快照**：同步前与恢复前自动创建版本快照，带 SHA-256 完整性防篡改指纹，支持差异对比与一键灾难回滚。
- **壁纸跨设备同步**：壁纸二进制资源按独立 SHA-256 资产上传并提供 Publication Proof 校验。

---

## 二、技术栈

- **框架与运行时**：React 18 + TypeScript + Vite 5 + Node.js (>= 18)
- **样式方案**：原生 Vanilla CSS（CSS 变量、原生 Grid / Flexbox、系统 Backdrop Filter）
- **存储方案**：
  - 结构化数据：`chrome.storage.local`（扩展环境） / `localStorage`（本地开发预览回退）
  - 大文件与壁纸：`IndexedDB` (spacenav-wallpapers)
  - 本地缓存：Web Locks 串行写保护 (`navigator.locks`)
- **扩展规范**：Chrome Manifest V3，无外部远程代码执行，无 eval，无外部遥测或第三方统计

---

## 三、开发与构建

### 3.1 环境要求
- Node.js >= 18.0.0
- npm >= 9.0.0
- Google Chrome 浏览器（用于加载调试）

### 3.2 本地运行与测试
```sh
# 依赖安装
npm ci

# 本地热更新开发（浏览器预览）
npm run dev

# 静态类型检查
npm run typecheck

# 自动化测试套件（运行所有单元测试与集成测试）
npm test

# production build (extension)
npm run build

# build frontend + backend server
npm run build:server

# start self-hosted web navigation server (default port 3002)
npm start

# 构建产物完整性校验
npm run verify:build
```

---

## 三（附）、服务端自托管部署（类 Sun-Panel Web 模式）

SpaceNav 支持以 **后端服务 + 网页导航面板** 模式直接部署在服务器或 NAS 上，浏览器无需安装插件即可直接使用，所有书签、空间、分组、壁纸与历史快照均**直接实时保存到服务器 `/data` 目录**。

### 方式 1：Docker Compose 一键部署（推荐）
```sh
docker compose up -d --build
```
- 默认访问地址：`http://localhost:3002`
- 数据持久化目录：`./data`（包含 `spacenav-data.json`、`config.json`、`wallpapers/`、`history/`、`favicons/`）
- 访问密码保护：可通过环境变量 `SPACENAV_PASSWORD` 初始化，也可在网页端「设置 → 同步 → 服务端直存与访问密码保护」中随时设置、修改或关闭密码。

### 方式 2：Node.js 直接启动
```sh
npm run build:server
PORT=3002 DATA_DIR=./data npm start
```

---

## 四、Chrome 扩展安装与原位升级

详细安装与升级指引请参阅：
- [Chrome MV3 安装指南](file:///docs/INSTALL.md)
- [版本原位升级与数据安全指南](file:///docs/UPGRADE.md)

### 快速安装步骤：
1. 下载发布产物 `releases/spacenav-v1.0.0.zip` 并解压到固定本地目录。
2. 打开 Chrome 访问 `chrome://extensions/`。
3. 勾选右上角「开发者模式」。
4. 点击「加载已解压的扩展程序」，选择解压后的目录（包含 `manifest.json` 的根目录）。
5. 打开新标签页即可使用 SpaceNav。

> [!CAUTION]
> **升级提示**：后续升级请直接将新产物解压覆盖到原安装目录并在 `chrome://extensions` 点击重新加载，**切勿先卸载扩展**，以免丢失 Chrome 本地存储数据！

---

## 五、WebDAV 配置与使用说明

详细 WebDAV 使用规范请参阅：
- [WebDAV 使用与并发指引](file:///docs/WEBDAV.md)
- [WebDAV 历史快照与故障恢复指南](file:///docs/RECOVERY.md)

### 核心建议：
1. **单用户多设备交替使用**：鉴于部分 WebDAV 服务端（如 AList 后端挂载网盘）未实现原子 CAS (`If-Match`) 条件写入，建议避免多设备严格同时写入。
2. **凭据安全**：WebDAV 用户名与密码仅保存在本机 `chrome.storage.local`，绝不计入同步 JSON 或上传到外部。
3. **快照防线**：每次覆盖远端前 SpaceNav 都会自动创建历史快照；一旦发生误操作或冲突，可进入设置中心的数据与同步模块进行预览与恢复。

---

## 六、数据存储说明

- **主数据键**：`chrome.storage.local['spaceNavData']`（包含 spaces, folders, groups, bookmarks, tags, preferences, tombstones 等）。
- **壁纸二进制**：`IndexedDB['spacenav-wallpapers']`，通过 Content-Hash 进行去重索引。
- **本地专属偏好**：当前激活的 Space ID、各 Space 最后选中的目录等属于单机状态，不参与云端同步。
- **并发锁**：所有写操作通过 Web Locks (`spacenav:navigation-data`) 严格串行化，防止同一浏览器的多新标签页相互覆盖。

---

## 七、已知限制与边界

1. **单级目录限制**：文件夹只支持平铺一级，不支持树状递归文件夹。
2. **AList WebDAV 并发**：AList 忽略 HTTP 412 Precondition Failed，极端双设备并发写入时以后写入者覆盖为准，但客户端本地数据及不可变历史快照均具备完整的恢复链条。
3. **书签冲突处理**：书签冲突采用基于 `updatedAt` 时间戳的整对象 Last-Write-Wins (LWW)，不支持单字段 3-way 三方合并。
4. **4K 显示器验收**：已在 800px ~ 2560px 常见分辨率完成真实渲染验收；物理 4K 屏幕受限于测试硬件标记为未做硬件真机测试。

---

## 八、发布版本信息

- **当前版本**：`v1.0.0`
- **构建产物**：`releases/spacenav-v1.0.0.zip`
- **校验和**：`releases/spacenav-v1.0.0.sha256`
- **审计报告**：[S20 发布审计报告](file:///docs/RELEASE_AUDIT_S20.md)
