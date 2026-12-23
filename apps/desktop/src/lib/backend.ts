import { invoke } from "@tauri-apps/api/core";
import type {
  AccountInfo,
  EngineSettings,
  ListPage,
  PreviewBlob,
  PrivacyStatus,
  QuarkFileItem,
  QrPoll,
  QrStart,
  RemoteFile,
  ShareParsed,
  ShareRecord,
  SyncPair,
  SyncReport,
  TransferTask,
} from "./types";

/** 是否运行在 Tauri 桌面容器内。正式版仅支持桌面端运行；浏览器打开时由 App 显示提示页。 */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri) {
    throw new Error("请在夸克网盘 Lite 桌面客户端中运行");
  }
  return invoke<T>(cmd, args);
}

// ---------- 认证 ----------

export async function authStatus(): Promise<AccountInfo | null> {
  try {
    return await call<AccountInfo | null>("auth_status");
  } catch {
    return null;
  }
}

/** 重新拉取账号信息与容量（传输完成、删除文件或手动刷新后调用）。 */
export async function refreshAccount(): Promise<AccountInfo> {
  return call<AccountInfo>("refresh_account");
}

export async function loginWithCookie(cookie: string): Promise<AccountInfo> {
  return call<AccountInfo>("login_with_cookie", { cookie });
}

export async function qrLoginStart(): Promise<QrStart> {
  return call<QrStart>("qr_login_start");
}

export async function qrLoginPoll(token: string): Promise<QrPoll> {
  return call<QrPoll>("qr_login_poll", { token });
}

export async function qrLoginExchange(ticket: string): Promise<AccountInfo> {
  return call<AccountInfo>("qr_login_exchange", { ticket });
}

export async function logout(): Promise<void> {
  await call<void>("logout");
}

// ---------- 文件类型映射 ----------

const EXT_KIND: Record<string, RemoteFile["kind"]> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  svg: "image",
  mp4: "video",
  mkv: "video",
  mov: "video",
  avi: "video",
  webm: "video",
  mp3: "audio",
  m4a: "audio",
  flac: "audio",
  wav: "audio",
  aac: "audio",
  pdf: "pdf",
  doc: "doc",
  docx: "doc",
  xls: "doc",
  xlsx: "doc",
  ppt: "doc",
  pptx: "doc",
  txt: "text",
  md: "text",
  json: "text",
  log: "text",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  tar: "archive",
  gz: "archive",
};

export function kindOf(item: QuarkFileItem): RemoteFile["kind"] {
  if (item.dir) return "folder";
  const fmt = (item.format_type ?? "").toLowerCase();
  if (fmt.startsWith("image/")) return "image";
  if (fmt.startsWith("video/")) return "video";
  if (fmt.startsWith("audio/")) return "audio";
  if (fmt === "application/pdf") return "pdf";
  if (fmt.startsWith("text/")) return "text";
  if (fmt.includes("zip") || fmt.includes("rar") || fmt.includes("compressed") || fmt.includes("gzip") || fmt.includes("7z"))
    return "archive";
  if (fmt.includes("word") || fmt.includes("excel") || fmt.includes("spreadsheet") || fmt.includes("presentation"))
    return "doc";
  const ext = item.file_name.includes(".")
    ? item.file_name.split(".").pop()!.toLowerCase()
    : "";
  return EXT_KIND[ext] ?? "other";
}

// ---------- 文件 ----------

export async function listFiles(
  fid: string,
  page = 1,
  size = 100,
): Promise<ListPage> {
  return call<ListPage>("list_files", { fid, page, size });
}

export async function createFolder(
  parentFid: string,
  name: string,
): Promise<string> {
  return call<string>("create_folder", { parentFid, name });
}

export async function renameFile(fid: string, name: string): Promise<void> {
  await call<void>("rename_file", { fid, name });
}

export async function deleteFiles(fids: string[]): Promise<void> {
  await call<void>("delete_files", { fids });
}

export async function searchFiles(q: string, page = 1, size = 50): Promise<ListPage> {
  return call<ListPage>("search_files", { q, page, size });
}

export async function moveFiles(fids: string[], toFid: string): Promise<void> {
  await call("move_files", { fids, toFid });
}

export async function copyFiles(fids: string[], toFid: string): Promise<void> {
  await call("copy_files", { fids, toFid });
}

// ---------- 回收站 ----------

export async function listRecycle(page = 1, size = 100): Promise<ListPage> {
  return call<ListPage>("list_recycle", { page, size });
}

export async function restoreRecycle(recordIds: string[]): Promise<void> {
  await call("restore_recycle", { recordIds });
}

export async function deleteRecycle(recordIds: string[]): Promise<void> {
  await call("delete_recycle", { recordIds });
}

