# 夸克网盘 Lite（Quark-Clouddrive-Lite）项目大纲（v1 定稿）

> 面向开发者的技术记录：产品决策、里程碑与真账号协议实测。普通用户请先看 [使用指南](USER_GUIDE.md)，遇到问题查 [FAQ](FAQ.md)，开发与构建见 [开发文档](DEVELOPMENT.md)。

> 面向普通用户的三端桌面客户端（Tauri 2 + React/TS + Rust），自研夸克网盘，只做"存储 + 传输"及其必要扩展，去掉官方客户端的 AI、学习、视频、活动、广告等臃肿模块。

## 1. 已确认决策

| 项 | 决策 |
|---|---|
| 产品形态 | 桌面 GUI（不交付独立 CLI；`quark-cli` 仅作内部协议探针/验收工具，不打包给用户） |
| GUI 技术栈 | Tauri 2 + React 19 + TypeScript + Vite + 纯 CSS 设计令牌（Windows 11 Fluent 风格 · 月光紫强调色） |
| 目标平台 | 当前发布仅 Windows x64；代码保持跨平台，macOS / Linux 可自行构建 |
| 界面风格 | Windows 11 资源管理器范式（自绘标题栏 + 多标签页 + 单层命令栏 + 地址栏 + 导航窗格 + 状态栏）；深 / 浅 / 跟随系统主题；紧凑 / 标准密度 |
| 首版范围 | 存储 + 传输 + 回收站 + 分享转存/创建 + 双向同步 + 隐私空间 + 在线预览（常规媒体 + PDF） |
| 登录方式 | 扫码登录 + Cookie 导入（备用，已验证）；账号密码无原生接口，不做；实测网页版 Cookie（含 `__pus` + `__puus`）可直接上传下载 |
| 凭据存储 | 系统钥匙串（Windows Credential Manager / macOS Keychain / Linux Secret Service），无桌面环境时降级本地加密文件 |
| 在线预览 | 图片、音频、视频、文本/Markdown/代码、PDF；Office 仅显示元信息不解析 |
| 同步策略 | 手动/定时触发；冲突保留两份并提示 |
| 合规 | 仅个人账号文件管理，不绕过限速、会员、付费能力与人机校验；不复制 GPL 代码 |

## 2. Workspace 结构

```
Quark-Clouddrive-Lite/
├─ Cargo.toml                 # Rust workspace
├─ crates/
│  ├─ quark-protocol/         # 夸克 HTTP 协议：登录/Cookie 轮换/文件 API/上传 OSS/下载 CDN/分享/隐私空间
│  ├─ quark-core/             # 领域模型 + 传输引擎 + 同步引擎：调度、分片、重试、限速、断点、冲突
│  ├─ quark-store/            # SQLite（任务/分片/同步对/设置/目录缓存）+ 凭据存储（keyring + 加密降级）
│  ├─ quark-testkit/          # 本地假夸克 API + 假 OSS + 假 CDN，无账号跑集成测试
│  └─ quark-cli/              # 内部协议探针/验收工具（quark-probe）
├─ apps/
│  └─ desktop/                # Tauri 2 壳 + React/TS 前端
│     ├─ src/                 # 前端页面与组件
│     └─ src-tauri/           # Rust 命令层：仅 IPC 转发，业务在 crates
└─ docs/                      # PLAN.md、协议笔记、验收清单
```

## 3. 功能模块

### 3.1 登录与账号
- 二维码登录：`uop.quark.cn/cas/ajax/getTokenForQrcodeLogin` → 渲染二维码 → 每 2s 轮询 `getServiceTicketByQrcodeToken` → 换 HttpOnly Cookie。
- Cookie 导入（备用，已真账号验证）：从浏览器复制网页会话 Cookie（必须含 `__pus` 与 `__puus`），校验通过后登录。
- 正式版不提供手机验证码 / WebView 入口；会话失效时回到登录页重新扫码或导入。
- 会话持久化、启动自动恢复、`__puus` 轮换写回、失效重新登录且不清空传输队列。
- 退出登录清理钥匙串与内存会话。

