//! 夸克接口的数据模型（serde 映射）。
//!
//! 字段名按夸克接口的 snake_case 对齐；缺失字段一律给默认值，
//! 以免官方新增/删减字段时前端整页解析失败。

use serde::{Deserialize, Serialize};

/// 夸克业务 API 的统一信封：`{ status, code, message, data, metadata? }`
#[derive(Debug, Clone, Deserialize)]
pub struct ApiEnvelope<T> {
    pub status: i64,
    #[serde(default)]
    pub code: i64,
    #[serde(default)]
    pub message: String,
    /// 分页接口的总数等信息放在顶层 metadata（如 `_total`）
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
    pub data: Option<T>,
}

/// 会员与容量信息（真实接口字段：`member_type` / `total_capacity` / `use_capacity`）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemberInfo {
    #[serde(default)]
    pub member_type: String,
    #[serde(default, alias = "total_capacity")]
    pub capacity: u64,
    #[serde(default, alias = "use_capacity")]
    pub used_capacity: u64,
}

impl MemberInfo {
    /// 剩余可用容量（字节），防止下溢。
    pub fn remaining(&self) -> u64 {
        self.capacity.saturating_sub(self.used_capacity)
    }
}

/// 网盘文件/目录条目
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileItem {
    pub fid: String,
    #[serde(default)]
    pub pdir_fid: String,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub dir: bool,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub file_type: Option<i64>,
    /// 文件 MIME 类型（如 `application/zip`，目录为空串）
    #[serde(default)]
    pub format_type: Option<String>,
    /// 创建时间（秒；协议层已把接口返回的毫秒归一化为秒）
    #[serde(default)]
    pub created_at: Option<u64>,
    /// 修改时间（秒；同上）
    #[serde(default)]
    pub updated_at: Option<u64>,
    #[serde(default)]
    pub md5: Option<String>,
    #[serde(default)]
    pub sha1: Option<String>,
    /// 回收站条目的记录 ID（仅回收站列表返回）
    #[serde(default)]
    pub record_id: Option<String>,
    /// 移入回收站的时间（秒）
    #[serde(default)]
    pub move_recycle_at: Option<u64>,
    /// 回收站条目包含的子项数量（目录）
    #[serde(default)]
    pub include_items: Option<u64>,
}

impl FileItem {
    pub fn is_dir(&self) -> bool {
        self.dir
    }
}

/// 目录列表 data
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ListData {
    #[serde(default)]
    pub list: Vec<FileItem>,
    #[serde(default)]
    pub total: Option<u64>,
}

/// 目录分页结果
#[derive(Debug, Clone, Default, Serialize)]
pub struct ListPage {
    pub items: Vec<FileItem>,
    pub total: u64,
    pub page: u32,
    pub size: u32,
}

/// 新建目录返回
#[derive(Debug, Clone, Deserialize)]
pub struct CreateFolderData {
    pub fid: String,
}

/// 删除/移动等异步任务返回
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TaskAccepted {
    #[serde(default)]
    pub task_id: Option<String>,
}

/// 下载信息条目
#[derive(Debug, Clone, Deserialize)]
pub struct DownloadEntry {
    pub fid: String,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub size: u64,
    pub download_url: String,
    /// 直链过期时间（Unix 秒），未知则 None
    #[serde(default)]
    pub expires_at: Option<u64>,
}

/// 上传回调配置（OSS 完成分片时回传给夸克业务侧）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UploadCallback {
    #[serde(rename = "callbackUrl")]
    pub callback_url: String,
    #[serde(rename = "callbackBody")]
    pub callback_body: String,
}

/// 上传预检结果 data（真实接口：finish/fid/task_id/upload_id/auth_info/upload_url/obj_key/bucket/format_type/callback）
#[derive(Debug, Clone, Deserialize)]
pub struct UploadPrepareData {
    #[serde(default)]
    pub finish: bool,
    #[serde(default)]
    pub fid: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub upload_id: Option<String>,
    #[serde(default)]
    pub auth_info: String,
    #[serde(default)]
    pub upload_url: String,
    #[serde(default)]
    pub obj_key: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub format_type: String,
    #[serde(default)]
    pub callback: Option<UploadCallback>,
}

/// 上传预检结果（协议便利类型）
#[derive(Debug, Clone)]
pub enum UploadPrepared {
    Rapid { fid: String },
    NeedUpload(UploadSession),
}

/// 需要分片上传的会话信息（真实流程：pre → hash → auth/分片 PUT → CompleteMultipartUpload → finish）
#[derive(Debug, Clone)]
pub struct UploadSession {
    /// 预检阶段分配的云端 fid（上传完成后即该文件 fid）
    pub fid: String,
    pub task_id: String,
    pub upload_id: String,
    pub auth_info: String,
    /// 真实接口返回 OSS 端点主机（不含协议）；testkit 会返回完整 http 地址
    pub upload_url: String,
    pub bucket: String,
    pub obj_key: String,
    pub mime_type: String,
    pub part_size: u64,
    pub part_count: u32,
    pub callback: UploadCallback,
}

/// 秒传哈希校验返回
#[derive(Debug, Clone, Deserialize)]
pub struct UploadHashData {
    #[serde(default)]
    pub finish: bool,
}

/// OSS 临时授权返回
#[derive(Debug, Clone, Deserialize)]
pub struct UploadAuthData {
    pub auth_key: String,
}

/// 上传完成返回（真实 finish 接口 data 可缺省，仅作兜底解析）
#[derive(Debug, Clone, Default, Deserialize)]
pub struct UploadFinishData {
    #[serde(default)]
    pub fid: Option<String>,
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub md5: Option<String>,
}

/// 账号信息
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountInfo {
    #[serde(default)]
    pub nickname: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub uid: String,
    #[serde(default)]
    pub mobile: String,
}

/// 扫码 token 返回 data
#[derive(Debug, Clone, Deserialize)]
pub struct QrTokenData {
    pub members: QrTokenMembers,
}

#[derive(Debug, Clone, Deserialize)]
pub struct QrTokenMembers {
    pub token: String,
}

/// 扫码 token 轮询结果
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QrPoll {
    /// 等待扫码（或已扫码待手机确认，UOP 接口在确认前统一返回等待态）
    Waiting,
    /// 二维码过期，需重新获取
    Expired,
    /// 用户在手机端取消
    Cancelled,
    /// 确认登录，拿到 service ticket
    Confirmed { service_ticket: String },
}

/// 登录换 Cookie 的结果
#[derive(Debug, Clone)]
pub struct LoginSession {
    /// 合并后的 Cookie 键值对
    pub cookies: Vec<(String, String)>,
    /// 账号信息（如接口返回）
    pub account: Option<AccountInfo>,
}

/// 解析分享链接得到的信息（返回结构按社区实测做宽松字段兜底）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ShareParsed {
    /// 分享短码（URL 中的 id，接口字段 pwd_id）
    pub pwd_id: String,
    /// 访问令牌 stoken
    pub stoken: String,
    pub title: String,
    pub passcode: String,
    /// 分享根目录条目
    pub files: Vec<FileItem>,
}

/// 创建分享后的结果
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ShareCreated {
    pub share_id: String,
    pub share_url: String,
    pub passcode: String,
}