export async function emptyRecycle(): Promise<number> {
  return call<number>("empty_recycle");
}

// ---------- 传输 ----------

export async function enqueueDownload(args: {
  fid: string;
  fileName: string;
  size: number;
  parentFid: string;
  md5?: string | null;
  sha1?: string | null;
}): Promise<TransferTask> {
  return call<TransferTask>("enqueue_download", args);
}

export async function listTasks(): Promise<TransferTask[]> {
  try {
    return await call<TransferTask[]>("list_tasks");
  } catch {
    return [];
  }
}

export async function pauseTask(taskId: string): Promise<void> {
  await call("pause_task", { taskId });
}

export async function resumeTask(taskId: string): Promise<void> {
  await call("resume_task", { taskId });
}

export async function cancelTask(taskId: string): Promise<void> {
  await call("cancel_task", { taskId });
}

export async function deleteTask(taskId: string): Promise<void> {
  await call("delete_task", { taskId });
}

export async function clearFinishedTasks(): Promise<number> {
  return call<number>("clear_finished_tasks");
}

export async function pauseAllTasks(): Promise<number> {
  return call<number>("pause_all_tasks");
}

export async function resumeAllTasks(): Promise<number> {
  return call<number>("resume_all_tasks");
}

export async function retryFailedTasks(): Promise<number> {
  return call<number>("retry_failed_tasks");
}

/** 上传本地路径列表（文件或文件夹均可，供选择框与拖拽上传复用），返回入队文件数 */
export async function enqueueUploadPaths(paths: string[], parentFid: string): Promise<number> {
  return call<number>("enqueue_upload_paths", { paths, parentFid });
}

export async function enqueueUploadFolder(path: string, parentFid: string): Promise<number> {
  return call<number>("enqueue_upload_folder", { path, parentFid });
}

export async function enqueueDownloadFolder(
  fid: string,
  folderName: string,
  parentFid: string,
): Promise<number> {
  return call<number>("enqueue_download_folder", { fid, folderName, parentFid });
}

// ---------- 设置与本地文件 ----------

export async function getSetting(key: string): Promise<string | null> {
  try {
    return await call<string | null>("get_setting", { key });
  } catch {
    return null;
  }
}

export async function setSetting(key: string, value: string): Promise<void> {
  await call("set_setting", { key, value });
}

export async function appInfo(): Promise<{
  name: string;
  english_name?: string;
  version: string;
  stage: string;
  data_dir?: string;
  portable?: boolean;
}> {
  try {
    return await call("app_info");
  } catch {
    return { name: "夸克网盘 Lite", english_name: "Quark-Clouddrive-Lite", version: "1.0.0", stage: "正式版" };
  }
}

/** 解析后的默认下载目录（未设置 download_dir 时：安装版为用户「下载」文件夹，便携版为 data/downloads）。 */
export async function getDownloadDir(): Promise<string> {
  try {
    return await call<string>("download_dir");
  } catch {
    return "";
  }
}

/** 创建（若不存在）并在系统文件管理器中打开下载目录。 */
export async function openDownloadDir(): Promise<string> {
  return call<string>("open_download_dir");
}

/** 用系统默认程序打开本地文件或目录；reveal = true 时在文件管理器中定位该文件。 */
export async function openPath(path: string, reveal = false): Promise<void> {
  await call<void>("open_in_system", { path, reveal });
}

/** 打开系统文件选择框，返回选中的本地文件路径 */
export async function pickFiles(): Promise<string[]> {
  if (!isTauri) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ multiple: true, title: "选择要上传的文件" });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}

export async function pickDirectory(): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, title: "选择本地目录" });
  if (!picked) return null;
  return Array.isArray(picked) ? picked[0] ?? null : picked;
}

// ---------- 在线预览 ----------

export async function previewBlob(
  fid: string,
  maxBytes?: number,
): Promise<PreviewBlob> {
  return call<PreviewBlob>("preview_blob", { fid, maxBytes });
}

// ---------- 传输引擎参数 ----------

export async function getEngineSettings(): Promise<EngineSettings> {
  try {
    return await call<EngineSettings>("get_engine_settings");
  } catch {
    return { connections: 8, rate_limit_kbps: 0, max_tasks: 2 };
  }
}

export async function setEngineSettings(
  connections: number,
  rateLimitKbps: number,
  maxTasks?: number,
): Promise<void> {
  await call("set_engine_settings", {
    connections,
    rateLimitKbps,
    maxTasks,
  });
}

// ---------- 同步 ----------

export async function createSyncPair(args: {
  name: string;
  localDir: string;
  remotePath: string;
  intervalSecs: number | null;
}): Promise<SyncPair> {
  return call<SyncPair>("create_sync_pair", args);
}

export async function deleteSyncPair(id: string): Promise<boolean> {
  return call<boolean>("delete_sync_pair", { id });
}

