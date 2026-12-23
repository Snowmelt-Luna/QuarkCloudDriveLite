use quark_protocol::ProtocolError;
use quark_store::StoreError;
use thiserror::Error;

/// 业务/引擎层统一错误。
#[derive(Debug, Error)]
pub enum CoreError {
    #[error(transparent)]
    Protocol(#[from] ProtocolError),

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("任务已被取消")]
    Cancelled,

    #[error("任务不存在: {0}")]
    TaskNotFound(String),

    #[error("参数错误: {0}")]
    InvalidArgument(String),

    #[error("文件完整性校验失败: 期望 {expected} 字节，实际 {actual} 字节")]
    SizeMismatch { expected: u64, actual: u64 },

    #[error("文件完整性校验失败: {algo} 期望 {expected}，实际 {actual}")]
    ChecksumMismatch {
        algo: &'static str,
        expected: String,
        actual: String,
    },
}

pub type Result<T, E = CoreError> = std::result::Result<T, E>;
