# 夸克网盘 Lite（Quark Cloud Drive Lite）

以"存储 + 传输"为核心的第三方夸克网盘桌面客户端（Rust 自研重写版），面向普通用户，剔除官方客户端中的 AI、学习、视频、活动、广告等模块。

- **当前版本**：v1.0.0 正式版（Windows / macOS / Linux）
- **技术栈**：Rust（workspace 核心库）+ Tauri 2 + React 19 + TypeScript + Vite + 纯 CSS 设计令牌（Windows 11 Fluent 风格 · 月光紫强调色）
- **许可证**：MIT（见 [LICENSE](LICENSE)）
- 完整路线图与协议实测记录见 [docs/PLAN.md](docs/PLAN.md)

## 功能特性

| 模块 | 能力 |
|---|---|
| 登录与账号 | 内置扫码登录（夸克 App 扫码，2 秒轮询，过期点击刷新）；Cookie 导入（备用）；会话写入系统钥匙串（不可用时降级 Argon2id + XChaCha20-Poly1305 加密文件）；启动自动校验与恢复会话；`__puus` 轮换写回；退出登录清理本机凭据 |
| 文件管理 | 目录浏览（面包屑 / 历史前进后退 / 目录树懒加载）、详细信息 / 列表 / 平铺三种视图、表头排序（文件夹置顶、中文拼音）、新建文件夹、`F2` 行内重命名、删除（移入回收站）、移动到 / 复制到（目录选择器）、属性面板、当前目录筛选与全盘搜索（服务端检索） |
| 回收站 | 列表、多选恢复、彻底删除（二次确认）、清空回收站、搜索过滤 |
| 传输中心 | 上传：预检 → 秒传校验 → 分片上传（OSS）→ 完成合并；下载：大文件（≥1 MiB）多连接 Range 并行、直链过期刷新、断点续传；任务队列（同时任务数 1–8）、全局限速、暂停 / 继续 / 取消 / 重试失败 / 清除已完成；实时速度与剩余时间；已完成下载可一键打开文件或在文件夹中定位；SQLite 持久化与重启自动恢复 |
| 文件夹与批量 | 递归上传本地文件夹、递归下载远端文件夹、批量下载 / 删除 / 移动 / 复制 |
| 分享 | 解析分享链接并选择性转存；从根目录勾选创建分享（有效期、提取码）；我的分享记录与取消分享 |
| 双向同步 | 本地目录 ↔ 网盘目录同步对；手动「立即同步」或定时扫描；冲突保留两份（远端版本另存 `*.conflict-remote-时间` 副本）；同步报告 |
| 隐私空间 | 独立密码（Argon2 哈希仅存本机）；解锁态仅存内存，离开页面自动锁定；锁定会取消并清理隐私传输任务；首次使用自动建立网盘 `/隐私空间` 目录 |
| 在线预览 | 图片、视频、音频、PDF、文本 / Markdown / 代码（≤12 MiB，`preview_blob`）；Office 与压缩包提示下载后打开 |
| 界面与交互 | Windows 11 资源管理器范式：自绘标题栏 + 多标签页、单层上下文命令栏、地址栏 + 搜索框、左侧导航窗格（快速访问 / 网盘目录树 / 云盘工具 / 容量与账号）、右侧详细信息 / 预览窗格、状态栏；完整快捷键（`Ctrl+T/W/Tab/1..9`、`Ctrl+L`、`Ctrl+F`、`Ctrl+Shift+N`、`Ctrl+A/C/X/V`、`F2`、`Delete`、`Alt+Enter`、`Alt+P`、`Alt+Shift+P`、`Alt+↑`、`Backspace`、`Alt+←/→`、`F5`、`Esc`）；深 / 浅 / 跟随系统三种主题；紧凑 / 标准两档密度 |
| 系统集成 | 系统文件选择框；系统默认程序打开本地文件 / 目录；打开下载目录与数据目录；便携模式（exe 同目录存在 `portable.flag` 时数据落到 `data/`）；启动时自动迁移旧品牌数据目录 |

## 项目结构