export async function runSync(id: string): Promise<SyncReport> {
  return call<SyncReport>("run_sync", { id });
}

export async function listSyncPairs(): Promise<SyncPair[]> {
  try {
    return await call<SyncPair[]>("list_sync_pairs");
  } catch {
    return [];
  }
}

// ---------- 分享 ----------

export async function listShares(): Promise<ShareRecord[]> {
  try {
    return await call<ShareRecord[]>("list_shares");
  } catch {
    return [];
  }
}

export async function parseShare(
  link: string,
  passcode?: string,
): Promise<ShareParsed> {
  return call<ShareParsed>("share_parse", { link, passcode });
}

export async function saveShare(args: {
  pwdId: string;
  stoken: string;
  fids: string[];
  toParentFid?: string | null;
}): Promise<void> {
  await call("share_save", args);
}

export async function createShare(args: {
  title: string;
  fids: string[];
  fileName: string;
  totalSize: number;
  expireDays: number;
  passcode: string;
}): Promise<ShareRecord> {
  return call<ShareRecord>("share_create", {
    args: {
      title: args.title,
      fids: args.fids,
      file_name: args.fileName,
      total_size: args.totalSize,
      expire_days: args.expireDays,
      passcode: args.passcode,
    },
  });
}

export async function deleteShare(shareId: string): Promise<void> {
  await call("delete_share", { shareId });
}

// ---------- 隐私空间 ----------

export async function privacyStatus(): Promise<PrivacyStatus> {
  return call<PrivacyStatus>("privacy_status");
}

export async function privacySetup(password: string): Promise<PrivacyStatus> {
  return call<PrivacyStatus>("privacy_setup", { password });
}

export async function privacyUnlock(password: string): Promise<PrivacyStatus> {
  return call<PrivacyStatus>("privacy_unlock", { password });
}

export async function privacyLock(): Promise<void> {
  await call("privacy_lock");
}

export async function privacyList(page = 1, size = 100): Promise<ListPage> {
  return call<ListPage>("privacy_list", { page, size });
}

export async function privacyUpload(path: string): Promise<TransferTask> {
  return call<TransferTask>("privacy_upload", { path });
}

export async function privacyDownload(args: {
  fid: string;
  fileName: string;
  size: number;
  md5?: string | null;
  sha1?: string | null;
}): Promise<TransferTask> {
  return call<TransferTask>("privacy_download", args);
}

// ---------- 后台运行、系统集成与网络代理 ----------

export type ProxyMode = "system" | "direct" | "http" | "socks5";

export interface SystemSettings {
  close_to_tray: boolean;
  autostart: boolean;
  silent_start: boolean;
  notify_enabled: boolean;
  hotkey: string;
  hotkey_active: boolean;
  default_hotkey: string;
  portable: boolean;
}

export interface ProxySettingsView {
  mode: ProxyMode;
  host: string;
  port: number;
  username: string;
  has_password: boolean;
}

export interface ProxySettingsInput {
  mode: ProxyMode;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  clear_password?: boolean;
}

export interface ProxyProbeResult {
  ok: boolean;
  status?: number | null;
  elapsed_ms: number;
  message: string;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  has_update: boolean;
  url: string;
  published_at: string;
  name: string;
  notes: string;
}

export async function getSystemSettings(): Promise<SystemSettings> {
  return call<SystemSettings>("get_system_settings");
}

export async function setCloseToTray(enabled: boolean): Promise<void> {
  await call("set_close_to_tray", { enabled });
}

export async function setAutostart(enabled: boolean): Promise<void> {
  await call("set_autostart", { enabled });
}

export async function setSilentStart(enabled: boolean): Promise<void> {
  await call("set_silent_start", { enabled });
}

export async function setNotifyEnabled(enabled: boolean): Promise<void> {
  await call("set_notify_enabled", { enabled });
}

/** 注册并持久化全局快捷键，返回后端规范化后的组合键字符串（如 Ctrl+Alt+Q）。 */
export async function setHotkey(accelerator: string): Promise<string> {
  return call<string>("set_hotkey", { accelerator });
}

export async function resetHotkey(): Promise<void> {
  await call("reset_hotkey");
}

export async function getProxySettings(): Promise<ProxySettingsView> {
  return call<ProxySettingsView>("get_proxy_settings");
}

export async function saveProxySettings(input: ProxySettingsInput): Promise<ProxySettingsView> {
  return call<ProxySettingsView>("save_proxy_settings", { input });
}

export async function testProxySettings(input: ProxySettingsInput): Promise<ProxyProbeResult> {
  return call<ProxyProbeResult>("test_proxy_settings", { input });
}

export async function checkUpdate(): Promise<UpdateInfo> {
  return call<UpdateInfo>("check_update");
}
