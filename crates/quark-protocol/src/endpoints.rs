//! 夸克网盘 HTTP 协议端点集中定义。
//!
//! 所有路径均为第三方对夸克网页端接口的实测归纳（见 docs/PLAN.md §7），
//! 官方可能随时调整；接口变更时只需修改本文件。

/// 业务 API 域
pub const API_BASE: &str = "https://drive-pc.quark.cn/1/clouddrive";

/// 登录域（UOP CAS）
pub const CAS_BASE: &str = "https://uop.quark.cn";

/// 账号/登录宿主域
pub const BIZ_BASE: &str = "https://pan.quark.cn";

/// 每个业务请求附带的公共参数
pub const PUBLIC_QUERY: &[(&str, &str)] = &[("pr", "ucpro"), ("fr", "pc")];

/// 扫码登录 client_id
pub const QR_CLIENT_ID: &str = "532";

// ---- 账号 ----
pub const PATH_MEMBER: &str = "/member";
pub const PATH_ACCOUNT_INFO: &str = "/account/info";

// ---- 文件 ----
pub const PATH_FILE_SORT: &str = "/file/sort";
pub const PATH_FILE_CREATE: &str = "/file";
pub const PATH_FILE_RENAME: &str = "/file/rename";
pub const PATH_FILE_DELETE: &str = "/file/delete";
pub const PATH_FILE_DOWNLOAD: &str = "/file/download";

// ---- 上传 ----
pub const PATH_UPLOAD_PRE: &str = "/file/upload/pre";
pub const PATH_UPLOAD_HASH: &str = "/file/update/hash";
pub const PATH_UPLOAD_AUTH: &str = "/file/upload/auth";
pub const PATH_UPLOAD_FINISH: &str = "/file/upload/finish";

// ---- 登录（CAS） ----
pub const PATH_QR_TOKEN: &str = "/cas/ajax/getTokenForQrcodeLogin";
pub const PATH_QR_TICKET: &str = "/cas/ajax/getServiceTicketByQrcodeToken";

// ---- 分享（路径来自社区实测归纳，未经真账号二次校准；错误会原样返回） ----
pub const PATH_SHARE_INFO: &str = "/share/shareinfo";
pub const PATH_SHARE_SORT: &str = "/share/sort";
pub const PATH_SHARE_SAVE: &str = "/share/save/saveas";
pub const PATH_SHARE_CREATE: &str = "/share";
pub const PATH_SHARE_DELETE: &str = "/share/delete";

// ---- 文件（扩展） ----
pub const PATH_FILE_SEARCH: &str = "/file/search";
pub const PATH_FILE_MOVE: &str = "/file/move";
pub const PATH_FILE_COPY: &str = "/file/copy";

// ---- 回收站（已对真账号实测：列表 GET / recover / remove 均为 select_mode + record_list） ----
pub const PATH_RECYCLE_LIST: &str = "/file/recycle/list";
pub const PATH_RECYCLE_RECOVER: &str = "/file/recycle/recover";
pub const PATH_RECYCLE_REMOVE: &str = "/file/recycle/remove";
