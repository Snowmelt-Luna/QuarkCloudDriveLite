//! 夸克网盘 Lite（Quark-Clouddrive-Lite）桌面端 Rust 命令层。
//!
//! 这里只做 Tauri IPC 转发与状态管理：业务逻辑全部在 `quark-core` / `quark-protocol` / `quark-store`。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use futures_util::StreamExt;
use quark_core::{
    hash_file, is_safe_entry_name, plan_sync, sanitize_file_name, LocalEntry, RemoteEntry,
    SyncAction, TransferEngine, TransferEvent,
};
use quark_protocol::{
    ClientConfig, ListPage, ProxyMode, ProxyProbeResult, ProxySettings, QrPoll, QuarkClient,
    ReleaseInfo, ShareCreated,
};
use quark_store::{
    CredentialStore, ShareRecord, Store, SyncPair, TransferKind, TransferState, TransferTask,
    SESSION_COOKIE_KEY,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::broadcast;

/// 扫码登录二维码内容模板（夸克 App 扫码页）
/// 全局 AppHandle，用于命令层向前端推送会话失效事件。
static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

/// 统一错误映射：协议层识别到登录态失效时，推送 `auth-expired` 事件并给出明确提示。
fn api_err(err: impl std::fmt::Display) -> String {
    let msg = err.to_string();
    if msg.contains("AUTH_EXPIRED") {
        if let Some(app) = APP_HANDLE.get() {
            let _ = app.emit("auth-expired", ());
        }
        return "登录态已失效，请重新登录".to_string();
    }
    msg
}

/// 向任务附加隐私标记，同时保留下载校验所需的 md5/sha1 字段。
fn privacy_extra(extra: Option<&str>) -> String {
    let mut v: serde_json::Value = extra
        .and_then(|e| serde_json::from_str(e).ok())
        .unwrap_or_else(|| json!({}));
    if let Some(obj) = v.as_object_mut() {
        obj.insert("privacy".to_string(), json!(true));
    }
    v.to_string()
}

const QR_URL_TEMPLATE: &str = "https://su.quark.cn/4_eMHBJ?token={token}&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0";

#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
pub struct AccountSnapshot {
    pub nickname: String,
    pub uid: String,
    pub mobile: String,
    pub member_type: String,
    pub capacity: u64,
    pub used_capacity: u64,
}

/// 应用全局状态。
pub struct AppState {
    pub store: Arc<Store>,
    pub client: Arc<QuarkClient>,
    pub engine: Arc<TransferEngine>,
    pub credentials: CredentialStore,
    pub data_dir: PathBuf,
    /// 默认下载根目录（`download_dir` 设置为空时使用）：安装版为用户「下载」文件夹，便携版为 `<data>/downloads`
    pub default_download_root: PathBuf,
    /// 是否便携模式运行
    pub portable: bool,
    pub account: RwLock<Option<AccountSnapshot>>,
    /// 隐私空间是否已解锁（仅内存态；锁定即清除）
    pub privacy_unlocked: AtomicBool,
    /// 是否正在退出（优雅暂停中 / 已放行退出，避免关闭拦截与退出流程重入）
    pub quitting: AtomicBool,
    /// 托盘菜单的暂停 / 恢复全部项（随任务状态切换启用态）
    pub tray_items: StdMutex<Option<TrayMenuItems>>,
    /// 当前已注册的全局快捷键（`None` 表示未启用）
    pub hotkey_registered: StdMutex<Option<Shortcut>>,
    /// 最近一次有效的窗口位置与大小（物理像素）
    pub window_bounds: StdMutex<WindowBounds>,
    /// 上次写窗口状态的时间（用于节流）
    pub last_bounds_save: StdMutex<Option<Instant>>,
}

/// 托盘菜单动态启用项句柄。
pub struct TrayMenuItems {
    pub pause: MenuItem<tauri::Wry>,
    pub resume: MenuItem<tauri::Wry>,
}

// ---------- 后台运行与系统集成常量 ----------

const SETTING_CLOSE_TO_TRAY: &str = "close_to_tray";
const SETTING_AUTOSTART: &str = "autostart";
const SETTING_SILENT_START: &str = "silent_start";
const SETTING_NOTIFY_EVENTS: &str = "notify_task_events";
const SETTING_HOTKEY: &str = "global_hotkey";
const SETTING_PROXY_MODE: &str = "proxy_mode";
const SETTING_PROXY_HOST: &str = "proxy_host";
const SETTING_PROXY_PORT: &str = "proxy_port";
const SETTING_PROXY_USERNAME: &str = "proxy_username";
const SETTING_WINDOW_STATE: &str = "window_state";

const CRED_PROXY_PASSWORD: &str = "proxy_password";
const DEFAULT_HOTKEY: &str = "Ctrl+Alt+Q";
const AUTOSTART_ARG: &str = "--autostart";
const TRAY_ID: &str = "main-tray";

/// 窗口位置与大小（物理像素）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

impl Default for WindowBounds {
    fn default() -> Self {
        Self {
            x: 120,
            y: 80,
            width: 1360,
            height: 860,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct SystemSettingsDto {
    close_to_tray: bool,
    autostart: bool,
    silent_start: bool,
    notify_enabled: bool,
    hotkey: String,
    hotkey_active: bool,
    default_hotkey: String,
    portable: bool,
}

#[derive(Debug, Clone, Serialize)]
struct ProxySettingsDto {
    mode: ProxyMode,
    host: String,
    port: u16,
    username: String,
    has_password: bool,
}

/// 前端提交的代理设置（`password` 留空表示不修改已保存密码）。
#[derive(Debug, Clone, Deserialize)]
struct ProxySettingsInput {
    mode: ProxyMode,
    #[serde(default)]
    host: String,
    #[serde(default)]
    port: u16,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    clear_password: bool,
}

#[derive(Debug, Clone, Serialize)]
struct UpdateInfoDto {
    current: String,
    latest: String,
    has_update: bool,
    url: String,
    published_at: String,
    name: String,
    notes: String,
}

fn setting_bool(state: &AppState, key: &str, default: bool) -> bool {
    state
        .store
        .get_setting(key)
        .ok()
        .flatten()
        .map(|v| matches!(v.trim(), "1" | "true" | "TRUE" | "True" | "yes"))
        .unwrap_or(default)
}

fn set_bool_setting(state: &AppState, key: &str, value: bool) -> Result<(), String> {
    state
        .store
        .set_setting(key, if value { "1" } else { "0" })
        .map_err(|e| e.to_string())
}

fn proxy_mode_to_str(mode: ProxyMode) -> &'static str {
    match mode {
        ProxyMode::System => "system",
        ProxyMode::Direct => "direct",
        ProxyMode::Http => "http",
        ProxyMode::Socks5 => "socks5",
    }
}

fn proxy_mode_from_str(raw: &str) -> ProxyMode {
    match raw.trim().to_ascii_lowercase().as_str() {
        "direct" => ProxyMode::Direct,
        "http" => ProxyMode::Http,
        "socks5" => ProxyMode::Socks5,
        _ => ProxyMode::System,
    }
}

/// 从 SQLite 读取代理配置（密码由调用方从钥匙串取出传入）。
fn load_proxy_settings(store: &Store, password: String) -> ProxySettings {
    let mode = store
        .get_setting(SETTING_PROXY_MODE)
        .ok()
        .flatten()
        .map(|v| proxy_mode_from_str(&v))
        .unwrap_or_default();
    let host = store
        .get_setting(SETTING_PROXY_HOST)
        .ok()
        .flatten()
        .unwrap_or_default();
    let port = store
        .get_setting(SETTING_PROXY_PORT)
        .ok()
        .flatten()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .unwrap_or(0);
    let username = store
        .get_setting(SETTING_PROXY_USERNAME)
        .ok()
        .flatten()
        .unwrap_or_default();
    ProxySettings {
        mode,
        host,
        port,
        username,
        password,
    }
}

/// 将前端输入解析为完整代理配置：留空密码时沿用已保存密码（`use_saved_password`）。
fn resolve_proxy_input(
    state: &AppState,
    input: &ProxySettingsInput,
    use_saved_password: bool,
) -> ProxySettings {
    let saved = if use_saved_password {
        state
            .credentials
            .load(CRED_PROXY_PASSWORD)
            .ok()
            .flatten()
            .map(|(v, _)| v)
            .unwrap_or_default()
    } else {
        String::new()
    };
    let password = if input.clear_password {
        String::new()
    } else if input.password.is_empty() {
        saved
    } else {
        input.password.clone()
    };
    ProxySettings {
        mode: input.mode,
        host: input.host.trim().to_string(),
        port: input.port,
        username: input.username.trim().to_string(),
        password,
    }
}

// ---------- 全局快捷键 ----------

/// 解析快捷键字符串：把用户习惯的 `Win` / `Meta` 修饰键映射为插件接受的 `Super`。
fn parse_shortcut(raw: &str) -> Result<Shortcut, String> {
    let normalized: Vec<String> = raw
        .split('+')
        .map(|tok| {
            let t = tok.trim();
            if t.eq_ignore_ascii_case("win") || t.eq_ignore_ascii_case("meta") {
                "Super".to_string()
            } else {
                t.to_string()
            }
        })
        .collect();
    normalized
        .join("+")
        .parse()
        .map_err(|_| "不支持的快捷键组合，请使用 Ctrl / Alt / Shift / Win 搭配字母、数字或 F1–F12".to_string())
}

/// 解析并规范化全局快捷键，返回（规范字符串，Shortcut）。
/// 规则：至少一个修饰键（Ctrl / Alt / Shift / Win），或单独的 F1–F24。
fn normalize_hotkey(raw: &str) -> Result<(String, Shortcut), String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("快捷键不能为空".to_string());
    }
    let parsed: Shortcut = parse_shortcut(s)?;
    if parsed.mods.is_empty() && !is_function_key(parsed.key) {
        return Err("全局快捷键至少需要一个修饰键（Ctrl / Alt / Shift / Win）".to_string());
    }
    let mut parts: Vec<String> = Vec::new();
    if parsed.mods.contains(Modifiers::CONTROL) {
        parts.push("Ctrl".to_string());
    }
    if parsed.mods.contains(Modifiers::ALT) {
        parts.push("Alt".to_string());
    }
    if parsed.mods.contains(Modifiers::SHIFT) {
        parts.push("Shift".to_string());
    }
    if parsed.mods.contains(Modifiers::SUPER) {
        parts.push("Win".to_string());
    }
    parts.push(hotkey_key_label(parsed.key)?);
    let canonical = parts.join("+");
    let shortcut: Shortcut = parse_shortcut(&canonical)?;
    Ok((canonical, shortcut))
}

fn is_function_key(code: Code) -> bool {
    hotkey_key_label(code)
        .map(|label| label.starts_with('F') && label[1..].parse::<u8>().is_ok())
        .unwrap_or(false)
}

fn hotkey_key_label(code: Code) -> Result<String, String> {
    let dbg = format!("{code:?}");
    if let Some(rest) = dbg.strip_prefix("Key") {
        if rest.len() == 1 && rest.chars().next().unwrap().is_ascii_alphabetic() {
            return Ok(rest.to_string());
        }
    }
    if let Some(rest) = dbg.strip_prefix("Digit") {
        if rest.len() == 1 && rest.chars().next().unwrap().is_ascii_digit() {
            return Ok(rest.to_string());
        }
    }
    if let Some(rest) = dbg.strip_prefix('F') {
        if let Ok(n) = rest.parse::<u8>() {
            if (1..=24).contains(&n) && !rest.starts_with('0') {
                return Ok(format!("F{n}"));
            }
        }
    }
    match dbg.as_str() {
        "Space" => Ok("Space".to_string()),
        _ => Err("暂不支持该按键：请使用字母、数字、F1–F12 或空格".to_string()),
    }
}

fn apply_hotkey(app: &tauri::AppHandle, raw: &str) -> Result<String, String> {
    let (canonical, new_shortcut) = normalize_hotkey(raw)?;
    let state = app.state::<AppState>();
    let mut guard = state.hotkey_registered.lock().unwrap();
    if let Some(old) = guard.as_ref() {
        if *old == new_shortcut {
            return Ok(canonical);
        }
    }
    let old = guard.take();
    if let Some(o) = old {
        let _ = app.global_shortcut().unregister(o);
    }
    match app.global_shortcut().register(new_shortcut) {
        Ok(()) => {
            *guard = Some(new_shortcut);
            Ok(canonical)
        }
        Err(e) => {
            if let Some(o) = old {
                let _ = app.global_shortcut().register(o);
                *guard = Some(o);
            }
            Err(format!(
                "注册全局快捷键失败（可能已被系统或其他程序占用）：{e}"
            ))
        }
    }
}

fn unregister_hotkey(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let mut guard = state.hotkey_registered.lock().unwrap();
    if let Some(old) = guard.take() {
        let _ = app.global_shortcut().unregister(old);
    }
}

// ---------- 窗口显示 / 隐藏 / 退出 ----------

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn toggle_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        if visible {
            let _ = window.hide();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// 退出前优雅暂停全部任务并落盘进度，最多等待 3 秒，然后退出进程。
fn request_quit(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    save_window_bounds(app, true);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let engine = app.state::<AppState>().engine.clone();
        let _ = engine.pause_all_and_wait(Duration::from_secs(3)).await;
        app.exit(0);
    });
}

