<div align="center">
  <img src="docs/screenshots/banner.png" alt="夸克网盘 Lite — Quark-Clouddrive-Lite" width="100%" />
</div>

<div align="center">

[![Version](https://img.shields.io/badge/version-v1.1.3-8B6DF2?style=flat-square)](https://github.com/Snowmelt-Luna/quark-clouddrive-lite/releases)
[![License](https://img.shields.io/badge/license-MIT-2F9E6E?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D4?style=flat-square)](#下载安装)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/core-Rust-DEA584?style=flat-square&logo=rust&logoColor=white)](crates/)

</div>

**夸克网盘 Lite** 是一个只保留「存储 + 传输」的第三方夸克网盘桌面客户端。没有 AI 弹窗、没有视频流、没有学习频道、没有活动广告——打开就是你的文件。

- **像资源管理器一样顺手**：多标签页、地址栏面包屑、命令栏、目录树、右键菜单，双击打开、`F2` 重命名、`Delete` 删除，快捷键不用重新学。
- **传输能力完整**：上传秒传、大文件多连接并行下载、断点续传、任务队列、实时速度与剩余时间、重启自动恢复。
- **该有的都有**：回收站、全盘搜索、移动 / 复制、分享转存、双向同步、隐私空间、图片 / 音视频 / PDF / 文本在线预览。
- **干净、透明、克制**：登录态只存在系统钥匙串，只访问夸克自有域名，不绕过会员、限速、付费能力与人机校验。

> [!TIP]
> 不想看文档，只想马上用？到 **[Releases](https://github.com/Snowmelt-Luna/quark-clouddrive-lite/releases)** 下载安装包或 Windows 绿色便携版，打开后用夸克 App 扫码即可登录。

---

## 下载安装

前往 **[Releases 页面](https://github.com/Snowmelt-Luna/quark-clouddrive-lite/releases/latest)** 选择适合你系统的版本：

| 你的设备 | 推荐下载 | 说明 |
|---|---|---|
| Windows 10 / 11 x64 | **安装版**：`Quark-Clouddrive-Lite_*_x64-setup.exe` 或 `.msi` | 一路下一步安装；依赖系统自带的 WebView2 运行时 |
| Windows 10 / 11 x64 | **绿色便携版**：`Quark-Clouddrive-Lite_*_windows-x64_portable.zip` | 解压即用；数据保存在程序旁的 `data\` 文件夹，可整体拷进 U 盘 |
> [!NOTE]
> 当前自动构建**仅提供 Windows 版**。macOS 与 Linux 暂不提供官方安装包，可按 [开发文档](docs/DEVELOPMENT.md) 自行构建。
>
> 安装包目前**未做代码签名**：Windows 若出现 SmartScreen 提示，点「更多信息 → 仍要运行」。绿色便携版压缩包旁附有 `.sha256` 可用于校验。

更详细的安装步骤（含 WebView2 缺失、便携版迁移等）见 **[安装与使用指南](docs/USER_GUIDE.md#安装与启动)**。

---

## 界面预览

<div align="center">
  <img src="docs/screenshots/preview.jpg" alt="全部文件 + 在线预览窗格" width="100%" />
  <sub>全部文件：详细信息视图 + 右侧在线预览窗格，双击即可预览</sub>
</div>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/home.jpg" alt="主页"><br><sub><b>主页</b>：快速访问、最近文件与常用操作</sub></td>
<td width="50%"><img src="docs/screenshots/transfer.jpg" alt="传输中心"><br><sub><b>传输中心</b>：实时速度、剩余时间、队列与批量控制</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/settings.jpg" alt="设置"><br><sub><b>设置</b>：主题跟随系统、下载目录、并发与限速</sub></td>
<td width="50%"><img src="docs/screenshots/files-light.jpg" alt="浅色主题"><br><sub><b>浅色主题</b>：深色 / 浅色 / 跟随系统三档切换</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/login.jpg" alt="扫码登录"><br><sub><b>登录</b>：内置二维码，手机夸克 App 扫一扫</sub></td>
<td width="50%"><img src="docs/screenshots/recycle.jpg" alt="回收站"><br><sub><b>回收站</b>：误删文件可恢复，也可彻底清空</sub></td>
</tr>
</table>

---

## 功能一览

| | 功能 | 能做什么 |
|---|---|---|
| 📁 | **文件管理** | 详细信息 / 列表 / 平铺三种视图，文件夹置顶与中文拼音排序；新建文件夹、重命名、删除、移动、复制到任意目录；查看属性（大小、时间、MD5 等） |
| 🔍 | **全盘搜索** | 搜索框一键在「当前目录筛选」与「全盘搜索」间切换，跨目录找文件，按类型筛选、滚动加载更多 |
| ⬆️ | **上传** | 选择文件或整个文件夹上传（自动在网盘里建好目录结构）；相同内容秒传；分片上传可重试；同名文件不覆盖，自动生成 `名称(1)` |
| ⬇️ | **下载** | 单文件、批量文件、整个文件夹下载；大文件默认 8 连接并行（最高 16）；断点续传（暂停后恢复从断点继续）、直链过期自动换链、MD5/SHA1 完整性校验；完成后可一键「打开文件」或「在文件夹中显示」 |
| 🚀 | **传输中心** | 任务队列（同时运行 1–8 个任务）、全局限速、实时速度与剩余时间；全部暂停 / 恢复 / 重试失败 / 清除已完成；关掉应用再打开自动续传 |
| 🗑️ | **回收站** | 删除先进入回收站，可多选恢复原位置、彻底删除或一键清空 |
| 🖼️ | **在线预览** | 图片、视频、音频、PDF、文本 / Markdown / 代码直接看（≤12 MB）；侧边预览窗格不打断浏览 |
| 🔗 | **分享** | 粘贴别人的分享链接 + 提取码，勾选文件转存到自己的网盘；也能从根目录勾选文件创建分享（有效期、提取码） |
| 🔄 | **双向同步** | 把本地文件夹和网盘目录配成一对，手动或定时同步；两边内容不同时自动保留两份，不会静默覆盖 |
| 🔒 | **隐私空间** | 独立密码解锁，解锁状态只存在内存里；离开页面自动上锁并清理隐私传输任务 |
| 🎨 | **界面与主题** | Windows 11 Fluent 风格 + 月光紫强调色；深色 / 浅色 / 跟随系统；紧凑 / 标准两种密度 |
| 💻 | **系统集成** | 系统文件选择框、系统默认程序打开文件、打开下载目录与数据目录；绿色便携模式；旧版本数据自动迁移 |

---

## 三分钟上手

1. **安装并启动**：从 [Releases](https://github.com/Snowmelt-Luna/quark-clouddrive-lite/releases/latest) 下载对应版本并打开。
2. **登录**：用手机夸克 App 扫描窗口里的二维码并确认；也可以在「Cookie 导入」中粘贴网页会话 Cookie（备用方案）。
3. **开始使用**：
   - 把本地文件 / 文件夹**直接拖进窗口**，就会上传到当前文件夹；
   - 双击文件夹进入，双击可预览的文件打开右侧预览窗格，其他文件会自动加入下载队列；
   - 选中条目后按 `F2` 重命名、`Delete` 移到回收站，或在右键菜单里移动 / 复制 / 查看属性。

> [!IMPORTANT]
> 第一次使用请先看 **[使用指南](docs/USER_GUIDE.md)**，里面有每个页面、每种操作和常见提示的完整说明。

---

## 常用快捷键

| 按键 | 作用 | 按键 | 作用 |
|---|---|---|---|
| `Ctrl + T` | 新建标签页 | `Ctrl + W` | 关闭当前标签页 |
| `Ctrl + Tab` | 切换标签页 | `Ctrl + 1…9` | 跳到第 N 个标签页 |
| `Ctrl + L` | 聚焦地址栏 | `Ctrl + F` / `Ctrl + E` | 聚焦搜索框 |
| `Ctrl + Shift + N` | 新建文件夹 | `F2` | 重命名选中项 |
| `Delete` | 移入回收站 | `Alt + Enter` | 查看属性 |
| `Ctrl + C` / `X` / `V` | 复制 / 剪切 / 粘贴 | `Ctrl + A` | 全选 |
| `Alt + ↑` / `Backspace` | 返回上一级 | `Alt + ←` / `→` | 后退 / 前进 |
| `Alt + P` | 预览窗格 | `Alt + Shift + P` | 详细信息窗格 |
| `F5` | 刷新 | `Esc` | 关闭菜单 / 取消选择 |

完整快捷键表见 [使用指南 · 快捷键](docs/USER_GUIDE.md#快捷键速查)。

---

## 文档导航

| 文档 | 写给谁 | 内容 |
|---|---|---|
| **[使用指南](docs/USER_GUIDE.md)** | 所有用户 | 安装、登录、界面导览、文件与传输操作、分享 / 同步 / 隐私空间、设置、便携版与数据目录 |
| **[常见问题 FAQ](docs/FAQ.md)** | 遇到问题的用户 | 安装启动、登录、上传下载、同步、隐私空间、主题与界面、安全隐私、故障排查 |
| **[数据与安全说明](docs/SECURITY.md)** | 关心隐私的用户 | 登录凭据存在哪、访问哪些网络、本地保存了什么、隐私空间的边界、如何彻底清理数据 |
| **[开发与构建](docs/DEVELOPMENT.md)** | 开发者 / 贡献者 | 技术栈、目录结构、本地运行、测试、打包与 GitHub Actions 发版、协议摘要 |
| **[项目大纲与协议记录](docs/PLAN.md)** | 技术读者 | 产品决策、里程碑与真账号协议实测记录 |

---

## 常见问题（速览）

<details>
<summary><b>为什么没有账号密码登录？</b></summary>

夸克网页端本身没有独立的账号密码登录接口，只有扫码与手机验证码。本客户端采用「扫码登录 + Cookie 导入」两条路径，均已验证可用。详见 [FAQ · 登录与账号](docs/FAQ.md#登录与账号)。
</details>

<details>
<summary><b>会不会像官方客户端那样弹广告、推视频？</b></summary>

不会。这里只有文件与传输，没有任何推荐、活动入口、信息流与统计上报。
</details>

<details>
<summary><b>支持哪些系统？</b></summary>

当前自动构建与发布仅面向 **Windows 10 / 11（x64）**，由 GitHub Actions 自动构建安装包与绿色便携版。代码本身保持跨平台，macOS / Linux 可按 [开发文档](docs/DEVELOPMENT.md) 自行构建。
</details>

<details>
<summary><b>绿色便携版怎么用？换电脑还能用吗？</b></summary>

解压后双击 `Quark-Clouddrive-Lite.exe` 即可，数据库、设置和下载都在同目录 `data\` 下，整个文件夹可以拷到 U 盘。登录凭据保存在系统钥匙串中，换电脑需要重新登录一次。详见 [使用指南 · 便携模式](docs/USER_GUIDE.md#便携模式与数据目录)。
</details>

<details>
<summary><b>同步会删掉我的文件吗？</b></summary>

不会。同步只做新增与更新，**不会删除**本地或网盘里的任何文件；当前仅比较所选目录的第一层文件，不递归子目录。详见 [使用指南 · 同步空间](docs/USER_GUIDE.md#同步空间)。
</details>

更多问题请看 **[FAQ](docs/FAQ.md)**。

---

## 数据与安全

- **凭据**：登录 Cookie 保存在系统钥匙串（Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service），不会明文写在本地文件或日志里。
- **网络**：客户端只访问 `*.quark.cn` 域名，不向任何第三方发送账号信息，没有遥测或统计。
- **本地数据**：任务、设置、同步对与分享记录保存在本机 SQLite 数据库；下载文件位于你指定的下载目录。
- **边界**：这是非官方第三方客户端，不绕过会员、限速、付费能力与人机校验；请只操作自己的账号并保留本地备份。

完整说明见 **[数据与安全说明](docs/SECURITY.md)**。

---

## v1.1.3 更新

- **暂停 / 恢复不再重下**：大文件并行下载的每个分片进度会持久化到 `.qdrpart.state`，点暂停、失败或重启后再恢复，只补下未完成区间，进度从断点继续；完成后自动清理临时文件。
- **右键菜单去重**：压缩包等不可预览文件不再出现两个「下载」项，只保留一个并与多选联动；可预览文件仍保留「预览」+「下载」。
- **安装版默认下载目录**：安装版留空时默认下载到系统用户「下载」文件夹（`%USERPROFILE%\Downloads`，跟随系统重定向），便携版仍保持程序旁 `data\downloads`；手动指定目录照旧生效。

## v1.1.2 更新

- **下载提速**：实测夸克服务端对单连接限速约 0.5 MB/s、多连接可线性叠加；默认下载连接数由 3 提升到 8、上限由 8 提升到 16（设置页同步），大文件下载明显更快。下载取链升级为官方桌面客户端 UA 与公共参数，兼容性更好。
- **便携版路径修复**：升级到新目录后不再沿用旧便携目录的绝对下载路径；迁移时自动重置为跟随当前程序目录（设置页留空即跟随，仍可手动指定绝对路径）。
- **性能与稳定性**：SQLite 开启 `synchronous=NORMAL`；单连接下载进度写库与进度事件按 512 KB / 250 ms 节流；分享接口按官方客户端参数校准。

## v1.1.1 更新

- **大文件下载修复**：下载链路改用夸克官方桌面客户端身份获取直链与分片，解决网页端 UA 对超过 100 MB 文件返回 `23018 / download file size limit` 的问题；同时把该错误转译为可执行的提示文案。
- **标签页体验修复**：左侧导航「主页」改为复用已有主页标签，不再反复新建；启动时自动清理历史重复的主页标签（`+` 与 `Ctrl+T` 仍可显式多开）。
- **导航常驻**：「云盘工具」固定在侧栏容量卡上方，目录树展开多层时也不再被挤出视口。

## v1.1.0 更新

- **登录态失效可自恢复**：协议层统一识别 HTTP 401 / 业务码 31001，后端主动推送过期事件，前端弹出「登录已过期」引导重新登录；本地任务、设置与同步对完整保留。轮换后的 `__puus` 会自动写回系统钥匙串，减少重复登录。
- **下载完整性校验**：云端文件带 MD5 / SHA1 时，下载完成后流式核验；校验不通过会删除损坏文件并在任务中给出明确原因（单连接、并行下载与断点续传均适用）。
- **设计系统规范化**：补齐 raw → semantic → component 三层令牌；修正浅色辅助文字（3.15:1 → 5.04:1）与深色主按钮（3.77:1 → 5.12:1）对比度，达到 WCAG AA；字重收敛到 400 / 500；去除装饰性渐变。

---

## 已知限制

- 分享相关接口来自社区实测归纳，尚未用真实账号二次校准；如果解析或创建失败，欢迎带着错误提示到 [Issues](https://github.com/Snowmelt-Luna/quark-clouddrive-lite/issues) 反馈（**请不要附带 Cookie 或含敏感信息的截图**）。
- 隐私空间是「独立密码 + 独立网盘目录」实现，并非夸克官方隐私空间专用接口。
- 安装包未签名（见上文提示）；自动更新暂未接入，请关注 Releases 页面。
- 当前仅提供 Windows 自动构建产物；macOS / Linux 可按开发文档自行构建。
- Windows 上使用自绘标题栏，因此不显示系统 Snap Layouts 悬停面板（拖拽吸附与双击最大化仍正常）。

---

## 参与贡献

欢迎提交 Issue 和 Pull Request。开发环境搭建、测试命令、代码结构与发版流程见 **[开发与构建](docs/DEVELOPMENT.md)**。

```bash
git clone https://github.com/Snowmelt-Luna/quark-clouddrive-lite.git
cd quark-clouddrive-lite
cargo test --workspace                # 核心库 28 个测试（本地假服务，无需真实账号）
cd apps/desktop && npm install && npm run tauri dev
```

---

## 声明

- 本项目是第三方个人账号文件管理客户端，**与夸克官方无任何关联**。
- 接口来自夸克网页端，可能随官方更新失效；账号与数据风险由使用者自行承担。
- 不绕过会员、限速、付费能力与人机校验，请只操作自己的账号数据。
- 参考的开源项目（quarkpan-rs、QuarkDrive、quark-netdisk-cli、pan-dl）仅作协议与设计参考，代码为独立实现。
- 项目以 [MIT License](LICENSE) 开源。

<div align="center"><sub>如果这个项目让你的夸克网盘清静了一点，欢迎点个 Star ⭐</sub></div>