```
QuarkCloudDriveLite/
├─ Cargo.toml                     # Rust workspace（1.0.0）
├─ crates/
│  ├─ quark-protocol/             # 夸克 HTTP 协议：端点、Cookie 会话、模型、扫码登录、上传/下载/分享
│  ├─ quark-core/                 # 传输引擎（队列/并发/限速/断点/并行下载/重试/事件）、哈希、同步冲突规划
│  ├─ quark-store/                # SQLite（任务/设置/同步对/分享）+ 钥匙串/加密文件凭据
│  ├─ quark-testkit/              # 本地假夸克 API/OSS/CDN + 端到端契约测试
│  └─ quark-cli/                  # 内部协议探针 quark-probe（不随桌面端分发）
├─ apps/desktop/
│  ├─ src/                        # 前端：theme / ui / shell / features / lib（无 Tailwind，纯 CSS 令牌）
│  └─ src-tauri/                  # Tauri 2 命令层（57 个命令，仅做 IPC 与状态管理）
├─ .github/workflows/             # ci.yml（质量门禁）+ release.yml（三端构建与发布）
└─ docs/PLAN.md                   # 项目大纲、里程碑与协议实测记录
```

## 快速开始

### 核心库测试（无需真实账号）

```bash
cargo test --workspace
```

通过 `quark-testkit` 本地假服务覆盖：扫码登录换 Cookie、未登录鉴权失败、目录增删改查、分片上传、秒传、下载、Range 断点续传、多连接并行下载、全盘搜索、移动、复制、回收站列表/恢复/彻底删除等 24 个测试。

### 桌面端开发与打包

```bash
cd apps/desktop
npm install
npm run tauri dev    # 启动桌面窗口（需要系统 WebView2 与 Rust 工具链）
npm run tauri build  # 产出当前平台安装包
```

> 正式版仅支持桌面容器运行：直接 `npm run dev` 并用浏览器打开只会看到「请在桌面客户端中运行」提示页，不再提供演示数据或浏览器预览模式。

### 手工启动假夸克服务

```bash
cargo run -p quark-testkit --bin fake_server
```

终端会输出假服务地址、测试票据与测试 Cookie，可用 `quark-probe` 对接：

```bash
cargo run -p quark-cli -- --api-base http://127.0.0.1:<port> --cookie 'test-cookie' ls
```

## 下载与发布

GitHub Releases 提供以下产物（由 `.github/workflows/release.yml` 在推送 `v*` 标签或手动触发时自动构建，先生成 draft Release 供检查后发布）：

| 平台 | 产物 |
|---|---|
| Windows x64 | NSIS 安装包（`.exe`）、MSI、绿色便携版 `QuarkCloudDriveLite_<版本>_windows-x64_portable.zip`（含 `portable.flag` 与 `README.txt`，附 `.sha256`） |
| macOS | Apple Silicon（arm64）与 Intel（x64）各自的 `.dmg` |
| Linux x64 | `.AppImage` 与 `.deb` |

**Windows 绿色便携版**：解压到可写目录后双击 `QuarkCloudDriveLite.exe`；数据（SQLite、设置、下载、凭据降级文件）保存在同目录 `data/`，可整体拷贝到 U 盘；依赖系统 WebView2 运行时（Windows 11 / 已更新的 Windows 10 自带）。

**未签名提示**：当前安装包未做代码签名，Windows SmartScreen 需点「更多信息 → 仍要运行」，macOS 首次打开需右键「打开」。

### 发版流程

```bash
# 首次上传仓库
git init && git add -A && git commit -m "chore: initial commit"
git remote add origin https://github.com/<you>/QuarkCloudDriveLite.git
git push -u origin main

# 发版：更新版本号（Cargo.toml / apps/desktop/src-tauri/Cargo.toml / apps/desktop/package.json / tauri.conf.json）并提交后
git tag v1.0.0 && git push origin v1.0.0
# Actions → Release 跑完后到 Releases 检查 draft 并手动 Publish
```

`ci.yml` 会在 push main / PR 时运行前端构建、`cargo test --workspace` 与 `src-tauri` `cargo check`。

## v1.0.0 正式版变更（2026-12-23）