/// 将保存的窗口位置限制在当前可见显示器范围内；完全越界时移动到主显示器居中。
fn clamp_window_bounds(
    bounds: WindowBounds,
    monitors: &[(i32, i32, u32, u32)],
) -> Option<WindowBounds> {
    if monitors.is_empty() || bounds.width < 400 || bounds.height < 300 {
        return None;
    }
    const MIN_VISIBLE_X: i64 = 120;
    const MIN_VISIBLE_Y: i64 = 40;
    let visible = monitors.iter().any(|(mx, my, mw, mh)| {
        let left = *mx as i64;
        let top = *my as i64;
        let right = left + *mw as i64;
        let bottom = top + *mh as i64;
        let x = bounds.x as i64;
        let y = bounds.y as i64;
        let w = bounds.width as i64;
        let h = bounds.height as i64;
        x + w > left + MIN_VISIBLE_X
            && x < right - MIN_VISIBLE_X
            && y + h > top + MIN_VISIBLE_Y
            && y < bottom - MIN_VISIBLE_Y
    });
    if visible {
        return Some(bounds);
    }
    let (mx, my, mw, mh) = monitors[0];
    let width = bounds.width.min(mw);
    let height = bounds.height.min(mh);
    Some(WindowBounds {
        x: mx + ((mw as i32 - width as i32) / 2).max(0),
        y: my + ((mh as i32 - height as i32) / 2).max(0),
        width,
        height,
        maximized: bounds.maximized,
    })
}

/// 保存主窗口位置与大小到 SQLite；`force=false` 时节流为最多每 2 秒写一次。
fn save_window_bounds(app: &tauri::AppHandle, force: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if !force {
        let mut last = state.last_bounds_save.lock().unwrap();
        if let Some(t) = *last {
            if t.elapsed() < Duration::from_secs(2) {
                return;
            }
        }
        *last = Some(Instant::now());
    }
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut bounds = *state.window_bounds.lock().unwrap();
    bounds.maximized = maximized;
    if !maximized {
        if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
            if size.width >= 400 && size.height >= 300 {
                bounds.x = pos.x;
                bounds.y = pos.y;
                bounds.width = size.width;
                bounds.height = size.height;
            }
        }
    }
    *state.window_bounds.lock().unwrap() = bounds;
    if let Ok(json) = serde_json::to_string(&bounds) {
        let _ = state.store.set_setting(SETTING_WINDOW_STATE, &json);
    }
}

fn fmt_rate(bytes_per_sec: u64) -> String {
    if bytes_per_sec >= 1024 * 1024 {
        format!("{:.1} MB/s", bytes_per_sec as f64 / 1_048_576.0)
    } else {
        format!("{:.0} KB/s", bytes_per_sec as f64 / 1024.0)
    }
}

fn normalize_cookie(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
        .collect();
    let s = cleaned.trim();
    let s = s
        .strip_prefix("Cookie:")
        .or_else(|| s.strip_prefix("cookie:"))
        .unwrap_or(s);
    s.trim().trim_matches('"').to_string()
}

async fn fetch_account_snapshot(client: &QuarkClient) -> Result<AccountSnapshot, String> {
    let member = client.member().await.map_err(api_err)?;
    let account = client.account_info().await.unwrap_or_default();
    Ok(AccountSnapshot {
        nickname: if account.nickname.is_empty() {
            "夸克用户".to_string()
        } else {
            account.nickname
        },
        uid: account.uid,
        mobile: account.mobile,
        member_type: member.member_type,
        capacity: member.capacity,
        used_capacity: member.used_capacity,
    })
}

const DB_FILE_NAME: &str = "quark-clouddrive-lite.db";
/// 旧版本使用的数据库文件名（按新到旧）：v1.1.0 及更早品牌。
const LEGACY_DB_FILE_NAMES: &[&str] = &["quark-cloud-drive-lite.db", "quarkdiskrs.db"];
/// 旧版本使用的应用数据目录名（按新到旧）。
const LEGACY_APP_DIRS: &[&str] = &["cn.quarkclouddrive.lite", "cn.quarkdiskrs.desktop"];

/// 解析应用数据目录：
/// - 便携模式：exe 同目录存在 `portable.flag` 且目录可写 → `<exe 目录>/data`
/// - 默认：系统应用数据目录（Windows 为 %APPDATA%/<identifier>）
fn resolve_data_dir(app: &tauri::AppHandle) -> (PathBuf, bool) {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable.flag").exists() {
                let data = dir.join("data");
                if std::fs::create_dir_all(&data).is_ok() {
                    return (data, true);
                }
            }
        }
    }
    (
        app.path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("Quark-Clouddrive-Lite")),
        false,
    )
}

/// 从旧品牌/旧版本迁移数据库与凭据降级文件：
/// 1. 便携模式：同目录旧库文件 → 新库文件；
/// 2. 安装模式：`%APPDATA%/cn.quarkclouddrive.lite` 或 `cn.quarkdiskrs.desktop` → 新标识符目录。
fn migrate_legacy_data(app: &tauri::AppHandle, data_dir: &Path) {
    let new_db = data_dir.join(DB_FILE_NAME);
    if new_db.exists() {
        return;
    }
    let copy_from = |old_dir: &Path| -> bool {
        let old_db = LEGACY_DB_FILE_NAMES
            .iter()
            .map(|name| old_dir.join(name))
            .find(|path| path.exists());
        let Some(old_db) = old_db else {
            return false;
        };
        if std::fs::create_dir_all(data_dir).is_err() {
            return false;
        }
        if std::fs::copy(&old_db, &new_db).is_err() {
            return false;
        }
        let old_cred = old_dir.join("credentials.json");
        let new_cred = data_dir.join("credentials.json");
        if old_cred.exists() && !new_cred.exists() {
            let _ = std::fs::copy(&old_cred, &new_cred);
        }
        true
    };
    if copy_from(data_dir) {
        return;
    }
    if let Ok(new_dir) = app.path().app_data_dir() {
        if let Some(parent) = new_dir.parent() {
            for old_name in LEGACY_APP_DIRS {
                let old_dir = parent.join(old_name);
                if old_dir != data_dir && copy_from(&old_dir) {
                    eprintln!("已从旧品牌数据目录迁移到 {}", data_dir.display());
                    break;
                }
            }
        }
    }
}

/// 判断 `download_dir` 是否为旧便携版本的默认路径（`<旧目录>/data/downloads`），
/// 且不在当前 data 目录下：命中时应重置为空，让下载目录跟随当前程序目录。
fn is_stale_portable_download_dir(path: &Path, current_data_dir: &Path) -> bool {
    if path.as_os_str().is_empty() || path.starts_with(current_data_dir) {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let Some(parent) = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
    else {
        return false;
    };
    name.eq_ignore_ascii_case("downloads") && parent.eq_ignore_ascii_case("data")
}

/// 计算默认下载根目录（`download_dir` 设置为空时使用）：
/// - 便携模式：`<data 目录>/downloads`，随程序目录整体拷贝；
/// - 安装模式：系统用户的「下载」文件夹（Windows 为 `%USERPROFILE%\Downloads`，跟随系统重定向），
///   解析失败时回退到数据目录下的 downloads。
fn resolve_download_root(
    portable: bool,
    data_dir: &Path,
    user_download_dir: Option<PathBuf>,
) -> PathBuf {
    if portable {
        return data_dir.join("downloads");
    }
    user_download_dir
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| data_dir.join("downloads"))
}

fn default_download_dir(state: &AppState) -> PathBuf {
    if let Ok(Some(v)) = state.store.get_setting("download_dir") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    state.default_download_root.clone()
}

// ---------- 基础信息 ----------

#[tauri::command]
fn app_info(state: State<'_, AppState>) -> serde_json::Value {
    json!({
        "name": "夸克网盘 Lite",
        "english_name": "Quark-Clouddrive-Lite",
        "version": env!("CARGO_PKG_VERSION"),
        "stage": "正式版",
        "data_dir": state.data_dir.to_string_lossy(),
        "portable": std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("portable.flag").exists()))
            .unwrap_or(false)
    })
}

// ---------- 认证 ----------