### 3.2 文件管理
- 目录列表（分页/排序/面包屑）、新建文件夹、重命名、删除/移动/复制。
- 回收站：列表、恢复、彻底删除、清空。
- 搜索（关键词/类型筛选）、文件详情（大小、修改时间、fid、路径）。
- 多选、拖拽上传、右键菜单。

### 3.3 传输中心
- 上传：MD5 + SHA1 预检 → 秒传判断 → 分片直传 OSS → 完成合并；分片级重试与完成阶段重试。
- 下载：取下载信息 → 多连接 Range 分片 → 直链过期自动刷新 → 断点续传 → 完成后校验。
- 任务队列：进度/速度/剩余时间、暂停/继续/取消/重试、清空记录。
- SQLite 持久化，重启自动恢复未完成任务。
- 设置：下载目录、同时任务数、单文件连接数、全局限速（默认保守：2 任务、3 连接）。

### 3.4 分享
- 解析分享链接 + 提取码，查看分享目录、选择性转存到指定目录。
- 创建自己的分享（文件/目录、有效期、提取码）、分享列表、取消分享。

### 3.5 双向同步
- 建立"本地目录 ↔ 网盘目录"同步对。
- 手动"立即同步" + 定时扫描间隔。
- 冲突保留两份（重命名副本）并在界面提示。
- 同步记录、失败项重试。

### 3.6 隐私空间
- 独立密码解锁、独立内存会话、锁定即清内存。
- 浏览、上传、下载、移动；离开页面取消正在进行的隐私传输且不写 SQLite。
- 隐私令牌只发给隐私 API。

### 3.7 在线预览
- 图片查看器、音视频播放器（直链/代理流）、文本/代码/Markdown、PDF。
- Office 仅显示文件信息与"下载打开"。

### 3.8 设置与体验
- Windows 11 Fluent 风格界面（月光紫强调色）；深 / 浅 / 跟随系统三种主题；紧凑 / 标准两档密度；可折叠导航窗格。
- 默认下载目录（可选择、可打开）、同时任务数、单连接数、全局限速、快捷键表、账号刷新、数据目录展示与打开、关于信息。
- 开机自启、自动更新暂未纳入正式版。

## 4. 里程碑

| 阶段 | 内容 | 验收 |
|---|---|---|
| M0 地基 | workspace、错误体系、testkit 假服务、协议探针 | `cargo test` 全绿，假服务跑通 ls/上传/下载 |
| M1 协议与登录 | 扫码/短信/WebView 会话三路探测，确定可下载会话形态；Cookie 轮换与持久化 | 真账号登录成功，`member`/`ls` 与网页端一致 |
| M2 核心存储 | 文件 CRUD、搜索、回收站、容量信息 + Rust 命令 | 假服务 + 真账号双向验收 |
| M3 传输引擎 | 上传全链路（含秒传）、下载多连接 + 断点 + 校验、任务持久化 | 大文件中断恢复，SHA256 一致 |
| M4 桌面端框架 | Tauri 2 壳、登录页、可折叠侧边栏主布局、文件页、传输中心 | 三端 `tauri build` 出包，基础流程可用 |
| M5 扩展功能 | 分享转存/创建、双向同步、隐私空间、在线预览 | 各功能验收清单逐项通过 |
| M6 打磨发布 | 钥匙串接入、主题细化、错误提示、安装包/签名说明、风控调优 | 三端安装包构建通过 |
| v1.0.0 正式版 | 去除演示数据、主题跟随系统、容量刷新、系统打开集成、文档与版本定稿 | 构建 / 测试 / 无头界面回归通过（2026-12-23） |
| v1.1.0 可靠性与设计系统 | 会话失效统一识别与恢复、Cookie 轮换持久化、下载 MD5/SHA1 校验、三层设计令牌与对比度达标 | 26 个 Rust 测试 + 前端构建 + 界面回归通过（2026-12-23） |

## 5. 关键风险与对策