- **彻底移除演示数据与浏览器预览模式**：删除 `lib/mock.ts` 及全部演示数据分支；浏览器直接打开只显示「请在桌面端运行」引导页；生产构建产物中不含任何演示 / 账号数据；页面文案不再出现「浏览器预览 / 演示」字样。
- **新增 4 个后端命令（命令总数 57 个）**：`refresh_account`（刷新会员与容量）、`download_dir`（解析默认下载目录）、`open_download_dir`（创建并打开下载目录）、`open_in_system`（系统默认程序打开文件或在文件管理器中定位）；`app_info` 增加 `data_dir` 与「正式版」标识。
- **容量实时刷新**：传输完成、删除、复制、新建等操作后自动刷新账号容量；设置页账号卡片提供手动「刷新」按钮。
- **主题跟随系统**：设置页新增「跟随系统 / 浅色 / 深色」三档主题切换（默认跟随系统，监听 `prefers-color-scheme` 实时切换）；标题栏保留一键切换深浅色。
- **本地文件快捷操作**：传输页中已完成的下载任务提供「打开文件」「在文件夹中显示」图标按钮，命令栏「…」中提供「打开下载目录」；设置页下载目录支持一键打开，关于面板展示数据目录并可打开。
- **登录页精简**：移除浏览器预览入口与过时说明，只保留扫码登录与 Cookie 导入；登录页文案更新为正式版表述。
- **性能与工程**：移除 Tailwind 依赖与旧样式残留；版本号统一为 1.0.0；README / PLAN / 发版流程同步正式版。

## UI/UX 架构（Windows 11 资源管理器范式）

`apps/desktop/src` 按 Windows 11 文件资源管理器与 Fluent 2 规范组织：

```
src/
├─ theme/     tokens.css（Fluent 2 三层令牌 · 浅/深色 · 月光紫强调色） base.css
├─ ui/        Icons / Menu（菜单·下拉）/ Dialog（Modal·Confirm·Prompt）/ misc / ui.css
├─ shell/     TitleBar（自绘标题栏 + 多标签）CommandBar（上下文命令栏）AddressBar（导航 + 面包屑 + 搜索）
│             NavigationPane（主页 / 快速访问 / 网盘目录树 / 云盘工具 / 容量与账号）StatusBar
├─ features/  home / files / transfer / recycle / share / sync / privacy / settings / login
└─ lib/       backend.ts（Tauri 调用封装）/ types / format / tabs（标签持久化）/ recents（最近与固定）
              fileType.ts / dnd.ts / window.ts（窗口控制）
```

**关键实现**

- **视觉**：Windows 11 原生 Fluent 风格；月光紫强调色（浅色 `#6D4AE6` / 深色 `#8B6DF2`）；4px 栅格、圆角 4/8、细边框、轻微提亮悬停；紧凑密度默认（行高 30px、命令栏 38px、地址栏 36px），可切至标准密度（行高 38px）。
- **自绘标题栏 + 多标签**：`tauri.conf.json` 设置 `decorations: false`，`capabilities/default.json` 授予窗口最小化 / 最大化 / 还原 / 关闭 / 拖拽 / 查询最大化权限；标签支持 `Ctrl+T/W/Tab/1..9`、中键关闭、右键（关闭 / 关闭其他 / 关闭右侧 / 复制标签页），组合与路径持久化到 localStorage 并在重启后恢复。取舍：自绘标题栏下 Windows 11 Snap Layouts 悬停面板不可用。
- **命令栏**：固定高单层、上下文敏感（文件页：新建▾ / 剪切 / 复制 / 粘贴 / 重命名 / 下载 / 删除 / 排序▾ / 视图▾ / 显示▾ + 「…」更多；传输 / 回收站 / 分享 / 同步 / 隐私空间 / 设置各自注册命令）。
- **地址栏**：后退 / 前进 / 上一级 + 可点击且可作拖拽目标的面包屑 + 搜索框；文件页支持「当前目录 / 全盘」搜索切换（全盘搜索 320ms 防抖、分页加载更多）。
- **导航窗格**：主页、快速访问（目录树右键固定 / 取消固定）、我的网盘目录树（懒加载 + 祖先环检测 + loading + 请求去重 + 自动展开祖先链 + 滚动到当前项，根除旧版点箭头卡死）、云盘工具（传输角标）、容量卡片与账号。
- **文件视图**：双击打开（文件夹进入、可预览文件呼出预览窗格、其余下载）；两级右键菜单（图标行 + 分组）；拖拽到目录树 / 面包屑 / 文件夹行（默认移动，Ctrl 复制）；应用内剪贴板跨标签粘贴；右侧详细信息 / 预览互斥窗格。
- **主页**：欢迎区 + 快捷操作；固定目录卡片；最近文件（预览 / 下载记录于 localStorage，可清除）；快捷键提示。
- **只读验证 / 回归**：无头 Chrome + CDP 交互回归（通过外部注入 Tauri 桥接模拟数据，不写入仓库）12/12 通过：桌面端提示页、登录态恢复与主页、容量账号、文件列表、目录树展开、设置页三档主题 / 数据目录 / v1.0.0、浅色主题切换、传输页打开 / 定位按钮、无运行时异常。