#[tauri::command]
async fn auth_status(state: State<'_, AppState>) -> Result<Option<AccountSnapshot>, String> {
    let stored = state
        .credentials
        .load(SESSION_COOKIE_KEY)
        .map_err(api_err)?;
    let Some((cookie, _backend)) = stored else {
        return Ok(None);
    };
    if !cookie.contains("__pus=") {
        return Ok(None);
    }
    state.client.set_cookie_raw(&cookie);
    match fetch_account_snapshot(&state.client).await {
        Ok(snap) => {
            // 轮换后的 __puus 写回凭据，避免重启后会话链断裂
            let fresh = state.client.cookie_string();
            if !fresh.is_empty() && fresh != cookie {
                let _ = state.credentials.save(SESSION_COOKIE_KEY, &fresh);
            }
            *state.account.write().unwrap() = Some(snap.clone());
            let engine = state.engine.clone();
            tauri::async_runtime::spawn(async move {
                let _ = engine.recover_interrupted().await;
            });
            Ok(Some(snap))
        }
        Err(_) => {
            // 会话失效：不删除存量凭据，但当前视为未登录
            state.client.set_cookie_raw("");
            *state.account.write().unwrap() = None;
            Ok(None)
        }
    }
}

#[tauri::command]
async fn login_with_cookie(
    state: State<'_, AppState>,
    cookie: String,
) -> Result<AccountSnapshot, String> {
    let normalized = normalize_cookie(&cookie);
    if normalized.is_empty() {
        return Err("Cookie 不能为空".to_string());
    }
    if !normalized.contains("__pus=") {
        return Err(
            "Cookie 缺少 __pus 字段：请从 drive-pc.quark.cn 的 sort 请求中复制完整 Cookie".to_string(),
        );
    }
    state.client.set_cookie_raw(&normalized);
    match fetch_account_snapshot(&state.client).await {
        Ok(snap) => {
            let stored = state.client.cookie_string();
            if let Err(e) = state.credentials.save(SESSION_COOKIE_KEY, &stored) {
                state.client.set_cookie_raw("");
                return Err(format!("写入系统钥匙串失败：{e}"));
            }
            *state.account.write().unwrap() = Some(snap.clone());
            let engine = state.engine.clone();
            tauri::async_runtime::spawn(async move {
                let _ = engine.recover_interrupted().await;
            });
            Ok(snap)
        }
        Err(e) => {
            state.client.set_cookie_raw("");
            Err(format!("Cookie 校验失败：{e}"))
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct QrStart {
    token: String,
    url: String,
}

#[tauri::command]
async fn qr_login_start(_state: State<'_, AppState>) -> Result<QrStart, String> {
    let tmp = QuarkClient::from_cookie(None).map_err(api_err)?;
    let token = tmp.qr_token().await.map_err(api_err)?;
    let url = QR_URL_TEMPLATE.replace("{token}", &token);
    Ok(QrStart { token, url })
}

#[derive(Debug, Clone, Serialize)]
struct QrPollDto {
    status: String,
    ticket: Option<String>,
}

#[tauri::command]
async fn qr_login_poll(state: State<'_, AppState>, token: String) -> Result<QrPollDto, String> {
    match state.client.qr_poll(&token).await.map_err(api_err)? {
        QrPoll::Waiting => Ok(QrPollDto {
            status: "waiting".into(),
            ticket: None,
        }),
        QrPoll::Expired => Ok(QrPollDto {
            status: "expired".into(),
            ticket: None,
        }),
        QrPoll::Cancelled => Ok(QrPollDto {
            status: "cancelled".into(),
            ticket: None,
        }),
        QrPoll::Confirmed { service_ticket } => Ok(QrPollDto {
            status: "confirmed".into(),
            ticket: Some(service_ticket),
        }),
    }
}

#[tauri::command]
async fn qr_login_exchange(
    state: State<'_, AppState>,
    ticket: String,
) -> Result<AccountSnapshot, String> {
    // 使用干净的 Cookie Jar 交换票据，避免混入旧会话
    state.client.set_cookie_raw("");
    state
        .client
        .exchange_ticket(&ticket)
        .await
        .map_err(|e| format!("票据换 Cookie 失败：{e}"))?;
    let snap = fetch_account_snapshot(&state.client).await?;
    let stored = state.client.cookie_string();
    state
        .credentials
        .save(SESSION_COOKIE_KEY, &stored)
        .map_err(|e| format!("写入系统钥匙串失败：{e}"))?;
    *state.account.write().unwrap() = Some(snap.clone());
    let engine = state.engine.clone();
    tauri::async_runtime::spawn(async move {
        let _ = engine.recover_interrupted().await;
    });
    Ok(snap)
}

/// 重新拉取账号信息（会员状态与容量），供传输完成、删除或手动刷新后更新界面容量显示。
#[tauri::command]
async fn refresh_account(state: State<'_, AppState>) -> Result<AccountSnapshot, String> {
    if state.client.cookie_string().is_empty() {
        return Err("尚未登录".to_string());
    }
    let snap = fetch_account_snapshot(&state.client).await?;
    let fresh = state.client.cookie_string();
    if !fresh.is_empty() {
        if let Ok(Some((old, _))) = state.credentials.load(SESSION_COOKIE_KEY) {
            if fresh != old {
                let _ = state.credentials.save(SESSION_COOKIE_KEY, &fresh);
            }
        }
    }
    *state.account.write().unwrap() = Some(snap.clone());
    Ok(snap)
}

#[tauri::command]
fn logout(state: State<'_, AppState>) -> Result<(), String> {
    state
        .credentials
        .delete(SESSION_COOKIE_KEY)
        .map_err(api_err)?;
    state.client.set_cookie_raw("");
    *state.account.write().unwrap() = None;
    Ok(())
}

// ---------- 本地文件与系统集成 ----------

/// 解析后的默认下载目录（设置项 `download_dir` 为空时：安装版为用户「下载」文件夹，便携版为 `<data>/downloads`）。
#[tauri::command]
fn download_dir(state: State<'_, AppState>) -> String {
    default_download_dir(&state).to_string_lossy().to_string()
}

/// 创建（若不存在）并在系统文件管理器中打开下载目录。
#[tauri::command]
fn open_download_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = default_download_dir(&state);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建下载目录失败：{e}"))?;
    spawn_opener(&dir, false)?;
    Ok(dir.to_string_lossy().to_string())
}

/// 用系统默认程序打开本地文件或目录；`reveal = true` 时在文件管理器中定位该路径。
#[tauri::command]
fn open_in_system(path: String, reveal: Option<bool>) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径为空".to_string());
    }
    // 允许直接打开 http(s) 链接（例如「检查更新」打开发布页）
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return spawn_opener(Path::new(trimmed), false);
    }
    let p = PathBuf::from(trimmed);
    if !p.exists() {
        return Err(format!("路径不存在（文件可能已被移动或删除）：{}", p.display()));
    }
    spawn_opener(&p, reveal.unwrap_or(false))
}

/// 跨平台调用系统默认程序打开路径；`reveal` 时尽量在文件管理器中选中该文件。
fn spawn_opener(path: &Path, reveal: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = if reveal && path.is_file() {
            let mut c = std::process::Command::new("explorer");
            c.arg(format!("/select,{}", path.display()));
            c
        } else if reveal || path.is_dir() {
            let mut c = std::process::Command::new("explorer");
            c.arg(if reveal {
                path.parent().unwrap_or(path)
            } else {
                path
            });
            c
        } else {
            let mut c = std::process::Command::new("cmd");
            c.args(["/C", "start", ""]).arg(path);
            c
        };
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("调用系统打开失败：{e}"))
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if reveal {
            cmd.arg("-R").arg(path);
        } else {
            cmd.arg(path);
        }
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("调用系统打开失败：{e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = if reveal && path.is_file() {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("调用系统打开失败：{e}"))
    }
}

// ---------- 文件（M2） ----------

#[tauri::command]
async fn list_files(
    state: State<'_, AppState>,
    fid: String,
    page: Option<u32>,
    size: Option<u32>,
) -> Result<ListPage, String> {
    state
        .client
        .list_dir(&fid, page.unwrap_or(1), size.unwrap_or(100))
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn create_folder(
    state: State<'_, AppState>,
    parent_fid: String,
    name: String,
) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("目录名不能为空".to_string());
    }
    state
        .client
        .create_folder(&parent_fid, name.trim())
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn rename_file(state: State<'_, AppState>, fid: String, name: String) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("名称不能为空".to_string());
    }
    state
        .client
        .rename(&fid, name.trim())
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn delete_files(state: State<'_, AppState>, fids: Vec<String>) -> Result<(), String> {
    if fids.is_empty() {
        return Ok(());
    }
    state
        .client
        .delete(&fids)
        .await
        .map(|_| ())
        .map_err(api_err)
}

/// 全盘搜索：跨目录按关键词检索文件与文件夹。
#[tauri::command]
async fn search_files(
    state: State<'_, AppState>,
    q: String,
    page: Option<u32>,
    size: Option<u32>,
) -> Result<ListPage, String> {
    let keyword = q.trim();
    if keyword.is_empty() {
        return Ok(ListPage::default());
    }
    state
        .client
        .search_files(keyword, page.unwrap_or(1), size.unwrap_or(50))
        .await
        .map_err(api_err)
}

/// 移动文件/文件夹到目标目录。
#[tauri::command]
async fn move_files(
    state: State<'_, AppState>,
    fids: Vec<String>,
    to_fid: String,
) -> Result<(), String> {
    if fids.is_empty() {
        return Ok(());
    }
    if fids.iter().any(|f| f == &to_fid) {
        return Err("不能把文件夹移动到自身".to_string());
    }
    state
        .client
        .move_files(&fids, &to_fid)
        .await
        .map(|_| ())
        .map_err(api_err)
}

/// 复制文件/文件夹到目标目录。
#[tauri::command]
async fn copy_files(
    state: State<'_, AppState>,
    fids: Vec<String>,
    to_fid: String,
) -> Result<(), String> {
    if fids.is_empty() {
        return Ok(());
    }
    state
        .client
        .copy_files(&fids, &to_fid)
        .await
        .map(|_| ())
        .map_err(api_err)
}

// ---------- 回收站 ----------

#[tauri::command]
async fn list_recycle(
    state: State<'_, AppState>,
    page: Option<u32>,
    size: Option<u32>,
) -> Result<ListPage, String> {
    state
        .client
        .list_recycle(page.unwrap_or(1), size.unwrap_or(100))
        .await
        .map_err(api_err)
}

/// 从回收站恢复条目（按 record_id）。
#[tauri::command]
async fn restore_recycle(
    state: State<'_, AppState>,
    record_ids: Vec<String>,
) -> Result<(), String> {
    if record_ids.is_empty() {
        return Ok(());
    }
    state
        .client
        .recycle_restore(&record_ids)
        .await
        .map_err(api_err)
}

/// 从回收站彻底删除条目（不可恢复）。
#[tauri::command]
async fn delete_recycle(
    state: State<'_, AppState>,
    record_ids: Vec<String>,
) -> Result<(), String> {
    if record_ids.is_empty() {
        return Ok(());
    }
    state
        .client
        .recycle_remove(&record_ids)
        .await
        .map_err(api_err)
}

