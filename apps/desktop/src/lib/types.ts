export type PageId =
  | "transfer"
  | "files"
  | "recycle"
  | "share"
  | "sync"
  | "privacy"
  | "settings";

export type TransferKind = "upload" | "download";
export type TransferState =
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";

export interface TransferTask {
  id: string;
  kind: TransferKind;
  fid: string | null;
  file_name: string;
  local_path: string;
  parent_fid: string;
  total_size: number;
  transferred: number;
  state: TransferState;
  error: string | null;
  created_at: number;
  updated_at: number;
  extra: string | null;
}

export type FileKind =
  | "folder"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "doc"
  | "text"
  | "archive"
  | "other";

export interface RemoteFile {
  fid: string;
  file_name: string;
  dir: boolean;
  size: number;
  updated_at: number;
  kind: FileKind;
}

/** 夸克接口返回的文件条目（协议层已把时间戳归一化为秒） */
export interface QuarkFileItem {
  fid: string;
  pdir_fid?: string;
  file_name: string;
  dir: boolean;
  size: number;
  file_type?: number | null;
  format_type?: string | null;
  created_at?: number | null;
  updated_at?: number | null;
  md5?: string | null;
  sha1?: string | null;
  /** 回收站条目记录 ID（仅回收站列表返回） */
  record_id?: string | null;
  /** 移入回收站时间（秒） */
  move_recycle_at?: number | null;
  /** 回收站目录条目包含的子项数量 */
  include_items?: number | null;
}

export interface ListPage {
  items: QuarkFileItem[];
  total: number;
  page: number;
  size: number;
}

export interface ShareRecord {
  id: string;
  title: string;
  file_name: string;
  size: number;
  share_url: string;
  passcode: string;
  expire_days: number;
  created_at: number;
}

export interface ShareParsed {
  pwd_id: string;
  stoken: string;
  title: string;
  passcode: string;
  files: QuarkFileItem[];
}

export interface SyncPair {
  id: string;
  name: string;
  local_dir: string;
  remote_fid: string;
  remote_path: string;
  interval_secs: number | null;
  created_at: number;
  last_sync_at: number | null;
}

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  conflicts: number;
  skipped: number;
  errors: string[];
}

export interface PreviewBlob {
  base64: string;
  mime: string;
  size: number;
  truncated: boolean;
}

export interface EngineSettings {
  connections: number;
  rate_limit_kbps: number;
  max_tasks: number;
}

export interface PrivacyStatus {
  configured: boolean;
  unlocked: boolean;
  folder_fid: string;
  folder_name: string;
}

export interface AccountInfo {
  nickname: string;
  uid?: string;
  mobile?: string;
  member_type: string;
  capacity: number;
  used_capacity: number;
}

export interface QrStart {
  token: string;
  url: string;
}

export interface QrPoll {
  status: "waiting" | "expired" | "cancelled" | "confirmed";
  ticket: string | null;
}

/** 应用内文件剪贴板（剪切 / 复制后跨标签粘贴） */
export interface FileClipboard {
  mode: "cut" | "copy";
  fids: string[];
  names: string[];
}

export type TransferEventPayload =
  | { type: "progress"; task_id: string; transferred: number; total_size: number }
  | { type: "state_changed"; task_id: string; state: TransferState; error: string | null };
