# 开发与构建

> 面向开发者与贡献者：项目结构、本地运行、测试、打包与自动发版，以及前端设计系统的组织方式。
> 产品的完整功能说明请看 **[使用指南](USER_GUIDE.md)**；协议实测细节见 **[项目大纲与协议记录](PLAN.md)**。

## 技术栈

| 层 | 选型 |
|---|---|
| 语言 / 运行时 | Rust（2021 edition）+ Tokio |
| 桌面壳 | Tauri 2（`decorations: false` 自绘标题栏，窗口权限在 `capabilities/default.json`） |
| 前端 | React 19 + TypeScript + Vite 6 + 纯 CSS 设计令牌（已移除 Tailwind） |
| HTTP 客户端 | `reqwest`（rustls，无 OpenSSL 运行时依赖） |
| 持久化 | `rusqlite`（bundled SQLite，WAL）；凭据 `keyring`（系统钥匙串） |
| 密码学 | `argon2` + `chacha20poly1305`（可选加密凭据降级、隐私空间密码哈希） |
| 测试 | `quark-testkit` 本地假夸克 API / OSS / CDN + 契约测试 |
| 图标 | `apps/desktop/scripts/gen-icons.mjs`（纯 Node 生成 png / ico / icns） |

## 仓库结构

```
Quark-Clouddrive-Lite/
├─ Cargo.toml                     # Rust workspace（版本 1.2.0）
├─ crates/
│  ├─ quark-protocol/             # 夸克 HTTP 协议：端点集中定义、Cookie 轮换、模型、扫码登录、文件/上传/下载/分享
│  ├─ quark-core/                 # 传输引擎（队列/并发/限速/多连接/断点/重试/事件）、文件哈希、同步冲突规划
│  ├─ quark-store/                # SQLite（tasks / settings / sync_pairs / shares）+ 系统钥匙串凭据
│  ├─ quark-testkit/              # 假夸克服务（axum）与端到端契约测试
│  └─ quark-cli/                  # 内部协议探针 `quark-probe`（不随桌面端分发）
├─ apps/desktop/
│  ├─ src/                        # 前端：theme / ui / shell / features / lib
│  ├─ src-tauri/                  # Tauri 2 命令层（68 个命令，仅 IPC 转发与状态管理）
│  └─ scripts/gen-icons.mjs
├─ docs/                          # 用户文档 + 设计/协议记录 + 截图
├─ .github/workflows/
│  ├─ ci.yml                      # push main / PR：前端构建 + Rust 测试 + Tauri 检查
│  └─ release.yml                 # 推送 v* 标签：仅构建 Windows 版并创建 draft Release
└─ LICENSE (GPL-3.0-only)
```

## 架构总览

```mermaid
flowchart LR
  subgraph UI["apps/desktop 前端 (React + 纯 CSS 令牌)"]
    Shell["shell：TitleBar / CommandBar / AddressBar / NavigationPane / StatusBar"]
    Feat["features：home · files · transfer · recycle · share · sync · privacy · settings · login"]
    Lib["lib：backend.ts（invoke 封装）· tabs · recents · fileType · dnd · window"]
    Shell --> Feat --> Lib
  end

  subgraph Tauri["src-tauri（Tauri 2 命令层 · 68 命令）"]
    Cmd["auth / files / transfer / recycle / share / sync / privacy / settings / system / tray / proxy / update"]
  end

  subgraph Core["crates"]
    Engine["quark-core：TransferEngine（队列 · 并发 · 限速 · 并行下载 · 重试）"]
    Proto["quark-protocol：QuarkClient（端点 · Cookie 轮换 · 上传 OSS · 下载 Range）"]
    Store["quark-store：SQLite + CredentialStore（钥匙串）"]
  end

  Quark["*.quark.cn 接口 / OSS / CDN"]
  Disk["本地文件系统 / 文件选择框"]

  Lib -- "IPC invoke" --> Cmd
  Cmd --> Engine
  Cmd --> Proto
  Cmd --> Store
  Cmd -- "事件 transfer-event" --> Lib
  Engine --> Proto
  Engine --> Store
  Engine --> Disk
  Proto --> Quark
  Store --> Disk
```

## 本地开发

### 前置环境

- Rust 工具链（stable）与 Cargo
- Node.js LTS + npm
- Tauri 2 对应平台依赖：
  - Windows：Visual Studio Build Tools（MSVC）与 WebView2（Windows 11 已自带）
  - macOS：Xcode Command Line Tools
  - Linux：`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf` 等（`ci.yml` 里有完整的 apt 安装列表）