/// 清空回收站：分页取全部 record_id 后分批彻底删除，返回删除数量。
#[tauri::command]
async fn empty_recycle(state: State<'_, AppState>) -> Result<usize, String> {
    let mut all: Vec<String> = Vec::new();
    for _ in 0..50 {
        let page = state
            .client
            .list_recycle(1, 100)
            .await
            .map_err(api_err)?;
        let ids: Vec<String> = page
            .items
            .into_iter()
            .filter_map(|it| it.record_id)
            .filter(|id| !all.contains(id))
            .collect();
        if ids.is_empty() {
            break;
        }
        all.extend(ids);
        if page.total <= 100 {
            break;
        }
    }
    if all.is_empty() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for chunk in all.chunks(100) {
        state
            .client
            .recycle_remove(chunk)
            .await
            .map_err(api_err)?;
        removed += chunk.len();
    }
    Ok(removed)
}

// ---------- 传输（M3） ----------

#[tauri::command]
async fn enqueue_download(
    state: State<'_, AppState>,
    fid: String,
    file_name: String,
    size: u64,
    parent_fid: String,
    md5: Option<String>,
    sha1: Option<String>,
) -> Result<TransferTask, String> {
    let dest_dir = default_download_dir(&state);
    state
        .engine
        .enqueue_download(
            &fid,
            &file_name,
            size,
            &parent_fid,
            &dest_dir,
            md5.as_deref(),
            sha1.as_deref(),
        )
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn enqueue_upload(
    state: State<'_, AppState>,
    path: String,
    parent_fid: String,
) -> Result<TransferTask, String> {
    let src = Path::new(&path);
    state
        .engine
        .enqueue_upload(src, &parent_fid, None)
        .await
        .map_err(api_err)
}

/// 在远端目录下查找同名子目录，不存在则创建（用于文件夹上传）。
async fn ensure_remote_child_folder(
    client: &QuarkClient,
    parent_fid: &str,
    name: &str,
) -> Result<String, String> {
    for page in 1..=10u32 {
        let lp = client
            .list_dir(parent_fid, page, 100)
            .await
            .map_err(api_err)?;
        if let Some(it) = lp
            .items
            .iter()
            .find(|i| i.dir && i.file_name.eq_ignore_ascii_case(name))
        {
            return Ok(it.fid.clone());
        }
        if lp.items.len() < 100 || (page as u64) * 100 >= lp.total {
            break;
        }
    }
    client
        .create_folder(parent_fid, name)
        .await
        .map_err(api_err)
}

/// 递归上传一个本地文件或目录：目录会先在远端建同名文件夹，再逐层上传其中文件。
/// 返回入队的文件任务数。
async fn upload_local_path(
    state: &AppState,
    path: &Path,
    parent_fid: &str,
) -> Result<usize, String> {
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|e| format!("无法读取本地路径 {}：{e}", path.display()))?;
    if meta.is_file() {
        state
            .engine
            .enqueue_upload(path, parent_fid, None)
            .await
            .map_err(api_err)?;
        return Ok(1);
    }
    if !meta.is_dir() {
        return Err(format!("不支持的本地路径类型：{}", path.display()));
    }
    let dir_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "新建文件夹".to_string());
    let root_fid = ensure_remote_child_folder(&state.client, parent_fid, &dir_name).await?;

    let mut count = 0usize;
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(path.to_path_buf(), root_fid, 0)];
    while let Some((dir, remote_fid, depth)) = stack.pop() {
        if depth > 16 {
            continue;
        }
        let mut rd = tokio::fs::read_dir(&dir)
            .await
            .map_err(|e| format!("读取目录失败 {}：{e}", dir.display()))?;
        while let Some(entry) = rd.next_entry().await.map_err(api_err)? {
            let Ok(ft) = entry.file_type().await else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name == ".DS_Store" || name == "Thumbs.db" || name.ends_with(".qdrpart") {
                continue;
            }
            if ft.is_dir() {
                let child_fid = ensure_remote_child_folder(&state.client, &remote_fid, &name).await?;
                stack.push((p, child_fid, depth + 1));
            } else if ft.is_file() {
                state
                    .engine
                    .enqueue_upload(&p, &remote_fid, None)
                    .await
                    .map_err(|e| format!("入队 {name} 失败：{e}"))?;
                count += 1;
            }
        }
    }
    Ok(count)
}

/// 上传本地路径列表（文件或文件夹均可，供按钮选择与拖拽上传复用）。
#[tauri::command]
async fn enqueue_upload_paths(
    state: State<'_, AppState>,
    paths: Vec<String>,
    parent_fid: String,
) -> Result<usize, String> {
    let mut total = 0usize;
    let mut errors: Vec<String> = Vec::new();
    for p in &paths {
        match upload_local_path(&state, Path::new(p), &parent_fid).await {
            Ok(n) => total += n,
            Err(e) => errors.push(format!("{p}：{e}")),
        }
    }
    if total == 0 && !errors.is_empty() {
        return Err(errors.join("；"));
    }
    Ok(total)
}

/// 上传一个本地文件夹（保持目录结构）。
#[tauri::command]
async fn enqueue_upload_folder(
    state: State<'_, AppState>,
    path: String,
    parent_fid: String,
) -> Result<usize, String> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err(format!("不是有效的文件夹：{path}"));
    }
    upload_local_path(&state, &p, &parent_fid).await
}

/// 递归下载远端文件夹：遍历目录树，把其中所有文件按原目录结构入队下载。
/// 返回入队的文件任务数。
#[tauri::command]
async fn enqueue_download_folder(
    state: State<'_, AppState>,
    fid: String,
    folder_name: String,
    parent_fid: String,
) -> Result<usize, String> {
    let base_dir = default_download_dir(&state).join(sanitize_file_name(&folder_name));
    let mut count = 0usize;
    let mut stack: Vec<(String, PathBuf, usize)> = vec![(fid, base_dir, 0)];
    while let Some((dir_fid, dest, depth)) = stack.pop() {
        if depth > 16 {
            continue;
        }
        let mut page = 1u32;
        loop {
            let lp = state
                .client
                .list_dir(&dir_fid, page, 100)
                .await
                .map_err(api_err)?;
            let len = lp.items.len();
            for it in &lp.items {
                let safe = sanitize_file_name(&it.file_name);
                if it.dir {
                    stack.push((it.fid.clone(), dest.join(safe), depth + 1));
                } else {
                    state
                        .engine
                        .enqueue_download(&it.fid, &safe, it.size, &dir_fid, &dest, it.md5.as_deref(), it.sha1.as_deref())
                        .await
                        .map_err(|e| format!("入队 {} 失败：{e}", it.file_name))?;
                    count += 1;
                }
            }
            if len < 100 || (page as u64) * 100 >= lp.total {
                break;
            }
            page += 1;
            if page > 50 {
                break;
            }
        }
    }
    let _ = parent_fid;
    Ok(count)
}

#[tauri::command]
fn list_tasks(state: State<'_, AppState>) -> Result<Vec<TransferTask>, String> {
    state.store.list_tasks().map_err(api_err)
}

#[tauri::command]
async fn pause_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state
        .engine
        .pause_task(&task_id)
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn resume_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state
        .engine
        .resume_task(&task_id)
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn cancel_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state
        .engine
        .cancel_task(&task_id)
        .await
        .map_err(api_err)
}

#[tauri::command]
fn delete_task(state: State<'_, AppState>, task_id: String) -> Result<bool, String> {
    state.store.delete_task(&task_id).map_err(api_err)
}