1. **登录会话类型**：扫码（UOP CAS）会话可能无法通过下载 CDN 的鉴权回调（quark-netdisk-cli 实测；与 QuarkDrive 项目结论冲突）。M1 第一件事用真账号验证；兜底 = 内嵌 WebView 网页登录提取 Cookie。
2. **账号密码登录无原生接口**：不做，改用扫码 + 短信 + WebView。
3. **短信登录可能触发滑块/人机校验**：出现即引导 WebView，不绕过。
4. **接口随时变更**：端点集中定义在 `quark-protocol::endpoints`；错误码显式返回，不静默失败。
5. **风控**：默认低并发、指数退避、失败熔断；不绕过会员限速或付费能力。
6. **隐私空间接口独立**：单独 token，不写库、不落日志。
7. **三端构建**：Linux 需 WebKitGTK 等系统依赖；Windows 建议 MSVC 工具链出正式包，CI 矩阵后置。

## 6. 参考项目（仅作协议与设计参考，代码自研）

- libquarkpan / quarkpan-rs（GPL-3.0）：https://github.com/niuhuan/quarkpan-rs/
- QuarkDrive（MIT）：https://github.com/xingzhe11011/quark-drive/
- quark-netdisk-cli（MIT）：https://www.npmjs.com/package/quark-netdisk-cli
- pan-dl 阶段三方案（登录链路实测）：https://github.com/zhengyuechushi/pan-dl

## 7. 协议要点速查（2026-12-22 真账号实测校准）

- 业务 API 域：`https://drive-pc.quark.cn`，路径前缀 `/1/clouddrive/`，公共参数 `pr=ucpro&fr=pc`；请求需带浏览器 UA 与 `Referer: https://pan.quark.cn/`。
- 登录域：`https://uop.quark.cn/cas/ajax/*`（取 token / 换 ticket）、`https://pan.quark.cn/account/info?st=...&lw=scan`。
- 关键 Cookie：`__pus`（主凭证，必须）`__puus`（轮换）`__kps` `__uid` `__kp` `__ktd`。实测缺 `__pus` 时业务接口返回 `401 / 31001 require login [guest]`，`/account/info` 返回 `{"success":true,"data":{}}`。
- `GET /member` 实测：`data.member_type`（如 `SUPER_VIP`）、`data.total_capacity`、`data.use_capacity`，时间戳为毫秒。协议层已把 `total_capacity` 映射为 `capacity`。
- `GET /file/sort?pdir_fid=&_page=&_size=&_fetch_total=1&_sort=file_type:asc,updated_at:desc` 实测：条目在 `data.list`；**总数在顶层 `metadata._total`**；`created_at`/`updated_at` 为毫秒（协议层归一化为秒）；`format_type` 为 MIME（如 `application/zip`，目录为空串）；列表项不带 `md5/sha1`。
- `POST /file/download`（**不是 GET**）请求体 `{"fids":["<fid>"]}`，返回 `data` 为入口数组（`fid` / `file_name` / `size` / `download_url` / `md5` / `range_size`）。直链域如 `dl-pc-zb.pds.quark.cn`。
- 下载鉴权实测：网页版 Cookie（同时含 `__pus` 与 `__puus`）直连 CDN 返回 200/206；61 KB 文件完整下载 sha256 一致；本地截断到 10000 字节后再次入队，Range 续传成功且 sha256 一致。
- 目录写操作实测（2026-12-22，测试数据已删除）：
  - 建目录 `POST /file` body `{pdir_fid, file_name, dir_path:"", dir_init_lock:false}` → `data.fid`。
  - 重命名 `POST /file/rename?pr=ucpro&fr=pc&uc_param_str=` body `{fid, file_name}`。
  - 删除 `POST /file/delete` body `{action_type:2, exclude_fids:[], filelist:[...]}`（服务端移入回收站，不直接物理删除）。