### 安装与运行

```bash
# 1) 前端依赖
cd apps/desktop
npm install

# 2) 启动桌面窗口（真实 Tauri 容器 + 真实协议）
npm run tauri dev

# 3) 或仅做前端类型检查与产物构建
npm run build          # tsc --noEmit && vite build
```

> [!NOTE]
> 正式版不包含演示数据与浏览器预览模式：直接 `npm run dev` 后在浏览器打开只会看到「本应用需要在桌面客户端中运行」引导页。前端界面调试请使用 `npm run tauri dev`。

### 核心库测试（无需真实账号）

```bash
cargo test --workspace
```

当前共 **33 个测试**（另有 src-tauri 命令层 4 个单元测试），核心库测试全部走 `quark-testkit` 本地假服务：

| crate | 测试数 | 覆盖内容 |
|---|---|---|
| `quark-core` | 5 | 哈希、断点计算、同步冲突规划、文件名清洗等 |
| `quark-protocol` | 13 | Cookie 解析与 `__puus` 轮换、API 信封、模型归一化、下载客户端 UA 与 23018 转译、代理配置校验与客户端构建（HTTP / SOCKS5 / 认证 / 密码脱敏）、版本比较等 |
| `quark-store` | 6 | SQLite 任务 / 设置 / 同步对 / 分享 CRUD |
| `quark-testkit`（e2e） | 9 | 扫码登录换 Cookie、鉴权失败、目录 CRUD、分片上传、秒传、下载与断点续传、多连接并行下载与暂停续传、全盘搜索 / 移动 / 复制 / 回收站恢复与彻底删除 |
| `src-tauri`（lib 单元测试） | 4 | 便携版旧下载目录重置、安装版默认下载目录、全局快捷键规范化、窗口越界修正 |

手工启动假服务与探针：

```bash
cargo run -p quark-testkit --bin fake_server
# 输出假服务地址与测试 Cookie 后：
cargo run -p quark-cli -- --api-base http://127.0.0.1:<port> --cookie 'test-cookie' ls
```

`quark-probe` 还支持 `member / ls / mkdir / rename / rm / upload / download / search / move / copy / recycle / restore / purge`，用于对接真实账号做只读或可回滚验证（**请勿在公开环境使用真实 Cookie**）。

### 修改后自检

```bash
# 前端类型检查 + 构建
cd apps/desktop && npm run build

# Rust workspace 测试
cargo test --workspace

# Tauri 壳类型检查
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
```

如果修改了 `apps/desktop/src-tauri/icons/*` 相关图标，可重新生成：

```bash
cd apps/desktop
npm run gen:icons
```

## 前端结构

```
apps/desktop/src/
├─ theme/
│  ├─ tokens.css      # 三层令牌：原始色阶 → 语义变量 → 组件变量；:root[data-theme=light/dark]
│  └─ base.css        # 重置、字体、滚动条、启动/提示屏
├─ ui/                # 图标、菜单/下拉、Modal/Confirm/Prompt、Spinner/EmptyState/ErrorBanner 等原语
├─ shell/             # TitleBar（标题栏 + 多标签）、CommandBar（上下文命令）、AddressBar（导航/面包屑/搜索）、
│                     # NavigationPane（主页/快速访问/目录树/工具/容量账号）、StatusBar、shell.css
├─ features/
│  ├─ files/          # FilesView（详情/列表/平铺 · 选中 · 快捷键 · 右键 · 拖拽 · 搜索）、DetailsPane、PreviewPane、
│  │                  # FolderPicker、FileIcon、files.css
│  ├─ home/           # 主页：快速访问 + 最近文件
│  ├─ transfer/       # 传输中心：汇总、筛选、速度/ETA、批量控制
│  ├─ recycle/ share/ sync/ privacy/ settings/ login/
│  └─ features.css / login.css
├─ lib/
│  ├─ backend.ts      # 所有 Tauri 命令的封装（invoke）
│  ├─ types.ts        # 前端类型
│  ├─ tabs.ts         # 标签模型、默认值规范化与 localStorage 持久化（qcl-tabs-v2）
│  ├─ recents.ts      # 最近文件与快速访问固定（localStorage）
│  ├─ fileType.ts     # 文件类型中文名与可预览判断
│  ├─ dnd.ts / window.ts / format.ts
└─ App.tsx / main.tsx
```