## 协议与真账号验证摘要

- **业务 API**：`https://drive-pc.quark.cn/1/clouddrive`，公共参数 `pr=ucpro&fr=pc`；请求带浏览器 UA 与 `Referer: https://pan.quark.cn/`。
- **登录**：`uop.quark.cn/cas/ajax/*` 取 token / 换 service ticket，再换 HttpOnly Cookie；关键 Cookie 字段 `__pus`（主凭证，必须）、`__puus`（会轮换）、`__kps`、`__uid`。仅含 `__puus` 等字段、缺少 `__pus` 的会话会被判为游客（`401 / 31001 require login [guest]`）。
- **下载**：`POST /file/download`（请求体 `{"fids":[...]}`）取直链；网页版 Cookie 直连 CDN 返回 200/206，支持 Range 断点续传；实测 846 KB 文件下载校验一致。
- **上传**：`upload/pre` → `update/hash`（秒传）→ `upload/auth` + OSS 分片 PUT → `CompleteMultipartUpload` → `upload/finish`；上传域需拼成 `https://{bucket}.pds.quark.cn/{obj_key}`；实测 677 字节文本上传、回读 sha256 一致，同名上传自动生成 `名称(1)`。
- **文件与回收站**：`GET /file/search`（`metadata._total`）、`POST /file/move`、`POST /file/copy`、`GET /file/recycle/list`、`POST /file/recycle/recover`、`POST /file/recycle/remove`（`select_mode:2` + `record_list`）均已用真账号实测并通过；实测后临时目录 / 文件已全部清理。
- **分享**：`/share/*` 路径来自社区实测归纳，尚未用真账号二次校准；首次使用报错会把服务端返回原样呈现。
- 更详细的字段级记录见 `docs/PLAN.md §7`、`§8`。

## 已知限制

- 第三方客户端使用夸克网页端接口，官方调整后可能失效；账号与数据风险由使用者自行承担。
- 分享接口未真账号校准（见上）；隐私空间为「独立密码 + 独立网盘目录」实现，尚未对接夸克官方隐私空间专用接口。
- 多连接并行下载、文件夹批量传输目前通过假服务契约测试与真账号小文件回归验证，超大文件 / 深层目录未做长时压测。
- 安装包未签名；自绘标题栏下 Windows 11 Snap Layouts 不可用；自动更新暂未接入。
- 三端 GitHub Actions 构建工作流已就绪，但尚未在远端实际跑过一次（发版后请在 Actions 检查 draft 产物）。

## 合规声明

- 本项目为第三方个人账号文件管理客户端，与夸克官方无任何关联。
- 接口来自夸克网页端，可能随官方更新失效；账号与数据风险由使用者自行承担。
- 不绕过会员、限速、付费能力与人机校验；请只操作自己的账号数据并保留本地备份。
- 参考的开源项目（quarkpan-rs GPL-3.0、QuarkDrive MIT、quark-netdisk-cli MIT、pan-dl）仅作协议与设计参考，代码为自研实现。