- 上传实测（2026-12-22，677 字节文本完整走通）：
  1. `POST /file/upload/pre` body `{file_name, size, pdir_fid, format_type, ccp_hash_update:true, l_created_at, l_updated_at(ms), dir_name:"", parallel_upload:false}` → `data:{finish, fid, task_id, upload_id, upload_url, obj_key, bucket, format_type, auth_info, callback:{callbackUrl, callbackBody}}`，`metadata.part_size`（实测 4194304）。
  2. `POST /file/update/hash` body `{md5, sha1, task_id}` → `data.finish`（true 即秒传，无需分片）。
  3. 每个分片：`POST /file/upload/auth` body `{auth_info, auth_meta, task_id}` → `data.auth_key`；`auth_meta` 为 OSS 签名串（PUT + mime + httpdate + `x-oss-date` + `x-oss-user-agent` + `/{bucket}/{obj_key}?partNumber=&uploadId=`）；`PUT https://{bucket}.{host}/{obj_key}?partNumber=&uploadId=`，带 `Authorization` / `Content-Type` / `x-oss-date` / `x-oss-user-agent`，响应头 `ETag`。
  4. 合并：`POST /file/upload/auth` 用 POST+XML+Content-MD5+`x-oss-callback` 的 auth_meta 取 auth_key，再 `POST https://{bucket}.{host}/{obj_key}?uploadId=` 发 `CompleteMultipartUpload` XML。
  5. `POST /file/upload/finish` body `{obj_key, task_id}`。
  - **关键坑**：`upload_url` 返回 `http://pds.quark.cn`（内网地址无法直连），真实上传域为 `https://{bucket}.pds.quark.cn/{obj_key}`（bucket 如 `ul-sz`）。
  - 实测结果：上传后目录可见、大小一致、下载回读 sha256 一致；重复上传同名文件会生成 `名称(1).txt`，不覆盖。
- 上述端点均为实测/第三方归纳，官方可能随时调整；所有请求/响应必须经 `quark-testkit` 假服务契约测试，真实接口变更时同步更新本文件。

## 8. 正式版交付记录（v1.0.0，2026-12-23）

- **UI/UX 完全重写**：旧版页面与 1,589 行 `styles.css` 全部删除，按 Windows 11 资源管理器范式重建为 `theme / ui / shell / features / lib` 分层；移除 Tailwind CSS；无头 Chrome + CDP 交互回归覆盖主页、目录树、文件视图、详情 / 预览窗格、标签页、六个功能页、主题切换。
- **v1.0.0 打磨**：
  - 删除 `lib/mock.ts` 及全部演示 / 浏览器预览分支；浏览器直接打开显示「请在桌面端运行」引导页；生产构建不含演示数据。
  - 新增命令 `refresh_account`、`download_dir`、`open_download_dir`、`open_in_system`；`app_info` 返回 `data_dir` 与「正式版」标识。
  - 传输完成 / 文件增删复制后自动刷新容量；设置页支持刷新账号、打开下载目录与数据目录。
  - 主题支持跟随系统（监听 `prefers-color-scheme`），设置页三档切换；标题栏保留深浅一键切换。
  - 传输页已完成下载支持「打开文件 / 在文件夹中显示」；命令栏「…」增加「打开下载目录」。
  - 版本号统一为 1.0.0（Cargo workspace / src-tauri / Tauri 配置 / 前端包）。
- **清理**：本地测试用 Cookie 文件与验证临时文件已删除；该账号上的测试目录 / 文件已全部删除并彻底清理（回收站原有条目未动）。
- **仍未校准**：`/share/*` 分享接口路径（社区归纳，未真账号二次验证）；隐私空间为本地独立密码 + 独立目录方案；三端 GitHub Actions 构建尚待远端首次运行。

## 9. v1.1.0 交付记录（2026-12-23）

- **协议层**：新增 `ProtocolError::Unauthorized` 与 `classify_api`，识别 HTTP 401 / code 31001 / "require login" 等登录态失效信号；UA 同步为 `Quark-Clouddrive-Lite/1.1`。
- **核心层**：`TransferEngine::enqueue_download` 接收可选 MD5/SHA1（存于 `tasks.extra`），下载完成后流式计算并比对，不一致则删除坏文件并返回 `CoreError::ChecksumMismatch`；单连接、并行下载与断点续传三条路径均已覆盖。
- **Tauri 命令层**：全局 `api_err` 识别 `AUTH_EXPIRED` 并 `emit("auth-expired")`；`auth_status` / `refresh_account` 成功后写回轮换 Cookie；下载相关命令透传校验值，隐私任务合并保留校验字段。
- **前端**：监听 `auth-expired` 弹出「登录已过期」对话框；三层设计令牌与对比度达标（正文/辅助文字 ≥ 4.5:1），字重仅 400/500，移除装饰性渐变；下载接口透传校验值。
- **验证**：`cargo test --workspace` 26 个通过（新增 `classifies_expired_session` 与 `download_checksum_verification`）；`src-tauri cargo check` 与 `npm run build` 通过。