设计要点：

- **设计令牌**：月光紫强调色（浅色 `#6D4AE6` / 深色 `#8B6DF2`），4px 间距栅格，圆角 4/8，细边框；深浅两套语义变量通过 `data-theme` 切换，`data-density` 控制紧凑 / 标准密度；支持「跟随系统」。
- **自绘标题栏 + 多标签**：窗口最小化 / 最大化 / 还原 / 关闭 / 拖拽 / 最大化查询权限声明在 `apps/desktop/src-tauri/capabilities/default.json`（`core:window:allow-*`）。
- **目录树健壮性**：懒加载 + 祖先环检测 + 加载状态 + 请求去重 + 自动展开祖先链，避免异常数据导致递归或“点箭头卡死”。
- **命令栏上下文注册**：每个页面通过 `setCommands` 注册自己的 `CommandSet`（主按钮 + 更多菜单），`App.tsx` 只负责装配。
- **浏览器调试模式**：`isTauri` 为假时渲染「请在桌面端运行」提示页；`lib/backend.ts` 的 `call()` 在非 Tauri 环境抛出明确错误。

## 后端命令层（src-tauri）

`apps/desktop/src-tauri/src/lib.rs` 共注册 **57 个 Tauri 命令**，按职责分为：

- 基础与系统：`app_info`、`download_dir`、`open_download_dir`、`open_in_system`、`get_setting`、`set_setting`
- 认证：`auth_status`、`refresh_account`、`login_with_cookie`、`qr_login_start`、`qr_login_poll`、`qr_login_exchange`、`logout`
- 文件：`list_files`、`create_folder`、`rename_file`、`delete_files`、`search_files`、`move_files`、`copy_files`
- 回收站：`list_recycle`、`restore_recycle`、`delete_recycle`、`empty_recycle`
- 传输：`enqueue_download`、`enqueue_download_folder`、`enqueue_upload_paths`、`enqueue_upload_folder`、`list_tasks`、`pause_task`、`resume_task`、`cancel_task`、`delete_task`、`clear_finished_tasks`、`pause_all_tasks`、`resume_all_tasks`、`retry_failed_tasks`
- 引擎与预览：`preview_blob`、`get_engine_settings`、`set_engine_settings`
- 同步：`list_sync_pairs`、`create_sync_pair`、`delete_sync_pair`、`run_sync`
- 分享：`share_parse`、`share_save`、`share_create`、`list_shares`、`delete_share`
- 隐私空间：`privacy_status`、`privacy_setup`、`privacy_unlock`、`privacy_lock`、`privacy_list`、`privacy_upload`、`privacy_download`

默认数据目录解析顺序：便携模式（exe 同目录存在 `portable.flag`）→ `<exe>/data`；否则使用系统应用数据目录。启动时会把旧版本目录与数据库（`cn.quarkclouddrive.lite` / `quark-cloud-drive-lite.db`、`cn.quarkdiskrs.desktop` / `quarkdiskrs.db`）迁移到新位置。默认下载根目录：安装版取系统用户「下载」文件夹（`app.path().download_dir()`，失败回退数据目录 `downloads`），便携版固定为 `<data>/downloads`。传输引擎通过 `EngineSettings` 持久化 `max_tasks`（默认 2）、`download_connections`（默认 8，上限 16）、`rate_limit_kbps`；进度与状态通过 `transfer-event` 事件推送到前端（进度写库与事件按 512 KB / 250 ms 节流）。并行下载按固定分片（1–8 MiB，只依赖文件大小）写入 `<文件>.qdrpart`，分片进度持久化到 `<文件>.qdrpart.state`（原子写），暂停/取消/失败均保留以便恢复续传，完成后 rename 并清理状态文件。

## 协议层速查