#[tauri::command]
fn clear_finished_tasks(state: State<'_, AppState>) -> Result<usize, String> {
    let tasks = state.store.list_tasks().map_err(api_err)?;
    let mut removed = 0usize;
    for task in tasks {
        if matches!(task.state, TransferState::Done | TransferState::Cancelled) {
            if state.store.delete_task(&task.id).map_err(api_err)? {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

/// 暂停所有正在运行 / 排队中的任务。
#[tauri::command]
async fn pause_all_tasks(state: State<'_, AppState>) -> Result<usize, String> {
    state.engine.pause_all().await.map_err(api_err)
}

/// 恢复所有暂停 / 失败 / 取消的任务（按并发上限排队执行）。
#[tauri::command]
async fn resume_all_tasks(state: State<'_, AppState>) -> Result<usize, String> {
    state.engine.resume_all().await.map_err(api_err)
}

/// 重试所有失败任务（不影响手动暂停的任务）。
#[tauri::command]
async fn retry_failed_tasks(state: State<'_, AppState>) -> Result<usize, String> {
    let failed = state
        .store
        .tasks_in_states(&[TransferState::Failed])
        .map_err(api_err)?;
    let mut n = 0usize;
    for task in failed {
        if state.engine.resume_task(&task.id).await.is_ok() {
            n += 1;
        }
    }
    Ok(n)
}

#[tauri::command]
fn list_sync_pairs(state: State<'_, AppState>) -> Result<Vec<SyncPair>, String> {
    state.store.list_sync_pairs().map_err(api_err)
}

#[tauri::command]
fn get_setting(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.store.get_setting(&key).map_err(api_err)
}

#[tauri::command]
fn set_setting(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    state
        .store
        .set_setting(&key, &value)
        .map_err(api_err)
}

// ---------- 在线预览（M5） ----------

const PREVIEW_MAX_BYTES: u64 = 12 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
struct PreviewBlob {
    base64: String,
    mime: String,
    size: u64,
    truncated: bool,
}

fn guess_mime(file_name: &str) -> String {
    let ext = file_name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "xml" | "yaml" | "yml" | "toml" | "rs" | "ts" | "tsx" | "js" | "css" | "py" => "text/plain",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// 读取远端文件内容（最多 `max_bytes`）并以 base64 返回，供前端做图片/音视频/PDF/文本预览。
#[tauri::command]
async fn preview_blob(
    state: State<'_, AppState>,
    fid: String,
    max_bytes: Option<u64>,
) -> Result<PreviewBlob, String> {
    let limit = max_bytes.unwrap_or(PREVIEW_MAX_BYTES).min(PREVIEW_MAX_BYTES);
    let entry = state
        .client
        .download_info(&fid)
        .await
        .map_err(api_err)?;
    let total_size = entry.size;
    let mime = guess_mime(&entry.file_name);
    let resp = state
        .client
        .fetch_download(&entry, None)
        .await
        .map_err(api_err)?;
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取预览数据失败：{e}"))?;
        if buf.len() as u64 + chunk.len() as u64 > limit {
            let remain = (limit as usize).saturating_sub(buf.len());
            buf.extend_from_slice(&chunk[..remain.min(chunk.len())]);
            truncated = true;
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(PreviewBlob {
        base64: base64::engine::general_purpose::STANDARD.encode(&buf),
        mime,
        size: total_size,
        truncated,
    })
}

// ---------- 传输引擎参数（并发连接数 / 全局限速） ----------

#[derive(Debug, Clone, Serialize)]
struct EngineSettingsDto {
    connections: u32,
    rate_limit_kbps: u64,
    max_tasks: u32,
}

#[tauri::command]
fn get_engine_settings(state: State<'_, AppState>) -> EngineSettingsDto {
    let s = state.engine.settings();
    EngineSettingsDto {
        connections: s.connections,
        rate_limit_kbps: s.rate_limit_bps / 1024,
        max_tasks: s.max_tasks,
    }
}

#[tauri::command]
async fn set_engine_settings(
    state: State<'_, AppState>,
    connections: u32,
    rate_limit_kbps: u64,
    max_tasks: Option<u32>,
) -> Result<(), String> {
    state.engine.set_download_connections(connections);
    state.engine.set_rate_limit_bps(rate_limit_kbps.saturating_mul(1024));
    if let Some(m) = max_tasks {
        state.engine.set_max_tasks(m);
        let _ = state.store.set_setting("max_tasks", &m.to_string());
    }
    let _ = state
        .store
        .set_setting("download_connections", &connections.to_string());
    let _ = state
        .store
        .set_setting("rate_limit_kbps", &rate_limit_kbps.to_string());
    // 调大并发后立刻拉起排队任务
    state.engine.schedule().await;
    Ok(())
}

// ---------- 同步（M5） ----------

#[derive(Debug, Clone, Default, Serialize)]
struct SyncReport {
    uploaded: usize,
    downloaded: usize,
    conflicts: usize,
    skipped: usize,
    errors: Vec<String>,
}

fn unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 把网盘路径（如 `/工作资料/文档`）解析为 fid；不存在的目录逐级创建。
async fn resolve_remote_dir(client: &QuarkClient, path: &str) -> Result<String, String> {
    let mut fid = "0".to_string();
    for seg in path.split('/').map(str::trim).filter(|s| !s.is_empty()) {
        let mut found: Option<String> = None;
        for page in 1..=10u32 {
            let lp = client
                .list_dir(&fid, page, 100)
                .await
                .map_err(api_err)?;
            if let Some(it) = lp
                .items
                .iter()
                .find(|i| i.dir && i.file_name.eq_ignore_ascii_case(seg))
            {
                found = Some(it.fid.clone());
                break;
            }
            if (page as u64) * 100 >= lp.total {
                break;
            }
        }
        fid = match found {
            Some(f) => f,
            None => client
                .create_folder(&fid, seg)
                .await
                .map_err(api_err)?,
        };
    }
    Ok(fid)
}

async fn wait_task_terminal(store: &Store, id: &str, timeout_secs: u64) -> TransferState {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(timeout_secs);
    loop {
        if let Ok(Some(t)) = store.get_task(id) {
            if t.state.is_terminal() {
                return t.state;
            }
        }
        if std::time::Instant::now() >= deadline {
            return TransferState::Failed;
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}

async fn run_sync_pair(
    store: &Arc<Store>,
    client: &Arc<QuarkClient>,
    engine: &Arc<TransferEngine>,
    pair: &SyncPair,
) -> Result<SyncReport, String> {
    let local_dir = PathBuf::from(&pair.local_dir);
    if !local_dir.is_dir() {
        return Err(format!("本地目录不存在：{}", pair.local_dir));
    }
    let mut report = SyncReport::default();

    // 1. 本地快照（仅当前目录一层）
    let mut local_map = std::collections::BTreeMap::new();
    let rd = std::fs::read_dir(&local_dir).map_err(api_err)?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_safe_entry_name(&name) || name.ends_with(".qdrpart") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let md5 = if meta.is_dir() {
            None
        } else {
            hash_file(&entry.path()).ok().map(|d| d.md5)
        };
        local_map.insert(
            name.clone(),
            LocalEntry {
                name,
                is_dir: meta.is_dir(),
                size: meta.len(),
                modified_ms,
                md5,
            },
        );
    }

    // 2. 远端快照（分页拉全）
    let mut remote_items = Vec::new();
    for page in 1..=20u32 {
        let lp = client
            .list_dir(&pair.remote_fid, page, 100)
            .await
            .map_err(api_err)?;
        let len = lp.items.len();
        remote_items.extend(lp.items);
        if len < 100 || (page as u64) * 100 >= lp.total {
            break;
        }
    }
    let mut remote_map = std::collections::BTreeMap::new();
    for it in &remote_items {
        remote_map.insert(
            it.file_name.clone(),
            RemoteEntry {
                name: it.file_name.clone(),
                is_dir: it.dir,
                size: it.size,
                updated_ms: it.updated_at.unwrap_or(0) as i64 * 1000,
                md5: it.md5.clone(),
            },
        );
    }

    // 3. 规划并执行
    let actions = plan_sync(&local_map, &remote_map, unix_ms());
    for action in actions {
        match action {
            SyncAction::InSync { .. } => report.skipped += 1,
            SyncAction::Upload { name } => {
                let src = local_dir.join(&name);
                match engine.enqueue_upload(&src, &pair.remote_fid, None).await {
                    Ok(task) => match wait_task_terminal(store, &task.id, 300).await {
                        TransferState::Done => report.uploaded += 1,
                        other => report
                            .errors
                            .push(format!("上传 {name} 未完成：{}", other.as_str())),
                    },
                    Err(e) => report.errors.push(format!("上传 {name} 失败：{e}")),
                }
            }
            SyncAction::Download { name } => {
                let Some(item) = remote_items
                    .iter()
                    .find(|i| !i.dir && i.file_name == name && !i.dir)
                else {
                    report.errors.push(format!("远端条目 {name} 已消失"));
                    continue;
                };
                match engine
                    .enqueue_download(&item.fid, &name, item.size, &pair.remote_fid, &local_dir, item.md5.as_deref(), item.sha1.as_deref())
                    .await
                {
                    Ok(task) => match wait_task_terminal(store, &task.id, 300).await {
                        TransferState::Done => report.downloaded += 1,
                        other => report
                            .errors
                            .push(format!("下载 {name} 未完成：{}", other.as_str())),
                    },
                    Err(e) => report.errors.push(format!("下载 {name} 失败：{e}")),
                }
            }
            SyncAction::ConflictKeepBoth { name, remote_copy_name } => {
                // 冲突保留两份：远端版本另存为 conflict 副本下载到本地，本地原件保留
                let Some(item) = remote_items.iter().find(|i| !i.dir && i.file_name == name) else {
                    report.errors.push(format!("冲突条目 {name} 在远端已消失"));
                    continue;
                };
                match engine
                    .enqueue_download(
                        &item.fid,
                        &remote_copy_name,
                        item.size,
                        &pair.remote_fid,
                        &local_dir,
                        item.md5.as_deref(),
                        item.sha1.as_deref(),
                    )
                    .await
                {
                    Ok(task) => match wait_task_terminal(store, &task.id, 300).await {
                        TransferState::Done => report.conflicts += 1,
                        other => report.errors.push(format!(
                            "冲突副本 {remote_copy_name} 下载未完成：{}",
                            other.as_str()
                        )),
                    },
                    Err(e) => report
                        .errors
                        .push(format!("冲突副本 {remote_copy_name} 失败：{e}")),
                }
            }
        }
    }

    let _ = store.touch_sync_pair(&pair.id, unix_ms() / 1000);
    Ok(report)
}

#[tauri::command]
async fn create_sync_pair(
    state: State<'_, AppState>,
    name: String,
    local_dir: String,
    remote_path: String,
    interval_secs: Option<i64>,
) -> Result<SyncPair, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("同步对名称不能为空".to_string());
    }
    let local = PathBuf::from(local_dir.trim());
    if !local.is_dir() {
        return Err(format!("本地目录不存在或不可访问：{}", local.display()));
    }
    let local = std::fs::canonicalize(&local).map_err(api_err)?;
    let remote_path = {
        let p = remote_path.trim().trim_end_matches('/').to_string();
        if p.is_empty() || p == "/" {
            "/".to_string()
        } else if p.starts_with('/') {
            p
        } else {
            format!("/{p}")
        }
    };
    let remote_fid = resolve_remote_dir(&state.client, &remote_path).await?;
    let pair = SyncPair {
        id: format!("pair-{}", unix_ms()),
        name,
        local_dir: local.to_string_lossy().to_string(),
        remote_fid,
        remote_path,
        interval_secs: interval_secs.filter(|v| *v > 0),
        created_at: unix_ms() / 1000,
        last_sync_at: None,
    };
    state.store.upsert_sync_pair(&pair).map_err(api_err)?;
    Ok(pair)
}

#[tauri::command]
fn delete_sync_pair(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state.store.delete_sync_pair(&id).map_err(api_err)
}

#[tauri::command]
async fn run_sync(state: State<'_, AppState>, id: String) -> Result<SyncReport, String> {
    let pair = state
        .store
        .list_sync_pairs()
        .map_err(api_err)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "同步对不存在".to_string())?;
    // 校验会话有效，避免在未登录状态给出"远程无文件"的错误结论
    let _ = state.client.member().await.map_err(api_err)?;
    run_sync_pair(&state.store, &state.client, &state.engine, &pair).await
}

// ---------- 分享（M5，接口按社区实测归纳，错误原样返回） ----------

fn extract_pwd_id(link: &str) -> String {
    let s = link.trim();
    if let Some(idx) = s.find("/s/") {
        let rest = &s[idx + 3..];
        return rest
            .split(|c| c == '?' || c == '#' || c == '/' || c == ' ')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
    }
    s.split(|c| c == '?' || c == '#' || c == '/' || c == ' ')
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

#[tauri::command]
async fn share_parse(
    state: State<'_, AppState>,
    link: String,
    passcode: Option<String>,
) -> Result<quark_protocol::ShareParsed, String> {
    let pwd_id = extract_pwd_id(&link);
    if pwd_id.is_empty() {
        return Err("无法从分享链接中解析出分享 ID".to_string());
    }
    let code = passcode.unwrap_or_default();
    let code = if code.trim().is_empty() {
        None
    } else {
        Some(code.trim())
    };
    state
        .client
        .share_parse(&pwd_id, code)
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn share_save(
    state: State<'_, AppState>,
    pwd_id: String,
    stoken: String,
    fids: Vec<String>,
    to_parent_fid: Option<String>,
) -> Result<(), String> {
    if fids.is_empty() {
        return Err("请至少选择一个要转存的条目".to_string());
    }
    let target = to_parent_fid.unwrap_or_else(|| "0".to_string());
    state
        .client
        .share_save(&pwd_id, &stoken, &fids, &target)
        .await
        .map_err(api_err)
}

#[derive(Debug, Clone, Deserialize)]
struct ShareCreateArgs {
    title: String,
    fids: Vec<String>,
    file_name: String,
    total_size: u64,
    expire_days: i64,
    passcode: String,
}

#[tauri::command]
async fn share_create(
    state: State<'_, AppState>,
    args: ShareCreateArgs,
) -> Result<ShareRecord, String> {
    if args.fids.is_empty() {
        return Err("请选择要分享的文件".to_string());
    }
    let title = if args.title.trim().is_empty() {
        args.file_name.clone()
    } else {
        args.title.trim().to_string()
    };
    let created: ShareCreated = state
        .client
        .share_create(&args.fids, &title, args.expire_days, args.passcode.trim())
        .await
        .map_err(api_err)?;
    if created.share_id.is_empty() {
        return Err("服务端未返回分享 ID".to_string());
    }
    let rec = ShareRecord {
        id: created.share_id,
        title,
        file_name: args.file_name,
        size: args.total_size,
        share_url: created.share_url,
        passcode: if created.passcode.is_empty() {
            args.passcode
        } else {
            created.passcode
        },
        expire_days: args.expire_days,
        created_at: unix_ms() / 1000,
    };
    state.store.upsert_share(&rec).map_err(api_err)?;
    Ok(rec)
}

#[tauri::command]
fn list_shares(state: State<'_, AppState>) -> Result<Vec<ShareRecord>, String> {
    state.store.list_shares().map_err(api_err)
}

#[tauri::command]
async fn delete_share(state: State<'_, AppState>, share_id: String) -> Result<(), String> {
    state
        .client
        .share_delete(&share_id)
        .await
        .map_err(|e| format!("取消分享失败：{e}"))?;
    state
        .store
        .delete_share(&share_id)
        .map_err(api_err)?;
    Ok(())
}

// ---------- 隐私空间（M5：独立密码 + 内存态解锁 + 独立目录） ----------

fn hash_password(pw: &str) -> Result<String, String> {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    let salt = SaltString::generate(&mut OsRng);
    argon2::Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("密码哈希失败：{e}"))
}

fn verify_password(pw: &str, stored: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    PasswordHash::new(stored)
        .map(|parsed| {
            argon2::Argon2::default()
                .verify_password(pw.as_bytes(), &parsed)
                .is_ok()
        })
        .unwrap_or(false)
}

#[derive(Debug, Clone, Serialize)]
struct PrivacyStatus {
    configured: bool,
    unlocked: bool,
    folder_fid: String,
    folder_name: String,
}

fn privacy_status_of(state: &AppState) -> PrivacyStatus {
    let hash = state
        .store
        .get_setting("privacy_pw_hash")
        .ok()
        .flatten()
        .unwrap_or_default();
    let fid = state
        .store
        .get_setting("privacy_folder_fid")
        .ok()
        .flatten()
        .unwrap_or_default();
    PrivacyStatus {
        configured: !hash.is_empty(),
        unlocked: state.privacy_unlocked.load(Ordering::SeqCst),
        folder_fid: fid,
        folder_name: "隐私空间".to_string(),
    }
}

#[tauri::command]
fn privacy_status(state: State<'_, AppState>) -> PrivacyStatus {
    privacy_status_of(&state)
}

#[tauri::command]
async fn privacy_setup(
    state: State<'_, AppState>,
    password: String,
) -> Result<PrivacyStatus, String> {
    if password.trim().len() < 4 {
        return Err("隐私空间密码至少 4 位".to_string());
    }
    if state
        .store
        .get_setting("privacy_pw_hash")
        .ok()
        .flatten()
        .map(|s| !s.is_empty())
        .unwrap_or(false)
    {
        return Err("隐私空间已初始化，请直接解锁".to_string());
    }
    let folder_fid = resolve_remote_dir(&state.client, "/隐私空间").await?;
    let hash = hash_password(&password)?;
    state
        .store
        .set_setting("privacy_pw_hash", &hash)
        .map_err(api_err)?;
    state
        .store
        .set_setting("privacy_folder_fid", &folder_fid)
        .map_err(api_err)?;
    state.privacy_unlocked.store(true, Ordering::SeqCst);
    Ok(privacy_status_of(&state))
}

#[tauri::command]
fn privacy_unlock(state: State<'_, AppState>, password: String) -> Result<PrivacyStatus, String> {
    let hash = state
        .store
        .get_setting("privacy_pw_hash")
        .map_err(api_err)?
        .unwrap_or_default();
    if hash.is_empty() {
        return Err("隐私空间尚未初始化".to_string());
    }
    if !verify_password(&password, &hash) {
        return Err("密码不正确".to_string());
    }
    state.privacy_unlocked.store(true, Ordering::SeqCst);
    Ok(privacy_status_of(&state))
}

/// 锁定隐私空间：清除内存解锁态，取消并清理带 `privacy` 标记的传输任务。
#[tauri::command]
async fn privacy_lock(state: State<'_, AppState>) -> Result<(), String> {
    state.privacy_unlocked.store(false, Ordering::SeqCst);
    if let Ok(tasks) = state.store.list_tasks() {
        for t in tasks {
            let is_privacy = t
                .extra
                .as_deref()
                .map(|e| e.contains("\"privacy\":true"))
                .unwrap_or(false);
            if is_privacy {
                if !t.state.is_terminal() {
                    let _ = state.engine.cancel_task(&t.id).await;
                }
                let _ = state.store.delete_task(&t.id);
            }
        }
    }
    Ok(())
}

async fn privacy_require_unlocked(state: &AppState) -> Result<String, String> {
    if !state.privacy_unlocked.load(Ordering::SeqCst) {
        return Err("隐私空间未解锁".to_string());
    }
    let fid = state
        .store
        .get_setting("privacy_folder_fid")
        .ok()
        .flatten()
        .unwrap_or_default();
    if fid.is_empty() {
        return Err("隐私空间目录尚未初始化".to_string());
    }
    Ok(fid)
}

#[tauri::command]
async fn privacy_list(
    state: State<'_, AppState>,
    page: Option<u32>,
    size: Option<u32>,
) -> Result<ListPage, String> {
    let fid = privacy_require_unlocked(&state).await?;
    state
        .client
        .list_dir(&fid, page.unwrap_or(1), size.unwrap_or(100))
        .await
        .map_err(api_err)
}

#[tauri::command]
async fn privacy_upload(state: State<'_, AppState>, path: String) -> Result<TransferTask, String> {
    let fid = privacy_require_unlocked(&state).await?;
    let task = state
        .engine
        .enqueue_upload(Path::new(&path), &fid, None)
        .await
        .map_err(api_err)?;
    let _ = state.store.update_task_extra(&task.id, Some("{\"privacy\":true}"));
    Ok(task)
}

#[tauri::command]
async fn privacy_download(
    state: State<'_, AppState>,
    fid: String,
    file_name: String,
    size: u64,
    md5: Option<String>,
    sha1: Option<String>,
) -> Result<TransferTask, String> {
    let folder = privacy_require_unlocked(&state).await?;
    let dest_dir = default_download_dir(&state).join("隐私空间");
    let task = state
        .engine
        .enqueue_download(
            &fid,
            &file_name,
            size,
            &folder,
            &dest_dir,
            md5.as_deref(),
            sha1.as_deref(),
        )
        .await
        .map_err(api_err)?;
    let merged = privacy_extra(task.extra.as_deref());
    let _ = state.store.update_task_extra(&task.id, Some(&merged));
    Ok(task)
}

// ---------- 后台运行、系统集成与网络代理命令 ----------

#[tauri::command]
fn get_system_settings(app: tauri::AppHandle, state: State<'_, AppState>) -> SystemSettingsDto {
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let hotkey = state
        .store
        .get_setting(SETTING_HOTKEY)
        .ok()
        .flatten()
        .unwrap_or_else(|| DEFAULT_HOTKEY.to_string());
    let hotkey_active = state.hotkey_registered.lock().unwrap().is_some();
    SystemSettingsDto {
        close_to_tray: setting_bool(&state, SETTING_CLOSE_TO_TRAY, true),
        autostart,
        silent_start: setting_bool(&state, SETTING_SILENT_START, true),
        notify_enabled: setting_bool(&state, SETTING_NOTIFY_EVENTS, true),
        hotkey: if hotkey.trim().is_empty() {
            String::new()
        } else {
            hotkey
        },
        hotkey_active,
        default_hotkey: DEFAULT_HOTKEY.to_string(),
        portable: state.portable,
    }
}

#[tauri::command]
fn set_close_to_tray(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    set_bool_setting(&state, SETTING_CLOSE_TO_TRAY, enabled)
}

#[tauri::command]
fn set_autostart(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    let result = if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    result.map_err(|e| format!("设置开机启动失败：{e}"))?;
    let _ = set_bool_setting(&state, SETTING_AUTOSTART, enabled);
    Ok(())
}

#[tauri::command]
fn set_silent_start(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    set_bool_setting(&state, SETTING_SILENT_START, enabled)
}

#[tauri::command]
fn set_notify_enabled(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    set_bool_setting(&state, SETTING_NOTIFY_EVENTS, enabled)
}

#[tauri::command]
fn set_hotkey(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    accelerator: String,
) -> Result<String, String> {
    let canonical = apply_hotkey(&app, &accelerator)?;
    state
        .store
        .set_setting(SETTING_HOTKEY, &canonical)
        .map_err(|e| e.to_string())?;
    Ok(canonical)
}

#[tauri::command]
fn reset_hotkey(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    unregister_hotkey(&app);
    state
        .store
        .set_setting(SETTING_HOTKEY, "")
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_proxy_settings(state: State<'_, AppState>) -> ProxySettingsDto {
    let cfg = load_proxy_settings(&state.store, String::new());
    let has_password = state
        .credentials
        .load(CRED_PROXY_PASSWORD)
        .ok()
        .flatten()
        .map(|(v, _)| !v.is_empty())
        .unwrap_or(false);
    ProxySettingsDto {
        mode: cfg.mode,
        host: cfg.host,
        port: cfg.port,
        username: cfg.username,
        has_password,
    }
}

#[tauri::command]
fn save_proxy_settings(
    state: State<'_, AppState>,
    input: ProxySettingsInput,
) -> Result<ProxySettingsDto, String> {
    let resolved = resolve_proxy_input(&state, &input, true);
    resolved.validate()?;
    // 先重建 HTTP 客户端（失败时不影响已保存配置），再持久化设置与密码
    state
        .client
        .apply_proxy(resolved.clone())
        .map_err(|e| format!("应用代理失败：{e}"))?;
    state
        .store
        .set_setting(SETTING_PROXY_MODE, proxy_mode_to_str(resolved.mode))
        .map_err(|e| e.to_string())?;
    state
        .store
        .set_setting(SETTING_PROXY_HOST, resolved.host.trim())
        .map_err(|e| e.to_string())?;
    state
        .store
        .set_setting(SETTING_PROXY_PORT, &resolved.port.to_string())
        .map_err(|e| e.to_string())?;
    state
        .store
        .set_setting(SETTING_PROXY_USERNAME, resolved.username.trim())
        .map_err(|e| e.to_string())?;

    let password_changed = input.clear_password || !input.password.is_empty();
    if password_changed {
        if resolved.password.is_empty() {
            let _ = state.credentials.delete(CRED_PROXY_PASSWORD);
        } else {
            state
                .credentials
                .save(CRED_PROXY_PASSWORD, &resolved.password)
                .map_err(|e| format!("保存代理密码失败：{e}"))?;
        }
    }
    Ok(ProxySettingsDto {
        mode: resolved.mode,
        host: resolved.host,
        port: resolved.port,
        username: resolved.username,
        has_password: !resolved.password.is_empty(),
    })
}

#[tauri::command]
async fn test_proxy_settings(
    state: State<'_, AppState>,
    input: ProxySettingsInput,
) -> Result<ProxyProbeResult, String> {
    let resolved = resolve_proxy_input(&state, &input, true);
    quark_protocol::probe_proxy(&resolved).await
}

#[tauri::command]
async fn check_update(state: State<'_, AppState>) -> Result<UpdateInfoDto, String> {
    let http = state.client.http();
    let info: ReleaseInfo = quark_protocol::fetch_latest_release(&http).await?;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let latest = info.tag_name.trim_start_matches(['v', 'V']).to_string();
    Ok(UpdateInfoDto {
        has_update: quark_protocol::is_newer(&info.tag_name, &current),
        current,
        latest,
        url: info.html_url,
        published_at: info.published_at,
        name: info.name,
        notes: info.body,
    })
}

/// 后台状态同步：托盘悬停提示与菜单启用态、任务栏进度条、任务完成/失败系统通知。
fn spawn_background_watcher(app: tauri::AppHandle) {
    #[derive(Clone, Copy)]
    struct Snap {
        kind: TransferKind,
        state: TransferState,
        transferred: u64,
        total: u64,
    }
    let mut rx = app.state::<AppState>().engine.subscribe();
    tauri::async_runtime::spawn(async move {
        use std::collections::HashMap;
        let mut snaps: HashMap<String, Snap> = HashMap::new();
        let mut last_bytes: Option<(u64, u64)> = None;
        let mut last_progress: Option<u64> = None;
        {
            let state = app.state::<AppState>();
            if let Ok(tasks) = state.store.list_tasks() {
                for t in tasks {
                    snaps.insert(
                        t.id,
                        Snap {
                            kind: t.kind,
                            state: t.state,
                            transferred: t.transferred,
                            total: t.total_size,
                        },
                    );
                }
            }
        }
        let mut ticker = tokio::time::interval(Duration::from_millis(1000));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                ev = rx.recv() => {
                    match ev {
                        Ok(TransferEvent::StateChanged { task_id, state: new_state, error }) => {
                            let st = app.state::<AppState>();
                            if let Some(snap) = snaps.get_mut(&task_id) {
                                snap.state = new_state;
                            } else if let Ok(Some(t)) = st.store.get_task(&task_id) {
                                snaps.insert(
                                    task_id.clone(),
                                    Snap {
                                        kind: t.kind,
                                        state: new_state,
                                        transferred: t.transferred,
                                        total: t.total_size,
                                    },
                                );
                            }
                            if matches!(new_state, TransferState::Done | TransferState::Failed) {
                                maybe_notify(&app, &task_id, new_state, error.as_deref());
                            }
                        }
                        Ok(TransferEvent::Progress { task_id, transferred, total_size }) => {
                            if let Some(snap) = snaps.get_mut(&task_id) {
                                snap.transferred = transferred;
                                snap.total = total_size;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            let st = app.state::<AppState>();
                            snaps.clear();
                            if let Ok(tasks) = st.store.list_tasks() {
                                for t in tasks {
                                    snaps.insert(
                                        t.id,
                                        Snap {
                                            kind: t.kind,
                                            state: t.state,
                                            transferred: t.transferred,
                                            total: t.total_size,
                                        },
                                    );
                                }
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                _ = ticker.tick() => {
                    let st = app.state::<AppState>();
                    let running = snaps
                        .values()
                        .filter(|s| matches!(s.state, TransferState::Running))
                        .count();
                    let queued = snaps
                        .values()
                        .filter(|s| matches!(s.state, TransferState::Queued))
                        .count();
                    let resumable = snaps
                        .values()
                        .filter(|s| {
                            matches!(
                                s.state,
                                TransferState::Paused
                                    | TransferState::Failed
                                    | TransferState::Cancelled
                            )
                        })
                        .count();
                    let mut down_bytes = 0u64;
                    let mut up_bytes = 0u64;
                    let mut done = 0u64;
                    let mut total = 0u64;
                    for s in snaps.values().filter(|s| matches!(s.state, TransferState::Running)) {
                        match s.kind {
                            TransferKind::Download => down_bytes += s.transferred,
                            TransferKind::Upload => up_bytes += s.transferred,
                        }
                        if s.total > 0 {
                            done += s.transferred.min(s.total);
                            total += s.total;
                        }
                    }
                    let (down_speed, up_speed) = match last_bytes {
                        Some((pd, pu)) => (
                            down_bytes.saturating_sub(pd),
                            up_bytes.saturating_sub(pu),
                        ),
                        None => (0, 0),
                    };
                    last_bytes = Some((down_bytes, up_bytes));
                    let tooltip = if running == 0 && queued == 0 {
                        "夸克网盘 Lite · 无进行中任务".to_string()
                    } else {
                        let mut parts: Vec<String> = Vec::new();
                        if running > 0 {
                            parts.push(format!("传输中 {running}"));
                        }
                        if queued > 0 {
                            parts.push(format!("排队 {queued}"));
                        }
                        if down_speed > 0 {
                            parts.push(format!("下载 {}", fmt_rate(down_speed)));
                        }
                        if up_speed > 0 {
                            parts.push(format!("上传 {}", fmt_rate(up_speed)));
                        }
                        format!("夸克网盘 Lite\n{}", parts.join(" · "))
                    };
                    if let Some(tray) = app.tray_by_id(TRAY_ID) {
                        let _ = tray.set_tooltip(Some(tooltip));
                    }
                    if let Ok(guard) = st.tray_items.lock() {
                        if let Some(items) = guard.as_ref() {
                            let _ = items.pause.set_enabled(running + queued > 0);
                            let _ = items.resume.set_enabled(resumable > 0);
                        }
                    }
                    // 任务栏进度：有运行/排队任务时显示总进度，否则隐藏
                    let pb = if total > 0 && (running > 0 || queued > 0) {
                        Some((done.saturating_mul(100) / total).min(100))
                    } else {
                        None
                    };
                    if pb != last_progress {
                        if let Some(win) = app.get_webview_window("main") {
                            let state = if let Some(p) = pb {
                                ProgressBarState {
                                    status: Some(ProgressBarStatus::Normal),
                                    progress: Some(p),
                                }
                            } else {
                                ProgressBarState {
                                    status: Some(ProgressBarStatus::None),
                                    progress: None,
                                }
                            };
                            let _ = win.set_progress_bar(state);
                        }
                        last_progress = pb;
                    }
                }
            }
        }
    });
}

/// 任务完成/失败系统通知：设置开启、且主窗口不可见或未聚焦时提醒（避免前台打扰）。
fn maybe_notify(
    app: &tauri::AppHandle,
    task_id: &str,
    state: TransferState,
    error: Option<&str>,
) {
    let st = app.state::<AppState>();
    if !setting_bool(&st, SETTING_NOTIFY_EVENTS, true) {
        return;
    }
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
            return;
        }
    }
    let Ok(Some(task)) = st.store.get_task(task_id) else {
        return;
    };
    let action = if task.kind == TransferKind::Upload {
        "上传"
    } else {
        "下载"
    };
    let (title, body) = match state {
        TransferState::Done => (format!("{action}完成"), task.file_name.clone()),
        TransferState::Failed => (
            format!("{action}失败"),
            format!("{}：{}", task.file_name, error.unwrap_or("未知错误")),
        ),
        _ => return,
    };
    let _ = app.notification().builder().title(title).body(body).show();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let single_instance = tauri_plugin_single_instance::init(|app, _args, _cwd| {
        show_main_window(app);
    });
    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_main_window(app);
            }
        })
        .build();
    tauri::Builder::default()
        // 单实例需最先注册：重复启动时唤起已有主窗口而不是新开进程
        .plugin(single_instance)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(shortcut_plugin)
        .setup(|app| {
            let _ = APP_HANDLE.set(app.handle().clone());
            let (data_dir, portable) = resolve_data_dir(app.handle());
            std::fs::create_dir_all(&data_dir)?;
            migrate_legacy_data(app.handle(), &data_dir);
            if portable {
                eprintln!("夸克网盘 Lite 便携模式：数据目录 = {}", data_dir.display());
            }

            let store = Arc::new(Store::open(&data_dir.join(DB_FILE_NAME))?);
            // 便携模式：迁移旧库带入的默认下载目录（.../data/downloads）若仍指向旧安装位置，
            // 重置为空，让下载目录跟随当前程序目录（拷贝到 U 盘/换目录后不再写旧路径）。
            if portable {
                if let Ok(Some(v)) = store.get_setting("download_dir") {
                    if is_stale_portable_download_dir(Path::new(v.trim()), &data_dir)
                        && store.set_setting("download_dir", "").is_ok()
                    {
                        eprintln!(
                            "已将旧便携版下载目录重置为跟随程序目录：{}",
                            data_dir.join("downloads").display()
                        );
                    }
                }
            }

            let credentials = CredentialStore::new(data_dir.join("credentials.json"), None);
            let proxy_password = credentials
                .load(CRED_PROXY_PASSWORD)
                .ok()
                .flatten()
                .map(|(v, _)| v)
                .unwrap_or_default();
            let proxy_settings = load_proxy_settings(&store, proxy_password);
            let client = Arc::new(QuarkClient::new(
                ClientConfig {
                    proxy: proxy_settings,
                    ..Default::default()
                },
                None,
            )?);
            let engine = TransferEngine::new(client.clone(), store.clone());

            // 恢复上次保存的传输参数
            if let Ok(Some(v)) = store.get_setting("download_connections") {
                if let Ok(n) = v.parse::<u32>() {
                    engine.set_download_connections(n);
                }
            }
            if let Ok(Some(v)) = store.get_setting("rate_limit_kbps") {
                if let Ok(k) = v.parse::<u64>() {
                    engine.set_rate_limit_bps(k.saturating_mul(1024));
                }
            }
            if let Ok(Some(v)) = store.get_setting("max_tasks") {
                if let Ok(n) = v.parse::<u32>() {
                    engine.set_max_tasks(n);
                }
            }

            // 定时同步调度器：每分钟检查到期的同步对
            {
                let s_store = store.clone();
                let s_client = client.clone();
                let s_engine = engine.clone();
                tauri::async_runtime::spawn(async move {
                    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
                    loop {
                        ticker.tick().await;
                        let Ok(pairs) = s_store.list_sync_pairs() else {
                            continue;
                        };
                        let now = unix_ms() / 1000;
                        for p in pairs {
                            let Some(iv) = p.interval_secs else { continue };
                            if iv <= 0 {
                                continue;
                            }
                            let due = p.last_sync_at.map(|t| now - t >= iv).unwrap_or(true);
                            if due {
                                let _ = run_sync_pair(&s_store, &s_client, &s_engine, &p).await;
                            }
                        }
                    }
                });
            }

            // 把传输引擎的进度/状态事件转发为 Tauri 前端事件
            let handle = app.handle().clone();
            let mut rx = engine.subscribe();
            tauri::async_runtime::spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = handle.emit("transfer-event", &ev);
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            // 系统托盘：左键显示/隐藏主窗口，右键菜单提供常用操作
            let show_item = MenuItem::with_id(app, "tray_show", "显示主窗口", true, None::<&str>)?;
            let pause_item =
                MenuItem::with_id(app, "tray_pause_all", "暂停全部传输", false, None::<&str>)?;
            let resume_item =
                MenuItem::with_id(app, "tray_resume_all", "恢复全部传输", false, None::<&str>)?;
            let downloads_item =
                MenuItem::with_id(app, "tray_open_downloads", "打开下载目录", true, None::<&str>)?;
            let settings_item = MenuItem::with_id(app, "tray_settings", "设置", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "tray_quit", "退出", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &pause_item,
                    &resume_item,
                    &sep1,
                    &downloads_item,
                    &settings_item,
                    &sep2,
                    &quit_item,
                ],
            )?;
            let tray_icon = app
                .default_window_icon()
                .cloned()
                .ok_or("缺少应用图标，无法创建系统托盘")?;
            TrayIconBuilder::with_id(TRAY_ID)
                .icon(tray_icon)
                .tooltip("夸克网盘 Lite")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray_show" => show_main_window(app),
                    "tray_pause_all" => {
                        let engine = app.state::<AppState>().engine.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = engine.pause_all().await;
                        });
                    }
                    "tray_resume_all" => {
                        let engine = app.state::<AppState>().engine.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = engine.resume_all().await;
                        });
                    }
                    "tray_open_downloads" => {
                        let state = app.state::<AppState>();
                        let dir = default_download_dir(&state);
                        if std::fs::create_dir_all(&dir).is_ok() {
                            let _ = spawn_opener(&dir, false);
                        }
                    }
                    "tray_settings" => {
                        show_main_window(app);
                        let _ = app.emit("navigate-settings", ());
                    }
                    "tray_quit" => request_quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } => toggle_main_window(tray.app_handle()),
                    TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => show_main_window(tray.app_handle()),
                    _ => {}
                })
                .build(app)?;

            // 恢复窗口位置与大小（并修正到可见显示器范围）
            let window = app.get_webview_window("main").ok_or("缺少主窗口")?;
            let saved_bounds: Option<WindowBounds> = store
                .get_setting(SETTING_WINDOW_STATE)
                .ok()
                .flatten()
                .and_then(|v| serde_json::from_str(&v).ok());
            let monitor_rects: Vec<(i32, i32, u32, u32)> = app
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height))
                .collect();
            let mut initial_bounds = saved_bounds.unwrap_or_default();
            if let Some(saved) = saved_bounds {
                if let Some(clamped) = clamp_window_bounds(saved, &monitor_rects) {
                    let _ = window.set_size(PhysicalSize::new(clamped.width, clamped.height));
                    let _ = window.set_position(PhysicalPosition::new(clamped.x, clamped.y));
                    if clamped.maximized {
                        let _ = window.maximize();
                    }
                    initial_bounds = clamped;
                }
            }

            // 安装版默认下载到用户「下载」文件夹；便携版保持 <exe>/data/downloads
            let download_root =
                resolve_download_root(portable, &data_dir, app.path().download_dir().ok());
            app.manage(AppState {
                store,
                client,
                engine,
                credentials,
                data_dir,
                default_download_root: download_root,
                portable,
                account: RwLock::new(None),
                privacy_unlocked: AtomicBool::new(false),
                quitting: AtomicBool::new(false),
                tray_items: StdMutex::new(Some(TrayMenuItems {
                    pause: pause_item,
                    resume: resume_item,
                })),
                hotkey_registered: StdMutex::new(None),
                window_bounds: StdMutex::new(initial_bounds),
                last_bounds_save: StdMutex::new(None),
            });

            // 恢复全局快捷键（默认 Ctrl+Alt+Q；设置为空表示已禁用）
            let hotkey_setting = app
                .state::<AppState>()
                .store
                .get_setting(SETTING_HOTKEY)
                .ok()
                .flatten();
            let hotkey_to_use = hotkey_setting.unwrap_or_else(|| DEFAULT_HOTKEY.to_string());
            if !hotkey_to_use.trim().is_empty() {
                if let Err(err) = apply_hotkey(app.handle(), &hotkey_to_use) {
                    eprintln!("全局快捷键未启用：{err}");
                }
            }

            // 后台状态同步：托盘提示与菜单态、任务栏进度、完成/失败通知
            spawn_background_watcher(app.handle().clone());

            // 开机自启且开启静默启动时不显示窗口，直接驻留托盘；否则正常显示并聚焦
            let launched_by_autostart = std::env::args().any(|a| a == AUTOSTART_ARG);
            let silent_start = setting_bool(&app.state::<AppState>(), SETTING_SILENT_START, true);
            if launched_by_autostart && silent_start {
                eprintln!("开机静默启动：主窗口保持隐藏，驻留系统托盘");
            } else {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let app = window.app_handle();
                    let Some(state) = app.try_state::<AppState>() else {
                        return;
                    };
                    if !state.quitting.load(Ordering::SeqCst)
                        && setting_bool(&state, SETTING_CLOSE_TO_TRAY, true)
                    {
                        api.prevent_close();
                        save_window_bounds(app, true);
                        let _ = window.hide();
                    } else {
                        save_window_bounds(app, true);
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    save_window_bounds(window.app_handle(), false);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            auth_status,
            refresh_account,
            download_dir,
            open_download_dir,
            open_in_system,
            login_with_cookie,
            qr_login_start,
            qr_login_poll,
            qr_login_exchange,
            logout,
            list_files,
            create_folder,
            rename_file,
            delete_files,
            search_files,
            move_files,
            copy_files,
            list_recycle,
            restore_recycle,
            delete_recycle,
            empty_recycle,
            enqueue_download,
            enqueue_download_folder,
            enqueue_upload,
            enqueue_upload_paths,
            enqueue_upload_folder,
            list_tasks,
            pause_task,
            resume_task,
            cancel_task,
            delete_task,
            clear_finished_tasks,
            pause_all_tasks,
            resume_all_tasks,
            retry_failed_tasks,
            list_sync_pairs,
            create_sync_pair,
            delete_sync_pair,
            run_sync,
            get_setting,
            set_setting,
            get_engine_settings,
            set_engine_settings,
            get_system_settings,
            set_close_to_tray,
            set_autostart,
            set_silent_start,
            set_notify_enabled,
            set_hotkey,
            reset_hotkey,
            get_proxy_settings,
            save_proxy_settings,
            test_proxy_settings,
            check_update,
            preview_blob,
            share_parse,
            share_save,
            share_create,
            list_shares,
            delete_share,
            privacy_status,
            privacy_setup,
            privacy_unlock,
            privacy_lock,
            privacy_list,
            privacy_upload,
            privacy_download
        ])
        .build(tauri::generate_context!())
        .expect("error while building 夸克网盘 Lite")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                if let Some(state) = app.try_state::<AppState>() {
                    if !state.quitting.load(Ordering::SeqCst) {
                        // 任何退出路径都先优雅暂停并落盘进度，再真正退出
                        api.prevent_exit();
                        request_quit(app);
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resets_only_stale_portable_download_dir() {
        let cur = Path::new(r"D:/Apps/New/portable/data");
        // 旧便携默认路径：父目录为 data 且不在当前 data 目录下 → 重置
        assert!(is_stale_portable_download_dir(
            Path::new(r"D:/Apps/Old/portable/data/downloads"),
            cur
        ));
        // 当前目录下的默认路径 → 保留
        assert!(!is_stale_portable_download_dir(
            Path::new(r"D:/Apps/New/portable/data/downloads"),
            cur
        ));
        // 用户自定义路径（父目录非 data）→ 保留
        assert!(!is_stale_portable_download_dir(
            Path::new(r"E:/MyDownloads"),
            cur
        ));
        // 空路径 → 不处理
        assert!(!is_stale_portable_download_dir(Path::new(""), cur));
    }

    #[test]
    fn install_mode_defaults_to_user_downloads_and_portable_stays_local() {
        let data = Path::new(r"C:/Users/a/AppData/Roaming/cn.quark-clouddrive-lite");
        let user_dl = Path::new(r"C:/Users/a/Downloads");
        // 安装版 + 系统下载目录可用 → 使用用户「下载」文件夹
        assert_eq!(
            resolve_download_root(false, data, Some(user_dl.to_path_buf())),
            user_dl.to_path_buf()
        );
        // 安装版 + 系统下载目录解析失败 → 回退到数据目录下的 downloads
        assert_eq!(
            resolve_download_root(false, data, None),
            data.join("downloads")
        );
        // 便携模式始终跟随程序数据目录，忽略系统下载目录
        assert_eq!(
            resolve_download_root(true, data, Some(user_dl.to_path_buf())),
            data.join("downloads")
        );
    }

    #[test]
    fn normalizes_global_hotkeys() {
        let (canonical, _) = normalize_hotkey("ctrl+alt+q").unwrap();
        assert_eq!(canonical, "Ctrl+Alt+Q");
        assert_eq!(normalize_hotkey("Shift+Ctrl+F5").unwrap().0, "Ctrl+Shift+F5");
        assert_eq!(normalize_hotkey("F8").unwrap().0, "F8");
        assert_eq!(normalize_hotkey("Win+Space").unwrap().0, "Win+Space");
        assert!(normalize_hotkey("Q").is_err(), "单字母必须拒绝");
        assert!(normalize_hotkey("").is_err());
        assert!(normalize_hotkey("Ctrl+Alt+Q+A").is_err());
        assert!(normalize_hotkey("Ctrl+Alt+不支持的键").is_err());
    }

    #[test]
    fn clamps_window_bounds_into_visible_monitors() {
        let monitors = [(0, 0, 1920, 1080), (1920, 0, 1920, 1080)];
        let normal = WindowBounds {
            x: 100,
            y: 100,
            width: 1360,
            height: 860,
            maximized: false,
        };
        let kept = clamp_window_bounds(normal, &monitors).unwrap();
        assert_eq!((kept.x, kept.y, kept.width, kept.height), (100, 100, 1360, 860));

        // 落在已断开的外接屏坐标 → 拉回主屏并与可见区域重叠
        let off = WindowBounds {
            x: 5000,
            y: 200,
            width: 1360,
            height: 860,
            maximized: false,
        };
        let fixed = clamp_window_bounds(off, &monitors).unwrap();
        assert!(fixed.x >= 0 && fixed.x + fixed.width as i32 <= 1920);
        assert!(fixed.y >= 0 && fixed.y + fixed.height as i32 <= 1080);

        let tiny = WindowBounds {
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            maximized: false,
        };
        assert!(clamp_window_bounds(tiny, &monitors).is_none());
        assert!(clamp_window_bounds(normal, &[]).is_none());
    }
}