### v1.1.0 发版范围调整（2026-12-23）
- 用户确认仅制作 Windows 版：`release.yml` 矩阵收缩为 `windows-latest`（NSIS + MSI + 绿色便携 zip + sha256），移除 macOS / Linux 构建任务与对应 Release 说明；`ci.yml` 仍保留 Linux 上跑 `cargo test` 作为质量门禁。

## 10. v1.1.2 交付记录（2026-12-23）

- **下载提速**：抓包对照官方客户端证实服务端对单连接限速约 0.5 MB/s、多连接线性叠加（3 连接 2.0 MB/s、8 连接 4.55 MB/s、16 连接 9.31 MB/s）。`DEFAULT_CONNECTIONS` 3→8、连接上限 8→16（`MAX_CONNECTIONS`），设置页范围 1–16；下载取链升级官方桌面客户端 UA（`QuarkPC/7.7.0.839 QuarkCloudDrivePC/7.7.0.839 quark-cloud-drive/2.5.40`）与公共参数（`sys/ve/uc_param_str/device_model/ch/bi/nt/nw/pf/la/where_entry`，body 含 `dns_sw/cn_sw/ab_tag`）。
- **便携版下载目录**：`is_stale_portable_download_dir` 判定旧便携 `.../data/downloads` 绝对路径并重置为空，默认跟随 `<exe>/data/downloads`（设置页留空即跟随，可手填自定义）。
- **存储与性能**：SQLite 增加 `PRAGMA synchronous=NORMAL`；单连接下载进度写库与进度事件按 512 KB / 250 ms 节流；并行段进度事件按 250 ms 节流，完成时强制落库最终进度。
- **分享接口校准**：`share_create` 增加 `support_error_code:["41060"]`、移除非官方 `expire_days`；`share_delete` 仅发 `share_ids`。
- **验证**：`cargo test --workspace` 28 通过、`src-tauri cargo check` 无警告、`npm run build` 通过；src-tauri 新增 `resets_only_stale_portable_download_dir` 测试。

## 11. v1.1.3 交付记录（2026-12-23）

- **并行下载断点续传**：`run_download_parallel` 改为固定分片（1/4/8 MiB，只依赖文件大小）+ worker 池领取分片；分片已落盘字节数写入 `<文件>.qdrpart.state`（`.tmp` 原子 rename），暂停/取消/失败保留 `.qdrpart` 与状态文件，恢复时只请求未完成区间并先对齐任务表/UI 进度；完成后 rename 目标并清理状态文件，校验失败同时清理。`run_download` 在存在合法断点时即使连接数为 1 也走续传路径，走单连接前清理残留并行临时文件。
- **右键菜单去重**：`FilesView.buildFileCtxItems` 对不可预览文件只保留一个「下载」（Enter 且与多选联动），可预览文件保留「预览」+「下载」，目录保留「打开」。
- **安装版默认下载目录**：`AppState.default_download_root` 启动时解析，安装版取 `app.path().download_dir()`（用户「下载」文件夹，失败回退数据目录 `downloads`），便携版保持 `<data>/downloads`；设置页占位文案与 README / USER_GUIDE / FAQ / SECURITY / DEVELOPMENT 同步。
- **顺带修正**：恢复 `package-lock.json` 中 `picocolors` 被先前 replace_all 误改的版本号（1.1.2 → 1.1.1，与 resolved 一致）。
- **验证**：`cargo test --workspace` 29 通过（e2e 新增 `parallel_download_pause_and_resume_keeps_progress`）、`src-tauri` 测试 2 通过（新增 `install_mode_defaults_to_user_downloads_and_portable_stays_local`）、`cargo check` 无警告、`npm run build` 通过。