所有端点集中在 `crates/quark-protocol/src/endpoints.rs`。需要真账号实测校准的要点详见 **[PLAN.md §7](PLAN.md#7-协议要点速查2026-12-22-真账号实测校准)**，包括：

- 业务域 `drive-pc.quark.cn`，请求需带浏览器 UA 与 `Referer: https://pan.quark.cn/`；
- Cookie 必须含 `__pus`（主凭证），`__puus` 会轮换；
- 下载是 `POST /file/download`，上传需把 `upload_url` 拼成 `https://{bucket}.pds.quark.cn/{obj_key}`；
- 搜索、移动、复制、回收站的实测请求体与字段（`metadata._total`、`select_mode:2 + record_list` 等）。

> [!WARNING]
> 分享相关接口（`/share/*`）目前仍是社区归纳路径，尚未真账号二次校准；隐私空间为本地密码 + 独立目录方案，未对接官方专用接口。

## 打包与发布

### 本地打包

```bash
cd apps/desktop
npm run tauri build
```

Windows 正式安装包建议使用 MSVC 工具链；首次打包会下载 NSIS / WiX 等打包器。

### GitHub Actions

| 工作流 | 触发条件 | 内容 |
|---|---|---|
| `.github/workflows/ci.yml` | push main、PR、手动 | 在 `ubuntu-22.04` 上安装 Tauri 依赖，`npm ci && npm run build`，`cargo test --workspace`，`cargo check` src-tauri |
| `.github/workflows/release.yml` | 推送 `v*` 标签、手动 | 仅 Windows：NSIS + MSI + 绿色便携 zip（含 `portable.flag`、`README.txt`、`.sha256`）。由 `tauri-apps/tauri-action` 创建 **draft Release** 并上传，Windows 绿色包用 `gh release upload` 追加到同一 Release |

手动触发 `release.yml` 会生成 `v<版本>-dev.<run号>` 标签，不污染正式版本。

### 发版步骤

1. 更新版本号：根 `Cargo.toml`（`[workspace.package] version`）、`apps/desktop/src-tauri/Cargo.toml`、`apps/desktop/package.json`、`apps/desktop/src-tauri/tauri.conf.json`（`package-lock.json` 只改顶层与 `packages[""]` 两处 `version`，**不要全量替换**，避免误改第三方依赖版本）；
2. 在 `README.md` 顶部新增 `## vX.Y.Z 更新` 段落，逐条写清本次修复与更新内容（**必填**：`release.yml` 会抽取该段落生成 Release 说明，缺失或为空会直接让发版失败）；
3. 更新文档（README 版本徽章、USER_GUIDE / FAQ / SECURITY / PLAN / DEVELOPMENT 等）；
4. 提交并推送 main，确认 CI 通过；
5. 打标签并推送：

```bash
git tag -a v1.2.0 -m "夸克网盘 Lite v1.2.0"
git push origin v1.2.0
```

6. 打开 GitHub Actions 查看 Release 工作流 Windows 构建结果（`Generate release notes from README` → 构建并上传 → `Apply release notes to draft release`）；
7. 构建完成后到 Releases 页面检查 **draft Release** 的说明是否包含本次修复与更新、安装包与绿色便携 zip 是否齐全，确认无误后点击 **Publish release**。

> 如果本机配置了不可用的 HTTP 代理，git 推送前可用 `git -c http.proxy= -c https.proxy= push origin main` 临时绕过。

## 已知限制与后续方向

- **分享接口**：`/share/*` 未真账号校准，首次使用后可根据服务端返回修正 `endpoints.rs` 与 `client.rs`。
- **隐私空间**：当前为本地密码 + 独立网盘目录方案，云端未额外加密。
- **同步**：仅比较目录第一层文件，不递归子目录，不做删除同步。
- **代理**：「跟随系统」读取 Windows / macOS 系统代理设置与环境变量（reqwest `system-proxy`），不支持 PAC 自动配置脚本；SOCKS5 使用 `socks5h`。
- **通知**：Windows 系统通知依赖系统通知权限；便携版未注册安装信息时通知可能显示 PowerShell/宿主名称；开发模式下通知由系统 Toast 呈现。
- **签名**：Windows 代码签名与 macOS 公证尚未配置；Snap Layouts 因自绘标题栏不可用。
- **大文件压测**：并行下载与文件夹批量传输已通过假服务契约测试和真账号小文件回归，尚未对超大文件做长时间压测。

## 贡献指引

1. Fork 仓库并从 `main` 创建分支；
2. 提交前确保 `cargo test --workspace`、`npm run build`、`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 全部通过；
3. 遵循现有代码风格：Rust 保持模块边界（协议 / 核心 / 存储 / 命令层），前端保持令牌与页面分层；
4. 不在代码、测试、截图、Issue 中出现真实 Cookie、账号或用户文件数据；
5. 提交 Pull Request 说明动机、改动点与验证方式。

## 许可证

[GNU General Public License v3.0（GPL-3.0-only）](../LICENSE)。