## 12. v1.2.0 交付记录（2026-12-23）

- **后台运行与系统托盘**：`tauri` 启用 `tray-icon` / `image-png` 特性；`TrayIconBuilder`（id `main-tray`）左键单击显示/隐藏主窗口、双击显示并聚焦；右键菜单含显示主窗口 / 暂停全部传输 / 恢复全部传输 / 打开下载目录 / 设置 / 退出（暂停、恢复项按任务状态动态启用）；托盘 tooltip 由后台事件任务每秒刷新（传输中/排队数与上下行速度）。`WindowEvent::CloseRequested` 在 `close_to_tray`（默认开启）时 `prevent_close` 并隐藏窗口，否则放行；`tauri.conf.json` 主窗口 `visible:false`，由 setup 按启动参数决定显示或静默驻留。
- **单实例与窗口记忆**：`tauri-plugin-single-instance` 二次启动时唤起已有主窗口；保存 `window_state`（物理位置/大小/最大化）并节流写入，启动时按当前显示器范围修正（`clamp_window_bounds` 单测覆盖）。
- **开机启动 / 静默启动**：`tauri-plugin-autostart` 以 `--autostart` 参数注册；启动参数命中且 `silent_start` 开启时不显示窗口；静默启动下前端仍执行 `auth_status` → `recover_interrupted` 自动续传。
- **全局快捷键**：`tauri-plugin-global-shortcut` 注册「显示/隐藏主窗口」，默认 `Ctrl+Alt+Q`；Rust 侧 `normalize_hotkey` 校验并规范化（支持 Win 映射 Super、F1–F24 单键），注册失败回滚原热键并返回中文原因；设置项 `global_hotkey` 为空表示停用。
- **网络代理**：`quark-protocol` 新增 `proxy.rs`（`ProxyMode` System/Direct/Http/Socks5、`ProxySettings` 密码脱敏 Debug、`build_http_client`、`probe_proxy`）与 `update.rs`（GitHub latest release、版本比较）；reqwest 增加 `socks` 与 `system-proxy` 特性；`QuarkClient.http` 改为 `RwLock<reqwest::Client>` 并新增 `apply_proxy` 运行时重建；代理密码存钥匙串键 `proxy_password`，模式/主机/端口/用户名存 SQLite；`test_proxy_settings` 用候选配置探测 `pan.quark.cn`，`save_proxy_settings` 先重建客户端再持久化。
- **通知、进度与优雅退出**：完成/失败时（且窗口不可见或未聚焦）通过 `tauri-plugin-notification` 发通知；任务栏通过 `set_progress_bar` 显示总进度；`TransferEngine::pause_all_and_wait(3s)` 在 `ExitRequested` 与托盘退出时先暂停落盘再退出。
- **检查更新**：`check_update` 复用带代理的客户端请求 GitHub Releases API，返回当前/最新版本、是否有更新、链接与截断后的更新说明；前端在「关于」中展示并可调用系统浏览器打开发布页（`open_in_system` 支持 http(s) URL）。
- **设置界面**：新增「后台与系统」面板（开关即时生效、快捷键录制器 `HotkeyRecorder.tsx` 含录制/清除/冲突与未生效提示、代理模式分段控件与表单、测试/保存动作与行内状态）；前端 `backend.ts` 新增对应 IPC 与类型；App 监听 `navigate-settings` 事件打开设置页。
- **许可证**：`LICENSE` 替换为 GNU GPL v3 官方全文；Cargo workspace / src-tauri `license = "GPL-3.0-only"`、`package.json` `license`、README 徽章与文档同步。
- **Release 说明必写**：`release.yml` 在构建前从 README 抽取 `## v<版本> 更新` 段落并生成 `release_notes.md`（缺失或为空直接失败），构建上传后用 `gh release edit --notes-file` 覆盖 draft Release 说明。
- **验证**：`cargo test --workspace` 33 通过（protocol 13：新增代理校验/构建/脱敏与版本比较 4 项）、`src-tauri --lib` 4 通过、`cargo check` 无警告、`npm run build` 通过。
